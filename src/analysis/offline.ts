import { decodeEvent, SignalAnalyser, type AnalysisEvent } from "./analyser";
import type { BandFrequency } from "./bands";
import type { AnalyserOptions } from "./options";
import { SIGNAL_COUNT } from "./signals";

export interface BufferInput {
  /** One Float32Array per channel. The first two are used; one means mono. */
  channels: readonly Float32Array[];
  sampleRate: number;
}

export interface BufferAnalysis {
  frameCount: number;
  /** Seconds between frames. */
  frameSeconds: number;
  /** All frames one after another: frame `f`, signal `s` is at `f * SIGNAL_COUNT + s`. */
  frames: Float32Array;
  events: AnalysisEvent[];
  /** Where each band lies, lowest first. */
  bandFrequencies: readonly BandFrequency[];
}

/**
 * Analyse a whole buffer with the same analyser that runs live. This blocks the
 * calling thread until it is done; for a long file call it in a worker.
 */
export function analyseBuffer(input: BufferInput, options?: AnalyserOptions): BufferAnalysis {
  const [left, right] = input.channels;
  if (!left) throw new RangeError("fancy-audio: analyseBuffer needs at least one channel.");
  const analyser = new SignalAnalyser(input.sampleRate, options);
  const { hopSize } = analyser.options;
  const frames = new Float32Array(Math.floor(left.length / hopSize) * SIGNAL_COUNT);
  const events: AnalysisEvent[] = [];
  let frameCount = 0;
  analyser.process(left, right, (a) => {
    frames.set(a.signals, frameCount * SIGNAL_COUNT);
    for (let i = 0; i < a.eventCount; i++) events.push(decodeEvent(a.rawEvents, i));
    frameCount++;
  });
  return { frameCount, frameSeconds: hopSize / input.sampleRate, frames, events, bandFrequencies: analyser.bandFrequencies };
}
