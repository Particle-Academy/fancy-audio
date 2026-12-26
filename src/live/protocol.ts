import { EVENT_CAPACITY, EVENT_STRIDE, SIGNAL_COUNT, type SignalAnalyser } from "../analysis";

/** Name the worklet file registers its processor under. */
export const PROCESSOR_NAME = "fancy-audio-analyser";

/**
 * One frame on its way from the worklet: the event count and the events as
 * doubles, then the signals as floats. Buffers are handed back and used again.
 */
const EVENT_DOUBLES = 1 + EVENT_CAPACITY * EVENT_STRIDE;
export const SIGNALS_OFFSET = EVENT_DOUBLES * 8;
export const FRAME_BYTES = SIGNALS_OFFSET + SIGNAL_COUNT * 4;

export function packFrame(analyser: SignalAnalyser, buffer: ArrayBuffer): void {
  const events = new Float64Array(buffer, 0, EVENT_DOUBLES);
  events[0] = analyser.eventCount;
  events.set(analyser.rawEvents, 1);
  new Float32Array(buffer, SIGNALS_OFFSET, SIGNAL_COUNT).set(analyser.signals);
}

export function unpackFrame(buffer: ArrayBuffer): { signals: Float32Array; events: Float64Array; eventCount: number } {
  const all = new Float64Array(buffer, 0, EVENT_DOUBLES);
  return {
    signals: new Float32Array(buffer, SIGNALS_OFFSET, SIGNAL_COUNT),
    events: all.subarray(1),
    eventCount: all[0],
  };
}
