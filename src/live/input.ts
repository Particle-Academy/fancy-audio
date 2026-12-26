import {
  decodeEvent,
  resetSignals,
  resolveAnalyserOptions,
  SIGNAL_COUNT,
  signalIndex,
  type AnalyserOptions,
  type AnalysisEvent,
  type ResolvedAnalyserOptions,
} from "../analysis";
import { analyserEdges, bandFrequencies, type BandFrequency } from "../analysis/bands";
import { resolveOptions, type OptionRule } from "../analysis/options";
import { Emitter } from "./emitter";
import { captures, checkSource, describeSource, liveStreamOf, elementContext, openSource, type AudioSource, type OpenSource } from "./sources";
import { IDLE_STATE, SourceFailure, type AudioInputState, type StopReason } from "./state";
import { createTap, type Tap } from "./tap";

export interface AudioInputOptions {
  /** Options for the analyser. */
  analysis?: AnalyserOptions;
  /** "auto" uses an AudioWorklet when it can. "main-thread" never does. Default "auto". */
  mode?: "auto" | "main-thread";
  /** Where the worklet file is served. Default: next to this module. blob: and data: are refused. */
  workletUrl?: string | URL;
  /** Samples per callback on the main thread, a power of two. Default 1024. */
  mainThreadBufferSize?: number;
  /** How long to wait for audio to start before asking for a tap. Default 1000. */
  gestureTimeoutMs?: number;
  /** How long a stream URL may take to start. Default 15000. */
  streamTimeoutMs?: number;
  /** Largest file accepted, in bytes. Default 268435456 (256 MB). */
  maxFileBytes?: number;
  /** Use this context instead of a new one. It is never closed by this package. */
  audioContext?: AudioContext;
}

/** Every AudioInput option that is a plain value, with its default and allowed range. */
export const INPUT_OPTION_RULES: Readonly<Record<string, OptionRule>> = {
  mode: { kind: "enum", default: "auto", values: ["auto", "main-thread"] },
  mainThreadBufferSize: { kind: "number", default: 1024, min: 256, max: 16384, integer: true, powerOfTwo: true },
  gestureTimeoutMs: { kind: "number", default: 1000, min: 0, max: 10000 },
  streamTimeoutMs: { kind: "number", default: 15000, min: 100, max: 120000 },
  maxFileBytes: { kind: "number", default: 268435456, min: 1, max: 4294967296, integer: true },
};

export interface AudioInputEvents {
  /** The state changed. */
  state: AudioInputState;
  /** A new frame is in `signals`. The value is that same array: copy it to keep it. */
  frame: Float32Array;
  onset: Extract<AnalysisEvent, { type: "onset" }>;
  "band-onset": Extract<AnalysisEvent, { type: "band-onset" }>;
  beat: Extract<AnalysisEvent, { type: "beat" }>;
  "silence-start": Extract<AnalysisEvent, { type: "silence-start" }>;
  "silence-end": Extract<AnalysisEvent, { type: "silence-end" }>;
}

interface PlainOptions {
  mode: "auto" | "main-thread";
  mainThreadBufferSize: number;
  gestureTimeoutMs: number;
  streamTimeoutMs: number;
  maxFileBytes: number;
}

/** Everything that belongs to one start, so that stopping it cannot touch the next. */
interface Session {
  readonly source: AudioSource;
  readonly abort: AbortController;
  context: AudioContext | null;
  ownsContext: boolean;
  open: OpenSource | null;
  tap: Tap | null;
  /** Playback was refused and waits for a tap. */
  blocked: boolean;
  onContextChange: (() => void) | null;
  /** The live stream an element plays, if any. It can be swapped without a restart. */
  liveStream: unknown;
  /** Known as soon as there is a context, because that sets the sample rate. */
  bandFrequencies: readonly BandFrequency[] | null;
}

function defaultWorkletUrl(): string | null {
  try {
    // Written this way because bundlers look for exactly this expression.
    return new URL("./worklet.js", import.meta.url).href;
  } catch {
    return null;
  }
}

