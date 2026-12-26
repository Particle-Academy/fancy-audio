import { SignalAnalyser, type ResolvedAnalyserOptions } from "../analysis";
import { PROCESSOR_NAME, unpackFrame } from "./protocol";
import { SourceFailure, type AnalysisMode, type MainThreadReason } from "./state";

export type FrameHandler = (signals: Float32Array, events: Float64Array, eventCount: number) => void;

/** The point where audio enters the analyser. */
export interface Tap {
  readonly input: AudioNode;
  readonly mode: AnalysisMode;
  readonly reason: MainThreadReason | null;
  release(): void;
}

export interface TapSettings {
  mode: "auto" | "main-thread";
  workletUrl: string | null;
  mainThreadBufferSize: number;
  analysis: ResolvedAnalyserOptions;
}

export async function createTap(
  context: BaseAudioContext,
  settings: TapSettings,
  onFrame: FrameHandler,
  onCrash: () => void,
): Promise<Tap> {
  let reason: MainThreadReason;
  if (settings.mode === "main-thread") reason = "requested";
  else if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") reason = "not-supported";
  else if (settings.workletUrl === null) reason = "no-worklet-url";
  else {
    try {
      await context.audioWorklet.addModule(settings.workletUrl);
      return workletTap(context, settings, onFrame, onCrash);
    } catch {
      // Refused by the content security policy, not found, or not our file.
      reason = "load-failed";
    }
  }
  return mainThreadTap(context, settings, onFrame, reason);
}

function workletTap(context: BaseAudioContext, settings: TapSettings, onFrame: FrameHandler, onCrash: () => void): Tap {
  const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
    processorOptions: { analysis: settings.analysis },
  });
  node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    const frame = unpackFrame(data);
    onFrame(frame.signals, frame.events, frame.eventCount);
    node.port.postMessage(data, [data]);
  };
  node.onprocessorerror = onCrash;
  // The output is silent. Some browsers only run nodes that lead to the destination.
  node.connect(context.destination);
  return {
    input: node,
    mode: "worklet",
    reason: null,
    release() {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.port.postMessage("stop");
      node.port.close();
      node.disconnect();
    },
  };
}

function mainThreadTap(
  context: BaseAudioContext,
  settings: TapSettings,
  onFrame: FrameHandler,
  reason: MainThreadReason,
): Tap {
  if (typeof context.createScriptProcessor !== "function") {
    throw new SourceFailure("unsupported", "no-processing", "This browser cannot hand audio samples to the page.");
  }
  const analyser = new SignalAnalyser(context.sampleRate, settings.analysis);
  // Deprecated, and still the only way without a worklet to get every sample
  // exactly once. An AnalyserNode would skip or repeat some, which ruins tempo.
  const node = context.createScriptProcessor(settings.mainThreadBufferSize, 2, 1);
  node.onaudioprocess = ({ inputBuffer }) => {
    const left = inputBuffer.getChannelData(0);
    const right = inputBuffer.numberOfChannels > 1 ? inputBuffer.getChannelData(1) : null;
    analyser.process(left, right, (a) => onFrame(a.signals, a.rawEvents, a.eventCount));
  };
  node.connect(context.destination);
  return {
    input: node,
    mode: "main-thread",
    reason,
    release() {
      node.onaudioprocess = null;
      node.disconnect();
    },
  };
}
