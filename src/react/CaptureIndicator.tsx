import type { HTMLAttributes } from "react";
import type { AudioInputState, AudioInputStatus } from "../live/state";

export interface CaptureLabels {
  /** Accessible name of the whole indicator. */
  group: string;
  stop: string;
  resume: string;
  /** Shown while live values are shared. */
  sharing: string;
  share: string;
  stopSharing: string;
  status: Record<AudioInputStatus, string>;
}

export const DEFAULT_CAPTURE_LABELS: CaptureLabels = {
  group: "Audio input",
  stop: "Stop",
  resume: "Tap to start audio",
  sharing: "Sharing measured values",
  share: "Share measured values",
  stopSharing: "Stop sharing",
  status: {
    idle: "Audio is off",
    "needs-gesture": "Audio is waiting for a tap",
    requesting: "Asking for audio",
    running: "Listening",
    denied: "Audio access was refused",
    "blocked-by-policy": "This page is not allowed to use audio input",
    unsupported: "This browser does not support this audio input",
    "no-device": "No audio input found",
    "cors-blocked": "The audio's server does not allow access",
    error: "Audio input failed",
    stopped: "Audio is off",
  },
};

export interface CaptureIndicatorProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  state: AudioInputState;
  /** Called by the stop button. Omit it to show the state only. */
  onStop?: () => void;
  /** Called by the button shown for "needs-gesture". */
  onResume?: () => void;
  /** Called with `false` by the button shown while sharing is on. */
  onSharingChange?: (on: boolean) => void;
  /** Also offer to turn sharing on, where it is possible. Default false. */
  offerSharing?: boolean;
  /** Replace any label. English by default. */
  labels?: Partial<Omit<CaptureLabels, "status">> & { status?: Partial<Record<AudioInputStatus, string>> };
}

/**
 * Says whether audio is being listened to, with a stop button. Import
 * `@particle-academy/fancy-audio/styles.css` for its looks; it works without.
 */
export function CaptureIndicator({ state, onStop, onResume, onSharingChange, offerSharing = false, labels, className, ...rest }: CaptureIndicatorProps) {
  const text = { ...DEFAULT_CAPTURE_LABELS, ...labels };
  const status = labels?.status?.[state.status] ?? DEFAULT_CAPTURE_LABELS.status[state.status];
  const live = state.status === "running" || state.status === "requesting" || state.status === "needs-gesture";
  return (
    <div
      role="group"
      aria-label={text.group}
      {...rest}
      className={["fancy-audio-indicator", className].filter(Boolean).join(" ")}
      data-fancy-audio="capture-indicator"
      data-status={state.status}
      data-capturing={state.capturing ? "true" : "false"}
      data-sharing={state.sharing}
    >
      <span className="fancy-audio-indicator__dot" aria-hidden="true" />
      <span role="status" data-fancy-audio="capture-status">
        {status}
      </span>
      <span role="status" className="fancy-audio-indicator__sharing" data-fancy-audio="sharing-status">
        {state.sharing === "on" ? text.sharing : null}
      </span>
      {state.status === "needs-gesture" && onResume ? (
        <button type="button" data-fancy-audio="capture-resume" onClick={() => onResume()}>
          {text.resume}
        </button>
      ) : null}
      {state.sharing === "on" && onSharingChange ? (
        <button type="button" data-fancy-audio="sharing-stop" onClick={() => onSharingChange(false)}>
          {text.stopSharing}
        </button>
      ) : null}
      {offerSharing && state.sharing === "off" && state.status === "running" && onSharingChange ? (
        <button type="button" data-fancy-audio="sharing-start" onClick={() => onSharingChange(true)}>
          {text.share}
        </button>
      ) : null}
      {live && onStop ? (
        <button type="button" data-fancy-audio="capture-stop" onClick={() => onStop()}>
          {text.stop}
        </button>
      ) : null}
    </div>
  );
}
