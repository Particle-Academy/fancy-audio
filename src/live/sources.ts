import { SourceFailure, type AudioSourceKind, type StopReason } from "./state";

export type AudioSource =
  /** A microphone. Browser voice processing is off by default, because it removes music. */
  | { kind: "microphone"; deviceId?: string; constraints?: MediaTrackConstraints }
  /** A local file, decoded in the browser and played. */
  | { kind: "file"; file: Blob | ArrayBuffer; loop?: boolean; monitor?: boolean }
  /** An audio or video element already on the page. It keeps playing after stop. */
  | { kind: "element"; element: HTMLMediaElement }
  /** Sound of a tab or screen the person picks in the browser's dialog. */
  | { kind: "tab" }
  /** An http(s) audio URL whose server allows cross-origin reads. */
  | { kind: "stream"; url: string; monitor?: boolean };

export interface OpenSettings {
  streamTimeoutMs: number;
  maxFileBytes: number;
}

/** A source that is ready to connect. `release` may be called more than once. */
export interface OpenSource {
  readonly node: AudioNode;
  readonly label: string;
  /** Live capture tracks, empty for sources that capture nothing. */
  readonly tracks: readonly MediaStreamTrack[];
  /** Set when the browser refused to start playback without a tap. */
  retryPlayback?: () => Promise<void>;
  release(): void;
}

export const captures = (kind: AudioSourceKind): boolean => kind === "microphone" || kind === "tab";

/** The live stream a media element plays (`srcObject`), which may be a microphone in disguise. */
export const liveStreamOf = (source: AudioSource): unknown =>
  source.kind === "element" ? ((source.element as HTMLMediaElement).srcObject ?? null) : null;

/** Label for a source before it is open. A stream shows its host only: the full URL can hold a token. */
export function describeSource(source: AudioSource): string {
  switch (source.kind) {
    case "microphone":
      return "Microphone";
    case "tab":
      return "Tab audio";
    case "file":
      return "name" in source.file && typeof source.file.name === "string" ? source.file.name : "Audio file";
    case "element":
      return "Media element";
    case "stream":
      try {
        return new URL(source.url, document.baseURI).host;
      } catch {
        return "Stream";
      }
  }
}

/** Refuse a malformed source before anything is opened. */
export function checkSource(source: AudioSource): void {
  const invalid = (message: string) => new SourceFailure("error", "invalid-source", message);
  if (typeof source !== "object" || source === null) throw invalid("source must be an object with a kind.");
  switch (source.kind) {
    case "microphone":
    case "tab":
      return;
    case "file":
      if (!(source.file instanceof ArrayBuffer) && typeof (source.file as Blob | undefined)?.arrayBuffer !== "function") {
        throw invalid("A file source needs a File, Blob or ArrayBuffer.");
      }
      return;
    case "element":
      if (typeof (source.element as HTMLMediaElement | undefined)?.play !== "function") {
        throw invalid("An element source needs an <audio> or <video> element.");
      }
      return;
    case "stream": {
      let protocol: string;
      try {
        protocol = new URL(source.url, document.baseURI).protocol;
      } catch {
        throw invalid("A stream source needs a valid URL.");
      }
      if (protocol !== "https:" && protocol !== "http:") throw invalid("A stream URL must start with https: or http:.");
      return;
    }
    default:
      throw invalid(`Unknown source kind "${String((source as { kind?: unknown }).kind)}".`);
  }
}

/** False only when the page's Permissions-Policy is readable and refuses the feature. */
function policyAllows(feature: string): boolean {
  type Policy = { allowsFeature?: (name: string) => boolean; features?: () => string[] };
  const holder = document as Document & { permissionsPolicy?: Policy; featurePolicy?: Policy };
  const policy = holder.permissionsPolicy ?? holder.featurePolicy;
  if (typeof policy?.allowsFeature !== "function") return true;
  // A browser that does not know the feature also answers false.
  if (typeof policy.features === "function" && !policy.features().includes(feature)) return true;
  return policy.allowsFeature(feature);
}

export function captureFailure(error: unknown, kind: "microphone" | "tab"): SourceFailure {
  const name = (error as { name?: string } | null)?.name ?? "";
  const detail = (error as { message?: string } | null)?.message || name || "Unknown error";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return new SourceFailure("denied", "not-allowed", detail);
    case "SecurityError":
      return new SourceFailure("blocked-by-policy", "security", detail);
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return new SourceFailure("no-device", "not-found", detail);
    case "InvalidStateError":
      // Screen capture has to be asked for from a click or key press.
      if (kind === "tab") return new SourceFailure("needs-gesture", "gesture-required", detail);
      return new SourceFailure("error", "invalid-state", detail);
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return new SourceFailure("error", "device-unavailable", detail);
    case "NotSupportedError":
      return new SourceFailure("unsupported", "not-supported", detail);
    default:
      return new SourceFailure("error", "capture-failed", detail);
  }
}