function checkWorkletUrl(url: string | URL | undefined): string | null {
  if (url === undefined) return defaultWorkletUrl();
  const text = String(url);
  if ((typeof url !== "string" && !(url instanceof URL)) || text === "") {
    throw new TypeError("fancy-audio: workletUrl must be a URL or a non-empty string.");
  }
  if (/^\s*(blob|data):/i.test(text)) {
    throw new RangeError("fancy-audio: workletUrl must point to a file, not a blob: or data: URL.");
  }
  return text;
}

/**
 * One audio input: open a source, watch its state, read its signals.
 *
 * Creating one touches no browser API, so it is safe during server rendering.
 * Nothing is recorded, stored or sent.
 */
export class AudioInput {
  /** The latest signals. Always the same array; reading it allocates nothing. */
  readonly signals = new Float32Array(SIGNAL_COUNT);
  readonly analysis: ResolvedAnalyserOptions;

  private readonly options: PlainOptions;
  private readonly workletUrl: string | null;
  private readonly sharedContext: AudioContext | undefined;
  private readonly emitter = new Emitter<AudioInputEvents>();
  private session: Session | null = null;
  private lastSource: AudioSource | null = null;
  private current: AudioInputState = IDLE_STATE;

  constructor(options: AudioInputOptions = {}) {
    if (typeof options !== "object" || options === null) throw new TypeError("fancy-audio: options must be an object.");
    const { analysis, workletUrl, audioContext, ...plain } = options;
    this.options = resolveOptions(plain, INPUT_OPTION_RULES) as unknown as PlainOptions;
    this.analysis = resolveAnalyserOptions(analysis);
    this.workletUrl = checkWorkletUrl(workletUrl);
    this.sharedContext = audioContext;
    resetSignals(this.signals);
  }

  /** The current state. A new object for every change, so it can be compared by identity. */
  get state(): AudioInputState {
    return this.current;
  }

  /**
   * Where each band lies in Hz, lowest first. `null` while no audio context is
   * open (before `start`, after `stop` and after a failure), because the top
   * depends on its sample rate. The same object until the next start.
   */
  get bandFrequencies(): readonly BandFrequency[] | null {
    return this.session?.bandFrequencies ?? null;
  }

  /** The latest value of a named signal, for example `read("tempo.bpm")`. */
  read(name: string): number {
    return this.signals[signalIndex(name)];
  }

  /** Listen for an event. Returns the function that stops listening. */
  on<K extends keyof AudioInputEvents>(type: K, listener: (value: AudioInputEvents[K]) => void): () => void {
    return this.emitter.on(type, listener);
  }

  /**
   * Open a source, replacing the one in use. Call it from a click or key press.
   * Never rejects: the promise gives the first state after "requesting", and
   * every failure is a state.
   */
  start(source: AudioSource): Promise<AudioInputState> {
    this.endSession();
    const session: Session = {
      source,
      abort: new AbortController(),
      context: null,
      ownsContext: false,
      open: null,
      tap: null,
      blocked: false,
      onContextChange: null,
      liveStream: null,
      bandFrequencies: null,
    };
    this.session = session;
    this.lastSource = source;
    this.current = IDLE_STATE;
    try {
      checkSource(source);
      session.liveStream = liveStreamOf(source);
      this.setState({
        ...IDLE_STATE,
        status: "requesting",
        source: { kind: source.kind, label: describeSource(source) },
        permission: captures(source.kind) ? "unknown" : "not-needed",
        sharing: captures(source.kind) || session.liveStream ? "off" : "not-live",
      });
      // A listener may have stopped or restarted the input.
      if (this.session !== session) return this.settled();
      // Created and resumed before the first await, while the click still counts.
      this.openContext(session);
    } catch (error) {
      this.fail(session, error);
      return Promise.resolve(this.current);
    }
    void this.run(session);
    return this.settled();
  }

  /** Continue after "needs-gesture". Call it from a click or key press. */
  resume(): Promise<AudioInputState> {
    const { session } = this;
    if (!session) {
      return this.current.status === "needs-gesture" && this.lastSource
        ? this.start(this.lastSource)
        : Promise.resolve(this.current);
    }
    session.context?.resume().catch(() => {});
    const playback = session.blocked ? session.open?.retryPlayback?.() : undefined;
    return Promise.resolve(playback)
      .then(
        () => {
          session.blocked = false;
        },
        () => {},
      )
      .then(() => this.contextRunning(session))
      .then(() => {
        this.refresh(session);
        return this.current;
      });
  }

