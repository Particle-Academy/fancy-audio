import { vi } from "vitest";

/** Fakes with the shape of the real browser APIs, as far as the package uses them. */
export class FakeTrack extends EventTarget {
  enabled = true;
  readyState: "live" | "ended" = "live";
  constructor(
    readonly kind: "audio" | "video",
    readonly label = "Fake microphone",
  ) {
    super();
  }
  stop() {
    // The real one fires no "ended" event for a stop the page asked for.
    this.readyState = "ended";
  }
  endedByUser() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks = () => [...this.tracks];
  getAudioTracks = () => this.tracks.filter((t) => t.kind === "audio");
  getVideoTracks = () => this.tracks.filter((t) => t.kind === "video");
}

export class FakeNode extends EventTarget {
  outputs = new Set<FakeNode>();
  constructor(readonly context: FakeContext) {
    super();
  }
  connect(to: FakeNode) {
    this.outputs.add(to);
    return to;
  }
  disconnect(to?: FakeNode) {
    if (!to) this.outputs.clear();
    else if (!this.outputs.delete(to)) throw new DOMException("not connected", "InvalidAccessError");
  }
}

export class FakeBufferSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

export class FakeScriptNode extends FakeNode {
  onaudioprocess: ((event: unknown) => void) | null = null;
  play(left: Float32Array, right = left) {
    this.onaudioprocess?.({ inputBuffer: { numberOfChannels: 2, getChannelData: (c: number) => (c ? right : left) } });
  }
}

export class FakeWorkletNode extends FakeNode {
  static last: FakeWorkletNode | null = null;
  onprocessorerror: (() => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (data: unknown) => void this.sent.push(data),
    close: () => void (this.closed = true),
  };
  constructor(context: FakeContext, readonly name: string, readonly options: { processorOptions: unknown }) {
    super(context);
    if (!context.modules.length) throw new DOMException("not registered", "InvalidStateError");
    FakeWorkletNode.last = this;
  }
}

const claimed = new WeakSet<object>();

export class FakeContext extends EventTarget {
  static all: FakeContext[] = [];
  /** False models autoplay rules: `resume` waits until there is a gesture. */
  static gesture = true;
  static addModule: (url: string) => Promise<void> = async () => {};

  state: "suspended" | "running" | "closed" = "suspended";
  sampleRate = 48000;
  destination = new FakeNode(this);
  modules: string[] = [];
  scripts: FakeScriptNode[] = [];
  buffers: FakeBufferSource[] = [];
  audioWorklet: { addModule(url: string): Promise<void> } | undefined = {
    addModule: async (url: string) => {
      await FakeContext.addModule(url);
      this.modules.push(url);
    },
  };

  constructor() {
    super();
    FakeContext.all.push(this);
  }
  change(state: "suspended" | "running" | "closed") {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  resume(): Promise<void> {
    if (!FakeContext.gesture) return new Promise(() => {});
    return Promise.resolve().then(() => {
      if (this.state === "suspended") this.change("running");
    });
  }
  async close() {
    this.change("closed");
  }
  createMediaStreamSource = (stream: FakeStream) => Object.assign(new FakeNode(this), { stream });
  createMediaElementSource = (element: object) => {
    if (claimed.has(element)) throw new DOMException("already connected", "InvalidStateError");
    claimed.add(element);
    return new FakeNode(this);
  };
  createBufferSource = () => {
    const node = new FakeBufferSource(this);
    this.buffers.push(node);
    return node;
  };
  createScriptProcessor = () => {
    const node = new FakeScriptNode(this);
    this.scripts.push(node);
    return node;
  };
  decodeAudioData = async (bytes: ArrayBuffer) => {
    if (bytes.byteLength < 4) throw new DOMException("Unable to decode audio data", "EncodingError");
    return { duration: 1, bytes };
  };
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

export const micStream = () => new FakeStream([new FakeTrack("audio")]);

export function installBrowser() {
  FakeContext.all = [];
  FakeContext.gesture = true;
  FakeContext.addModule = async () => {};
  FakeWorkletNode.last = null;
  const getUserMedia = vi.fn(async (_c?: unknown): Promise<unknown> => micStream());
  const getDisplayMedia = vi.fn(
    async (_c?: unknown): Promise<unknown> => new FakeStream([new FakeTrack("audio", "Tab"), new FakeTrack("video")]),
  );
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia, getDisplayMedia } });
  return { getUserMedia, getDisplayMedia };
}

export function uninstallBrowser() {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
  Reflect.deleteProperty(document, "featurePolicy");
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
