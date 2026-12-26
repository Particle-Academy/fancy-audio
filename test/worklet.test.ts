import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyseBuffer, decodeEvent, SIGNAL_COUNT, type AnalysisEvent } from "../src/analysis";
import { PROCESSOR_NAME, unpackFrame } from "../src/live/protocol";
import { drums } from "./support/synth";

interface Processor {
  port: { onmessage: (event: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn> };
  process(inputs: Float32Array[][]): boolean;
}

describe("the worklet processor", () => {
  let Registered: new (options: unknown) => Processor;
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal("sampleRate", 48000);
    vi.stubGlobal(
      "AudioWorkletProcessor",
      class {
        port = { onmessage: null, postMessage: vi.fn() };
      },
    );
    vi.stubGlobal("registerProcessor", (name: string, ctor: typeof Registered) => {
      expect(name).toBe(PROCESSOR_NAME);
      Registered = ctor;
    });
    await import("../src/live/worklet");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives exactly what offline analysis gives, and uses returned buffers again", () => {
    const audio = drums("backbeat", 120, 4);
    const options = { bands: 8 as const };
    const want = analyseBuffer({ channels: [audio], sampleRate: 48000 }, options);
    const processor = new Registered({ processorOptions: { analysis: options } });
    const frames: number[] = [];
    const events: AnalysisEvent[] = [];
    const buffers = new Set<unknown>();
    processor.port.postMessage.mockImplementation((buffer: ArrayBuffer) => {
      buffers.add(buffer);
      const frame = unpackFrame(buffer);
      frames.push(...frame.signals);
      for (let i = 0; i < frame.eventCount; i++) events.push(decodeEvent(frame.events, i));
      processor.port.onmessage({ data: buffer });
    });
    for (let i = 0; i + 128 <= audio.length; i += 128) {
      const block = audio.subarray(i, i + 128);
      expect(processor.process([[block, block]])).toBe(true);
    }
    expect(frames).toHaveLength(want.frameCount * SIGNAL_COUNT);
    expect(frames).toEqual([...want.frames]);
    expect(events).toEqual(want.events);
    expect(buffers.size).toBe(1);
  });

  it("keeps time without input, and ends when told to stop", () => {
    const processor = new Registered({});
    for (let i = 0; i < 8; i++) processor.process([[]]);
    expect(processor.port.postMessage).toHaveBeenCalledTimes(2);
    processor.port.onmessage({ data: "stop" });
    expect(processor.process([[]])).toBe(false);
  });
});