  /**
   * Stop and release everything at once: capture tracks, nodes and the audio
   * context. Safe to call at any time, and more than once. After a failure it
   * keeps the state that says what went wrong.
   */
  stop(): void {
    this.end("requested");
  }

  /**
   * Allow or end the sharing of a live capture's measured values. This package
   * sends nothing by itself: it only keeps the answer, in `state.sharing`.
   *
   * Call it with `true` only from the click of the person being captured, never
   * for an agent. It is ignored where the browser says there was no click, and
   * when no live capture is open. It ends by itself when the capture stops or its
   * source changes. Returns whether live values are shared now.
   */
  setLiveSharing(on: boolean): boolean {
    if (typeof on !== "boolean") throw new TypeError("fancy-audio: setLiveSharing takes true or false.");
    this.watchElement();
    const { status, sharing } = this.current;
    if (sharing === "not-live" || (on ? "on" : "off") === sharing) return sharing === "on";
    if (on) {
      const clicked = (globalThis.navigator as { userActivation?: { isActive: boolean } } | undefined)?.userActivation?.isActive;
      if (clicked === false || !this.session?.open || (status !== "running" && status !== "needs-gesture")) return false;
    }
    this.setState({ ...this.current, sharing: on ? "on" : "off" });
    return this.current.sharing === "on";
  }

  /** An element can be given another live stream at any time. That is another source, so sharing starts over. */
  private watchElement(): void {
    const { session } = this;
    if (session?.source.kind !== "element") return;
    const stream = liveStreamOf(session.source);
    if (stream === session.liveStream) return;
    session.liveStream = stream;
    const sharing = stream ? "off" : "not-live";
    if (sharing !== this.current.sharing) this.setState({ ...this.current, sharing });
  }

  private end(reason: StopReason): void {
    // "needs-gesture" can also be a request the browser refused outright, with nothing open.
    if (!this.session && this.current.status !== "needs-gesture") return;
    this.endSession();
    this.setState({ ...this.current, status: "stopped", capturing: false, sharing: this.sharingEnded(), stopReason: reason, error: null });
  }

  private sharingEnded(): AudioInputState["sharing"] {
    return this.current.sharing === "on" ? "off" : this.current.sharing;
  }

  private endSession(): void {
    const { session } = this;
    if (!session) return;
    this.session = null;
    session.abort.abort();
    this.release(session);
    resetSignals(this.signals);
  }

  private release(session: Session): void {
    // Tracks first: whatever else goes wrong, the recording indicator must go off.
    const { open, tap, context } = session;
    session.open = null;
    session.tap = null;
    if (open && tap) {
      try {
        open.node.disconnect(tap.input);
      } catch {
        // Already disconnected.
      }
    }
    open?.release();
    tap?.release();
    if (context && session.onContextChange) context.removeEventListener("statechange", session.onContextChange);
    session.context = null;
    // A routed element is only heard through its context, so that one stays open.
    const { source } = session;
    const routed = source?.kind === "element" && elementContext(source.element) === context;
    if (context && session.ownsContext && !routed && context.state !== "closed") void context.close().catch(() => {});
  }

