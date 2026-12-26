import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioInput, type AudioInputEvents, type AudioInputOptions } from "../live/input";
import type { AudioSource } from "../live/sources";
import { IDLE_STATE, type AudioInputState } from "../live/state";

export interface UseAudioAnalyserOptions {
  /** What to listen to. `null` for nothing yet. Compared by value, so an inline object is fine. */
  source: AudioSource | null;
  /** Controlled: whether the input should be on. Use with `onActiveChange`. */
  active?: boolean;
  /** Uncontrolled: whether it starts on. Default false. */
  defaultActive?: boolean;
  /** Asked to change `active`: by `start`, by `stop`, and when capture fails or ends by itself. */
  onActiveChange?: (active: boolean, state: AudioInputState) => void;
  /** Options for the input. Changing one restarts it. */
  options?: AudioInputOptions;
  onStateChange?: (state: AudioInputState) => void;
  /** Runs for every frame, outside React rendering. */
  onFrame?: (signals: Float32Array) => void;
  onOnset?: (event: AudioInputEvents["onset"]) => void;
  onBandOnset?: (event: AudioInputEvents["band-onset"]) => void;
  onBeat?: (event: AudioInputEvents["beat"]) => void;
  onSilenceStart?: (event: AudioInputEvents["silence-start"]) => void;
  onSilenceEnd?: (event: AudioInputEvents["silence-end"]) => void;
}

export interface AudioAnalyser {
  /** Re-renders on change. */
  state: AudioInputState;
  active: boolean;
  /** The live signals. Never causes a render: read it in an animation frame or in `onFrame`. */
  signals: Float32Array;
  read: (name: string) => number;
  start: () => void;
  stop: () => void;
  /** Continue after "needs-gesture". Call it from a click. */
  resume: () => void;
  /** Share or stop sharing a live capture's values. Call it only from the person's own click. */
  setLiveSharing: (on: boolean) => void;
  input: AudioInput;
}

const ENDED = new Set<AudioInputState["status"]>([
  "stopped",
  "denied",
  "blocked-by-policy",
  "unsupported",
  "no-device",
  "cors-blocked",
  "error",
]);

function sameSource(a: AudioSource | null, b: AudioSource | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (key === "constraints" ? JSON.stringify(x[key]) !== JSON.stringify(y[key]) : x[key] !== y[key]) return false;
  }
  return true;
}

export function useAudioAnalyser(props: UseAudioAnalyserOptions): AudioAnalyser {
  const { active: controlled, defaultActive = false, options } = props;
  const [ownActive, setOwnActive] = useState(defaultActive);
  const active = controlled ?? ownActive;

  // Keep the first of several equal objects, so an inline source does not restart capture on every render.
  const [source, setSource] = useState(props.source);
  if (!sameSource(source, props.source)) setSource(props.source);

  const { audioContext, workletUrl, ...plain } = options ?? {};
  const key = JSON.stringify([plain, workletUrl === undefined ? null : String(workletUrl)]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const input = useMemo(() => new AudioInput(options), [key, audioContext]);

  const latest = useRef(props);
  /** True while an effect stops the input itself, which is not news for `onActiveChange`. */
  const leaving = useRef(false);
  useEffect(() => {
    latest.current = props;
  });

  const requestActive = useCallback(
    (next: boolean) => {
      setOwnActive(next);
      latest.current.onActiveChange?.(next, input.state);
    },
    [input],
  );

  useEffect(() => {
    const offs = [
      input.on("state", (state) => {
        latest.current.onStateChange?.(state);
        if (ENDED.has(state.status) && !leaving.current) requestActive(false);
      }),
      input.on("frame", (signals) => latest.current.onFrame?.(signals)),
      input.on("onset", (event) => latest.current.onOnset?.(event)),
      input.on("band-onset", (event) => latest.current.onBandOnset?.(event)),
      input.on("beat", (event) => latest.current.onBeat?.(event)),
      input.on("silence-start", (event) => latest.current.onSilenceStart?.(event)),
      input.on("silence-end", (event) => latest.current.onSilenceEnd?.(event)),
    ];
    return () => offs.forEach((off) => off());
  }, [input, requestActive]);

  useEffect(() => {
    if (!active || !source) return;
    let cancelled = false;
    // StrictMode mounts, unmounts and mounts again at once. Waiting one microtask
    // means the person is asked for permission once, not twice.
    queueMicrotask(() => {
      if (!cancelled) void input.start(source);
    });
    return () => {
      cancelled = true;
      leaving.current = true;
      input.stop();
      leaving.current = false;
    };
  }, [active, source, input]);

  const state = useSyncExternalStore(
    useCallback((notify: () => void) => input.on("state", notify), [input]),
    () => input.state,
    () => IDLE_STATE,
  );

  const start = useCallback(() => requestActive(true), [requestActive]);
  const stop = useCallback(() => requestActive(false), [requestActive]);
  const resume = useCallback(() => void input.resume(), [input]);
  const setLiveSharing = useCallback((on: boolean) => void input.setLiveSharing(on), [input]);
  const read = useCallback((name: string) => input.read(name), [input]);

  return { state, active, signals: input.signals, read, start, stop, resume, setLiveSharing, input };
}