async function openCapture(
  source: Extract<AudioSource, { kind: "microphone" | "tab" }>,
  context: AudioContext,
  signal: AbortSignal,
  onEnd: (reason: StopReason) => void,
): Promise<OpenSource> {
  const tab = source.kind === "tab";
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (typeof (tab ? devices?.getDisplayMedia : devices?.getUserMedia) !== "function") {
    throw globalThis.isSecureContext === false
      ? new SourceFailure("unsupported", "insecure-context", "Audio capture needs a page served over https.")
      : new SourceFailure("unsupported", "not-supported", `This browser cannot capture ${tab ? "tab audio" : "a microphone"}.`);
  }
  if (!policyAllows(tab ? "display-capture" : "microphone")) {
    throw new SourceFailure("blocked-by-policy", "permissions-policy", "This page's Permissions-Policy does not allow it.");
  }

  const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  let stream: MediaStream;
  try {
    stream = tab
      ? // Browsers only offer audio together with video, so video is asked for and left unused.
        await devices!.getDisplayMedia({ video: true, audio: plain })
      : await devices!.getUserMedia({
          audio: {
            ...plain,
            ...(source.deviceId ? { deviceId: { exact: source.deviceId } } : {}),
            ...source.constraints,
          },
        });
  } catch (error) {
    throw captureFailure(error, source.kind);
  }

  const all = stream.getTracks();
  const onTrackEnd = () => onEnd("track-ended");
  let node: MediaStreamAudioSourceNode | null = null;
  const release = () => {
    for (const track of all) {
      track.removeEventListener("ended", onTrackEnd);
      track.stop();
    }
    node?.disconnect();
  };
  // The answer can arrive after stop: the person took their time with the prompt.
  if (signal.aborted) {
    release();
    throw new SourceFailure("error", "aborted", "Stopped before the source was ready.");
  }
  const audio = stream.getAudioTracks();
  if (audio.length === 0) {
    release();
    throw new SourceFailure(
      "no-device",
      "no-audio-track",
      tab ? "The shared tab or screen came without audio. Choose a tab and turn on its audio." : "No audio track.",
    );
  }
  for (const track of stream.getVideoTracks()) track.enabled = false;
  for (const track of all) track.addEventListener("ended", onTrackEnd);
  try {
    node = context.createMediaStreamSource(stream);
  } catch (error) {
    release();
    throw captureFailure(error, source.kind);
  }
  return { node, label: audio[0].label || describeSource(source), tracks: all, release };
}

async function openFile(
  source: Extract<AudioSource, { kind: "file" }>,
  context: AudioContext,
  settings: OpenSettings,
  signal: AbortSignal,
  onEnd: (reason: StopReason) => void,
): Promise<OpenSource> {
  const { file } = source;
  const size = file instanceof ArrayBuffer ? file.byteLength : file.size;
  if (size > settings.maxFileBytes) {
    throw new SourceFailure("error", "file-too-large", `The file is ${size} bytes; maxFileBytes is ${settings.maxFileBytes}.`);
  }
  let decoded: AudioBuffer;
  try {
    // Decoding takes the buffer away from its owner, so a caller's buffer is copied.
    const bytes = file instanceof ArrayBuffer ? file.slice(0) : await file.arrayBuffer();
    decoded = await context.decodeAudioData(bytes);
  } catch (error) {
    throw new SourceFailure("error", "decode-failed", (error as Error | null)?.message || "The browser cannot decode this file.");
  }
  if (signal.aborted) throw new SourceFailure("error", "aborted", "Stopped before the source was ready.");
  const node = context.createBufferSource();
  node.buffer = decoded;
  node.loop = source.loop === true;
  node.onended = () => onEnd("source-ended");
  if (source.monitor !== false) node.connect(context.destination);
  let started = false;
  return {
    node,
    label: describeSource(source),
    tracks: [],
    // Started by the input once the analyser is attached, so the first samples are not lost.
    retryPlayback: async () => {
      if (!started) node.start();
      started = true;
    },
    release() {
      node.onended = null;
      if (started) node.stop();
      node.disconnect();
    },
  };
}

/**
 * An element can be routed into Web Audio once in its life, and from then on it
 * is only heard through that context. So the route is remembered and left open.
 */
const elementRoutes = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

export const elementContext = (element: HTMLMediaElement): AudioContext | null =>
  (elementRoutes.get(element)?.context as AudioContext | undefined) ?? null;