  private openContext(session: Session): void {
    const { source } = session;
    let context = source.kind === "element" ? elementContext(source.element) : null;
    context ??= this.sharedContext ?? null;
    if (!context) {
      const Context =
        globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Context) throw new SourceFailure("unsupported", "no-web-audio", "This browser has no Web Audio.");
      context = new Context();
      session.ownsContext = true;
    }
    session.context = context;
    session.bandFrequencies = bandFrequencies(analyserEdges(this.analysis, context.sampleRate));
    session.onContextChange = () => {
      if (this.session !== session) return;
      if (context.state === "closed") this.end("context-closed");
      else this.refresh(session);
    };
    context.addEventListener("statechange", session.onContextChange);
    if (context.state !== "running") context.resume().catch(() => {});
  }

  private async run(session: Session): Promise<void> {
    const { source, abort } = session;
    const context = session.context!;
    try {
      if (source.kind === "element") {
        // An element is silent while its context is suspended, so it is not
        // routed until the context runs.
        if (!(await this.contextRunning(session))) this.setState({ ...this.current, status: "needs-gesture" });
        await this.contextRunning(session, true);
        if (abort.signal.aborted) return;
      }
      const open = await openSource(source, context, this.options, abort.signal, (reason) => {
        if (this.session === session) this.end(reason);
      });
      if (abort.signal.aborted) {
        open.release();
        return;
      }
      session.open = open;
      if (open.tracks.length > 0) {
        this.setState({
          ...this.current,
          source: { kind: source.kind, label: open.label },
          permission: "granted",
          capturing: true,
        });
        if (abort.signal.aborted) return;
      }
      const tap = await createTap(
        context,
        { ...this.options, workletUrl: this.workletUrl, analysis: this.analysis },
        (signals, events, count) => this.receive(session, signals, events, count),
        () => this.fail(session, new SourceFailure("error", "analyser-crashed", "The audio worklet stopped working.")),
      );
      if (abort.signal.aborted) {
        tap.release();
        return;
      }
      session.tap = tap;
      open.node.connect(tap.input);
      if (source.kind === "file") await open.retryPlayback?.();
      else session.blocked = open.retryPlayback !== undefined;
      await this.contextRunning(session);
      this.refresh(session);
    } catch (error) {
      this.fail(session, error);
    }
  }

  /** Wait until the context runs, for `gestureTimeoutMs` or without a limit. False when time ran out or it was stopped. */
  private contextRunning(session: Session, forever = false): Promise<boolean> {
    const context = session.context;
    if (!context || session.abort.signal.aborted) return Promise.resolve(false);
    if (context.state === "running") return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        context.removeEventListener("statechange", check);
        session.abort.signal.removeEventListener("abort", done);
        resolve(context.state === "running" && !session.abort.signal.aborted);
      };
      const check = () => {
        if (context.state === "running") done();
      };
      const timer = forever ? undefined : setTimeout(done, this.options.gestureTimeoutMs);
      context.addEventListener("statechange", check);
      session.abort.signal.addEventListener("abort", done);
    });
  }

  /** Set "running" or "needs-gesture" from what the browser reports. */
  private refresh(session: Session): void {
    if (this.session !== session || !session.tap || !session.context) return;
    const running = session.context.state === "running" && !session.blocked;
    const status = running ? "running" : "needs-gesture";
    if (this.current.status === status) return;
    if (!running) resetSignals(this.signals);
    this.setState({ ...this.current, status, mode: session.tap.mode, modeReason: session.tap.reason });
  }

  private fail(session: Session, error: unknown): void {
    if (this.session !== session) return;
    this.endSession();
    const failure =
      error instanceof SourceFailure
        ? error
        : new SourceFailure("error", "unexpected", (error as Error | null)?.message || String(error));
    this.setState({
      ...this.current,
      status: failure.status,
      permission: failure.status === "denied" ? "denied" : this.current.permission,
      capturing: false,
      sharing: this.sharingEnded(),
      error: { code: failure.code, message: failure.message },
    });
  }

  private receive(session: Session, signals: Float32Array, events: Float64Array, count: number): void {
    if (this.session !== session || this.current.status !== "running") return;
    // Before the new values are visible, so nobody reads them under the old answer.
    this.watchElement();
    if (this.session !== session) return;
    this.signals.set(signals);
    for (let i = 0; i < count; i++) {
      const event = decodeEvent(events, i);
      this.emitter.emit(event.type, event as never);
      // A listener may have stopped the input.
      if (this.session !== session) return;
    }
    this.emitter.emit("frame", this.signals);
  }

  private setState(next: AudioInputState): void {
    this.current = Object.freeze(next);
    this.emitter.emit("state", this.current);
  }

  private settled(): Promise<AudioInputState> {
    if (this.current.status !== "requesting") return Promise.resolve(this.current);
    return new Promise((resolve) => {
      const off = this.on("state", (state) => {
        if (state.status === "requesting") return;
        off();
        resolve(state);
      });
    });
  }
}
