/** Where capture stands. Every value is something an app can show. */
export type AudioInputStatus =
  | "idle"
  | "needs-gesture"
  | "requesting"
  | "running"
  | "denied"
  | "blocked-by-policy"
  | "unsupported"
  | "no-device"
  | "cors-blocked"
  | "error"
  | "stopped";

export type AudioSourceKind = "microphone" | "file" | "element" | "tab" | "stream";

/** Whether the person allowed capture. "not-needed" for sources that capture nothing. */
export type CapturePermission = "unknown" | "granted" | "denied" | "not-needed";

/**
 * Whether the measured values of a live capture (a microphone, a shared tab) may
 * leave the page, for example through an MCP bridge. "not-live" when the source
 * captures nobody. "off" until a person turns it on, for this capture only.
 */
export type LiveSharing = "not-live" | "off" | "on";

/** Where analysis runs. `null` until a source is attached. */
export type AnalysisMode = "worklet" | "main-thread";

/** Why analysis is on the main thread. `null` when it is not. */
export type MainThreadReason = "requested" | "not-supported" | "no-worklet-url" | "load-failed";

export type StopReason = "requested" | "source-ended" | "track-ended" | "context-closed";

/** An immutable, JSON-friendly picture of the input. A new object for every change. */
export interface AudioInputState {
  readonly status: AudioInputStatus;
  readonly source: { readonly kind: AudioSourceKind; readonly label: string } | null;
  readonly permission: CapturePermission;
  /** True while this input holds a live microphone or tab track, so the browser shows its indicator. */
  readonly capturing: boolean;
  readonly sharing: LiveSharing;
  readonly mode: AnalysisMode | null;
  readonly modeReason: MainThreadReason | null;
  readonly stopReason: StopReason | null;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export const IDLE_STATE: AudioInputState = /* @__PURE__ */ Object.freeze({
  status: "idle",
  source: null,
  permission: "unknown",
  capturing: false,
  sharing: "not-live",
  mode: null,
  modeReason: null,
  stopReason: null,
  error: null,
} as const);

/** A failure with the status an app should show for it. */
export class SourceFailure extends Error {
  constructor(
    readonly status: Exclude<AudioInputStatus, "idle" | "requesting" | "running" | "stopped">,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SourceFailure";
  }
}
