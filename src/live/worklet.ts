import { SignalAnalyser, type AnalyserOptions } from "../analysis";
import { FRAME_BYTES, packFrame, PROCESSOR_NAME } from "./protocol";

/*
 * The AudioWorklet module, published as its own file (`/worklet`) so it loads
 * under a strict content security policy. Runs in AudioWorkletGlobalScope: no
 * window, no fetch, no console guarantees.
 */
declare const sampleRate: number;
declare const registerProcessor: (name: string, ctor: unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const EMPTY = new Float32Array(128);

class FancyAudioProcessor extends AudioWorkletProcessor {
  private readonly analyser: SignalAnalyser;
  private readonly pool: ArrayBuffer[] = [];
  private stopped = false;

  constructor(options: { processorOptions?: { analysis?: AnalyserOptions } }) {
    super();
    this.analyser = new SignalAnalyser(sampleRate, options.processorOptions?.analysis);
    this.port.onmessage = ({ data }) => {
      if (data === "stop") this.stopped = true;
      else if (data instanceof ArrayBuffer && data.byteLength === FRAME_BYTES && this.pool.length < 8) this.pool.push(data);
    };
  }

  private readonly send = (analyser: SignalAnalyser) => {
    const buffer = this.pool.pop() ?? new ArrayBuffer(FRAME_BYTES);
    packFrame(analyser, buffer);
    this.port.postMessage(buffer, [buffer]);
  };

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    // No channels means nothing is playing into the node. Time still passes.
    const [left, right] = inputs[0] ?? [];
    if (left) this.analyser.process(left, right, this.send);
    else this.analyser.process(EMPTY, null, this.send);
    return true;
  }
}

try {
  registerProcessor(PROCESSOR_NAME, FancyAudioProcessor);
} catch {
  // Already registered: the same module was loaded from a second URL.
}