/** True when reading the element would give silence instead of an error. */
function elementIsTainted(element: HTMLMediaElement): boolean {
  const url = element.currentSrc || element.src;
  if (!url || element.srcObject || element.crossOrigin !== null) return false;
  try {
    const { protocol, origin } = new URL(url, document.baseURI);
    return (protocol === "http:" || protocol === "https:") && origin !== location.origin;
  } catch {
    return false;
  }
}

function openElement(source: Extract<AudioSource, { kind: "element" }>, context: AudioContext): OpenSource {
  const { element } = source;
  let node = elementRoutes.get(element);
  if (!node) {
    if (elementIsTainted(element)) {
      throw new SourceFailure(
        "cors-blocked",
        "element-without-cors",
        'The element plays audio from another site. Set crossorigin="anonymous" on it and allow this site on that server.',
      );
    }
    try {
      node = context.createMediaElementSource(element);
    } catch (error) {
      throw new SourceFailure(
        "error",
        "element-in-use",
        (error as Error | null)?.message || "Another AudioContext already uses this element.",
      );
    }
    node.connect(context.destination);
    elementRoutes.set(element, node);
  }
  return { node, label: describeSource(source), tracks: [], release() {} };
}

/** Media elements report a refused cross-origin read like any other load error, so ask again with fetch. */
async function explainLoadFailure(url: string, signal: AbortSignal): Promise<SourceFailure> {
  const reach = async (mode: RequestMode): Promise<Response | null> => {
    const stop = new AbortController();
    const cancel = () => stop.abort();
    signal.addEventListener("abort", cancel);
    try {
      const response = await fetch(url, { mode, credentials: "omit", signal: stop.signal });
      return response;
    } catch {
      return null;
    } finally {
      signal.removeEventListener("abort", cancel);
      // Only the headers matter; a radio stream would never end.
      stop.abort();
    }
  };
  const readable = await reach("cors");
  if (readable) {
    return readable.ok
      ? new SourceFailure("error", "decode-failed", "The browser cannot play this stream.")
      : new SourceFailure("error", "network", `The server answered ${readable.status}.`);
  }
  if (await reach("no-cors")) {
    return new SourceFailure("cors-blocked", "stream-without-cors", "The stream's server does not allow this site to read it.");
  }
  return new SourceFailure("error", "network", "The stream could not be reached.");
}

async function openStream(
  source: Extract<AudioSource, { kind: "stream" }>,
  context: AudioContext,
  settings: OpenSettings,
  signal: AbortSignal,
  onEnd: (reason: StopReason) => void,
): Promise<OpenSource> {
  const url = new URL(source.url, document.baseURI).href;
  const element = document.createElement("audio");
  element.crossOrigin = "anonymous";
  element.preload = "auto";
  element.src = url;
  let node: MediaElementAudioSourceNode | null = null;
  const ended = () => onEnd("source-ended");
  const release = () => {
    element.removeEventListener("ended", ended);
    element.pause();
    element.removeAttribute("src");
    // Without this the browser may keep downloading.
    element.load();
    node?.disconnect();
  };

  let gesture = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      element.play(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new SourceFailure("error", "timeout", `The stream did not start within ${settings.streamTimeoutMs} ms.`)),
          settings.streamTimeoutMs,
        );
        signal.addEventListener("abort", () => reject(new SourceFailure("error", "aborted", "Stopped.")), { once: true });
      }),
    ]);
  } catch (error) {
    if ((error as { name?: string }).name === "NotAllowedError") {
      gesture = true;
    } else {
      release();
      throw error instanceof SourceFailure ? error : await explainLoadFailure(url, signal);
    }
  } finally {
    clearTimeout(timer);
  }
  if (signal.aborted) {
    release();
    throw new SourceFailure("error", "aborted", "Stopped before the source was ready.");
  }
  node = context.createMediaElementSource(element);
  if (source.monitor !== false) node.connect(context.destination);
  element.addEventListener("ended", ended);
  return {
    node,
    label: describeSource(source),
    tracks: [],
    retryPlayback: gesture ? () => element.play() : undefined,
    release,
  };
}

export async function openSource(
  source: AudioSource,
  context: AudioContext,
  settings: OpenSettings,
  signal: AbortSignal,
  onEnd: (reason: StopReason) => void,
): Promise<OpenSource> {
  switch (source.kind) {
    case "microphone":
    case "tab":
      return openCapture(source, context, signal, onEnd);
    case "file":
      return openFile(source, context, settings, signal, onEnd);
    case "element":
      return openElement(source, context);
    case "stream":
      return openStream(source, context, settings, signal, onEnd);
  }
}

/** What the browser says about microphone permission, without asking the person. */
export async function microphonePermission(): Promise<"granted" | "denied" | "prompt" | "unknown"> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return status.state;
  } catch {
    return "unknown";
  }
}
