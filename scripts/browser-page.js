// Runs in the page of browser-check.mjs. A file, not inline, because the page's policy forbids inline script.
import { AudioInput, SIGNAL, SIGNAL_COUNT } from "/dist/index.js";
import { Modulator } from "/dist/modulate.js";

const violations = [];
document.addEventListener("securitypolicyviolation", (e) => violations.push(`${e.violatedDirective} ${e.blockedURI}`));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(test, ms = 15000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (test()) return true;
    await wait(20);
  }
  return false;
}

function wav(buffer) {
  const pcm = buffer.getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  pcm.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  return view.buffer;
}

/** An oscillator, on all the time or as 20 ms ticks at a tempo. */
function render(hz, seconds, bpm) {
  const context = new OfflineAudioContext(1, 48000 * seconds, 48000);
  const oscillator = new OscillatorNode(context, { frequency: hz });
  const gain = new GainNode(context, { gain: bpm ? 0 : 0.5 });
  if (bpm) {
    for (let t = 0.1; t < seconds; t += 60 / bpm) {
      gain.gain.setValueAtTime(0.8, t);
      gain.gain.setTargetAtTime(0, t, 0.005);
    }
  }
  oscillator.connect(gain).connect(context.destination);
  oscillator.start();
  return context.startRendering();
}

window.checks = {
  async offlineWorklet() {
    const context = new OfflineAudioContext(1, 48000, 48000);
    await context.audioWorklet.addModule("/dist/worklet.js");
    const node = new AudioWorkletNode(context, "fancy-audio-analyser", { processorOptions: { analysis: { bands: 8 } } });
    let frames = 0;
    let last = null;
    node.port.onmessage = ({ data }) => {
      frames++;
      last = new Float32Array(data.slice(data.byteLength - SIGNAL_COUNT * 4));
    };
    const oscillator = new OscillatorNode(context, { frequency: 1000 });
    oscillator.connect(node).connect(context.destination);
    oscillator.start();
    await context.startRendering();
    await until(() => frames >= 93, 3000);
    return { frames, centroid: last[SIGNAL.SPECTRUM_CENTROID], chromaB: last[SIGNAL.CHROMA + 11], rms: last[SIGNAL.LEVEL_RMS], groups: [...last.subarray(SIGNAL.BAND_LOW, SIGNAL.BAND_HIGH + 1)], brightness: last[SIGNAL.SPECTRUM_BRIGHTNESS] };
  },

  /** Also shows whether autoplay rules held it back: the driver clicks to go on. */
  async file(options) {
    const input = (window.input = new AudioInput(options));
    let beats = 0;
    let frames = 0;
    input.on("beat", () => beats++);
    input.on("frame", () => frames++);
    const states = [];
    input.on("state", (s) => states.push(s.status));
    document.addEventListener("click", () => input.resume());
    const file = wav(await render(1500, 9, 120));
    const first = (await input.start({ kind: "file", file })).status;
    window.waiting = true;
    await until(() => input.state.status === "running");
    const { mode, modeReason } = input.state;
    let bpm = 0;
    let confidence = 0;
    /** Whether the loudest band is the one that holds the 1500 Hz ticks. */
    let bandHoldsTone = 0;
    let midOnsets = 0;
    const bands = input.bandFrequencies;
    input.on("onset", () => {
      const levels = input.signals.subarray(SIGNAL.BAND, SIGNAL.BAND + bands.length);
      const { lower, upper } = bands[levels.indexOf(Math.max(...levels))];
      if (lower <= 1500 && upper > 1500) bandHoldsTone++;
    });
    input.on("frame", (s) => {
      if (s[SIGNAL.ONSET_MID] === 1) midOnsets++;
      bpm = input.read("tempo.bpm");
      confidence = input.read("tempo.confidence");
    });
    await until(() => input.state.status === "stopped");
    return { first, mode, modeReason, bpm, confidence, beats, frames, bandHoldsTone, midOnsets, bandsAfterStop: input.bandFrequencies, end: input.state.stopReason, states };
  },

  async microphone() {
    const input = new AudioInput();
    let peak = 0;
    input.on("frame", (s) => (peak = Math.max(peak, s[SIGNAL.LEVEL_PEAK])));
    const tracks = [];
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await ask(c);
      tracks.push(...stream.getTracks());
      return stream;
    };
    const state = await input.start({ kind: "microphone" });
    await wait(2500);
    const during = tracks.map((t) => t.readyState);
    input.stop();
    return { status: state.status, code: state.error?.code, mode: state.mode, peak, during, after: tracks.map((t) => t.readyState) };
  },

  /** The driver stays away for 6 s, so the first try has no click behind it, then clicks. */
  async sharing() {
    const input = new AudioInput();
    const modulator = new Modulator({
      version: 1,
      nodes: [{ id: "loud", type: "signal", signal: "level.peak" }],
      outputs: [{ name: "size", from: "loud" }],
    });
    let size = 0;
    input.on("frame", (s) => (size = Math.max(size, modulator.evaluate(s, input.read("time"))[0])));
    await input.start({ kind: "microphone" });
    const before = input.state.sharing;
    await wait(6000);
    const withoutClick = input.setLiveSharing(true);
    let withClick = null;
    document.addEventListener("click", () => (withClick = input.setLiveSharing(true)));
    await until(() => withClick !== null);
    input.stop();
    return { before, withoutClick, withClick, after: input.state.sharing, size };
  },

  async stopDuringPrompt() {
    const input = new AudioInput();
    const tracks = [];
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await ask(c);
      tracks.push(...stream.getTracks());
      return stream;
    };
    void input.start({ kind: "microphone" });
    input.stop();
    await until(() => tracks.length > 0, 5000);
    await wait(50);
    return { status: input.state.status, tracks: tracks.map((t) => t.readyState) };
  },

  async stream(url) {
    const input = new AudioInput();
    const { status, error } = await input.start({ kind: "stream", url });
    input.stop();
    return { status, code: error?.code };
  },

  violations: () => violations,
};
window.ready = true;
// Started by the page itself: a call from the driver would count as a user gesture.
if (location.hash) {
  window.result = window.checks.file(location.hash === "#missing" ? { workletUrl: "/dist/missing.js" } : {});
}
