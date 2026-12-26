import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioInput, SIGNAL, SignalAnalyser, type AudioInputOptions, type AudioInputState, type AudioSource } from "../src/index";
import {
  deferred,
  FakeContext,
  FakeStream,
  FakeTrack,
  FakeWorkletNode,
  installBrowser,
  micStream,
  tick,
  uninstallBrowser,
} from "./support/fakes";
import { noise, sine } from "./support/synth";

let browser: ReturnType<typeof installBrowser>;
beforeEach(() => {
  browser = installBrowser();
});
afterEach(uninstallBrowser);

const MIC: AudioSource = { kind: "microphone" };
const make = (options: AudioInputOptions = {}) => new AudioInput({ gestureTimeoutMs: 20, workletUrl: "/worklet.js", ...options });
const named = (name: string, message = name) => Object.assign(new Error(message), { name });
const history = (input: AudioInput) => {
  const seen: AudioInputState["status"][] = [];
  input.on("state", (s) => seen.push(s.status));
  return seen;
};

describe("states", () => {
  it("goes idle, requesting, running, stopped with a microphone", async () => {
    const input = make();
    expect(input.state.status).toBe("idle");
    expect(FakeContext.all).toHaveLength(0);
    const seen = history(input);
    const state = await input.start(MIC);
    expect(state).toMatchObject({
      status: "running",
      capturing: true,
      permission: "granted",
      mode: "worklet",
      modeReason: null,
      source: { kind: "microphone", label: "Fake microphone" },
    });
    input.stop();
    expect(input.state).toMatchObject({ status: "stopped", capturing: false, stopReason: "requested" });
    expect(seen[0]).toBe("requesting");
    expect(seen.slice(-2)).toEqual(["running", "stopped"]);
    expect(JSON.parse(JSON.stringify(input.state))).toEqual(input.state);
  });

  it("asks for a microphone without voice processing, and lets constraints change that", async () => {
    const input = make();
    await input.start({ kind: "microphone", deviceId: "abc", constraints: { noiseSuppression: true } });
    expect(browser.getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, deviceId: { exact: "abc" } },
    });
  });

  it.each([
    ["NotAllowedError", "denied"],
    ["NotFoundError", "no-device"],
    ["OverconstrainedError", "no-device"],
    ["SecurityError", "blocked-by-policy"],
    ["NotReadableError", "error"],
    ["SomethingNew", "error"],
  ])("shows %s as %s", async (name, status) => {
    browser.getUserMedia.mockRejectedValue(named(name, "why"));
    const input = make();
    const state = await input.start(MIC);
    expect(state).toMatchObject({ status, capturing: false, error: { message: "why" } });
    expect(FakeContext.all[0].state).toBe("closed");
    // Stopping afterwards must not hide what went wrong.
    input.stop();
    expect(input.state.status).toBe(status);
  });

  it("reports a Permissions-Policy refusal without asking", async () => {
    Object.defineProperty(document, "featurePolicy", {
      configurable: true,
      value: { features: () => ["microphone"], allowsFeature: () => false },
    });
    expect((await make().start(MIC)).status).toBe("blocked-by-policy");
    expect(browser.getUserMedia).not.toHaveBeenCalled();
    // The browser also says false for a feature it does not know. That is not a refusal.
    expect((await make().start({ kind: "tab" })).status).toBe("running");
  });

  it("reports missing APIs as unsupported, and says when https is the reason", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    vi.stubGlobal("isSecureContext", false);
    expect(await make().start(MIC)).toMatchObject({ status: "unsupported", error: { code: "insecure-context" } });
    vi.stubGlobal("isSecureContext", true);
    expect(await make().start({ kind: "tab" })).toMatchObject({ status: "unsupported", error: { code: "not-supported" } });
    vi.stubGlobal("AudioContext", undefined);
    expect(await make().start(MIC)).toMatchObject({ status: "unsupported", error: { code: "no-web-audio" } });
  });

  it("waits for a tap when the browser needs one, and continues after resume", async () => {
    FakeContext.gesture = false;
    const input = make();
    expect((await input.start(MIC)).status).toBe("needs-gesture");
    expect(input.state.capturing).toBe(true);
    // A resume that is still refused comes back instead of hanging.
    expect((await input.resume()).status).toBe("needs-gesture");
    FakeContext.gesture = true;
    expect((await input.resume()).status).toBe("running");
    // iOS suspends the context for a phone call.
    FakeContext.all[0].change("suspended");
    expect(input.state.status).toBe("needs-gesture");
    FakeContext.all[0].change("running");
    expect(input.state.status).toBe("running");
  });

  it("shows invalid sources as an error", async () => {
    for (const source of [null, { kind: "radio" }, { kind: "file" }, { kind: "element" }, { kind: "stream", url: "javascript:alert(1)" }]) {
      expect(await make().start(source as AudioSource)).toMatchObject({ status: "error", error: { code: "invalid-source" } });
    }
  });
});

describe("releasing capture", () => {
  it("stops every track and closes the context", async () => {
    const stream = micStream();
    browser.getUserMedia.mockResolvedValue(stream);
    const input = make();
    await input.start(MIC);
    input.stop();
    expect(stream.tracks[0].readyState).toBe("ended");
    expect(FakeContext.all[0].state).toBe("closed");
    expect(FakeWorkletNode.last!.sent).toContain("stop");
    expect(FakeWorkletNode.last!.closed).toBe(true);
  });

  it("stops a stream that arrives after stop, while the prompt was open", async () => {
    const prompt = deferred<unknown>();
    browser.getUserMedia.mockReturnValue(prompt.promise);
    const input = make();
    const started = input.start(MIC);
    await tick();
    input.stop();
    expect((await started).status).toBe("stopped");
    const stream = micStream();
    prompt.resolve(stream);
    await tick();
    expect(stream.tracks[0].readyState).toBe("ended");
    expect(input.state).toMatchObject({ status: "stopped", capturing: false });
  });

  it("ignores a refusal that arrives after stop", async () => {
    const prompt = deferred<unknown>();
    browser.getUserMedia.mockReturnValue(prompt.promise);
    const input = make();
    void input.start(MIC);
    input.stop();
    prompt.reject(named("NotAllowedError"));
    await tick();
    expect(input.state.status).toBe("stopped");
  });

  it("keeps only the newest of two overlapping starts", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    browser.getUserMedia.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const input = make();
    void input.start(MIC);
    void input.start(MIC);
    const [a, b] = [micStream(), micStream()];
    second.resolve(b);
    await tick();
    first.resolve(a);
    await tick();
    expect(a.tracks[0].readyState).toBe("ended");
    expect(b.tracks[0].readyState).toBe("live");
    expect(input.state.status).toBe("running");
  });

  it("releases tracks when stopped while the worklet is loading", async () => {
    const module = deferred<void>();
    FakeContext.addModule = () => module.promise;
    const stream = micStream();
    browser.getUserMedia.mockResolvedValue(stream);
    const input = make();
    void input.start(MIC);
    await tick();
    expect(input.state.capturing).toBe(true);
    input.stop();
    expect(stream.tracks[0].readyState).toBe("ended");
    module.resolve();
    await tick();
    expect(input.state.status).toBe("stopped");
    expect(FakeWorkletNode.last!.closed).toBe(true);
  });

  it("releases tracks when a listener stops the input as soon as capture starts", async () => {
    const stream = micStream();
    browser.getUserMedia.mockResolvedValue(stream);
    const input = make();
    input.on("state", (s) => s.capturing && input.stop());
    await input.start(MIC);
    await tick();
    expect(stream.tracks[0].readyState).toBe("ended");
    expect(input.state.status).toBe("stopped");
  });

  it("stops when the person ends capture in the browser", async () => {
    const stream = new FakeStream([new FakeTrack("audio"), new FakeTrack("video")]);
    browser.getDisplayMedia.mockResolvedValue(stream);
    const input = make();
    await input.start({ kind: "tab" });
    stream.tracks[1].endedByUser();
    expect(input.state).toMatchObject({ status: "stopped", stopReason: "track-ended" });
    expect(stream.tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);
  });

  it("releases capture when the analyser crashes", async () => {
    const stream = micStream();
    browser.getUserMedia.mockResolvedValue(stream);
    const input = make();
    await input.start(MIC);
    FakeWorkletNode.last!.onprocessorerror!();
    expect(input.state).toMatchObject({ status: "error", capturing: false, error: { code: "analyser-crashed" } });
    expect(stream.tracks[0].readyState).toBe("ended");
  });
});

describe("tab audio", () => {
  it("reports a shared tab without audio, and releases its video", async () => {
    const stream = new FakeStream([new FakeTrack("video")]);
    browser.getDisplayMedia.mockResolvedValue(stream);
    expect(await make().start({ kind: "tab" })).toMatchObject({ status: "no-device", error: { code: "no-audio-track" } });
    expect(stream.tracks[0].readyState).toBe("ended");
  });

  it("asks for a tap when the browser wants the request to come from one", async () => {
    browser.getDisplayMedia.mockRejectedValueOnce(named("InvalidStateError"));
    const input = make();
    expect((await input.start({ kind: "tab" })).status).toBe("needs-gesture");
    expect((await input.resume()).status).toBe("running");
    browser.getDisplayMedia.mockRejectedValueOnce(named("InvalidStateError"));
    await input.start({ kind: "tab" });
    input.stop();
    expect(input.state.status).toBe("stopped");
  });
});

describe("files", () => {
  it("plays a decoded file, leaves the caller's buffer alone and stops at the end", async () => {
    const file = new ArrayBuffer(64);
    const input = make();
    expect(await input.start({ kind: "file", file })).toMatchObject({ status: "running", permission: "not-needed", capturing: false });
    expect(file.byteLength).toBe(64);
    const [context] = FakeContext.all;
    expect(context.buffers[0].started).toBe(true);
    expect(context.buffers[0].outputs.has(context.destination)).toBe(true);
    context.buffers[0].onended!();
    expect(input.state).toMatchObject({ status: "stopped", stopReason: "source-ended" });
  });

  it("can analyse without playing aloud", async () => {
    await make().start({ kind: "file", file: new ArrayBuffer(64), monitor: false });
    const [context] = FakeContext.all;
    expect(context.buffers[0].outputs.has(context.destination)).toBe(false);
  });

  it("reports files that are too large or not audio", async () => {
    expect(await make({ maxFileBytes: 10 }).start({ kind: "file", file: new ArrayBuffer(11) })).toMatchObject({
      status: "error",
      error: { code: "file-too-large" },
    });
    expect(await make().start({ kind: "file", file: new ArrayBuffer(2) })).toMatchObject({ error: { code: "decode-failed" } });
  });
});

describe("elements", () => {
  const audio = (src = "") => {
    const element = document.createElement("audio");
    if (src) element.src = src;
    return element;
  };

  it("keeps the element audible after stop and can start on it again", async () => {
    const element = audio("/song.mp3");
    const input = make();
    expect((await input.start({ kind: "element", element })).status).toBe("running");
    input.stop();
    expect(FakeContext.all[0].state).toBe("running");
    expect((await make().start({ kind: "element", element })).status).toBe("running");
    expect(FakeContext.all).toHaveLength(1);
  });

  it("does not route, and so does not mute, an element before the context runs", async () => {
    FakeContext.gesture = false;
    const element = audio("/song.mp3");
    const input = make();
    expect((await input.start({ kind: "element", element })).status).toBe("needs-gesture");
    const route = vi.spyOn(FakeContext.all[0], "createMediaElementSource");
    await tick(30);
    expect(route).not.toHaveBeenCalled();
    FakeContext.gesture = true;
    await input.resume();
    await tick();
    expect(route).toHaveBeenCalledOnce();
    expect(input.state.status).toBe("running");
  });

  it("reports cross-origin audio that would read as silence", async () => {
    const element = audio("https://media.example.com/song.mp3");
    expect(await make().start({ kind: "element", element })).toMatchObject({ status: "cors-blocked" });
    element.crossOrigin = "anonymous";
    expect((await make().start({ kind: "element", element })).status).toBe("running");
  });

  it("explains an element another context already uses", async () => {
    const element = audio("/song.mp3");
    new FakeContext().createMediaElementSource(element);
    expect(await make().start({ kind: "element", element })).toMatchObject({ error: { code: "element-in-use" } });
  });
});

describe("streams", () => {
  const STREAM: AudioSource = { kind: "stream", url: "https://radio.example.com/live?token=secret" };
  let play: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("plays with anonymous cross-origin access and shows only the host", async () => {
    const input = make();
    expect(await input.start(STREAM)).toMatchObject({ status: "running", source: { label: "radio.example.com" } });
    expect(JSON.stringify(input.state)).not.toContain("secret");
    expect((play.mock.contexts[0] as HTMLAudioElement).crossOrigin).toBe("anonymous");
    input.stop();
    expect((play.mock.contexts[0] as HTMLAudioElement).hasAttribute("src")).toBe(false);
  });

  it("tells a refused cross-origin read from a dead server", async () => {
    play.mockRejectedValue(named("NotSupportedError"));
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.mode === "cors") throw new TypeError("Failed to fetch");
      return new Response(null);
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await make().start(STREAM)).status).toBe("cors-blocked");
    fetcher.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await make().start(STREAM)).toMatchObject({ status: "error", error: { code: "network" } });
  });

  it("waits for a tap when autoplay is refused", async () => {
    play.mockRejectedValueOnce(named("NotAllowedError"));
    const input = make();
    expect((await input.start(STREAM)).status).toBe("needs-gesture");
    expect((await input.resume()).status).toBe("running");
  });

  it("gives up on a stream that never starts, and can be stopped meanwhile", async () => {
    play.mockReturnValue(new Promise(() => {}));
    expect(await make({ streamTimeoutMs: 100 }).start(STREAM)).toMatchObject({ error: { code: "timeout" } });
    const input = make();
    void input.start(STREAM);
    await tick();
    input.stop();
    await tick();
    expect(input.state.status).toBe("stopped");
  });
});

describe("where analysis runs", () => {
  it.each([
    ["requested", { mode: "main-thread" as const }, () => {}],
    ["load-failed", {}, () => (FakeContext.addModule = () => Promise.reject(named("AbortError")))],
    ["not-supported", {}, () => vi.stubGlobal("AudioWorkletNode", undefined)],
  ])("falls back to the main thread: %s", async (reason, options, arrange) => {
    arrange();
    const input = make(options);
    expect(await input.start(MIC)).toMatchObject({ status: "running", mode: "main-thread", modeReason: reason });
    const [node] = FakeContext.all[0].scripts;
    const audio = sine(1000, 0.5);
    for (let i = 0; i + 1024 <= audio.length; i += 1024) node.play(audio.subarray(i, i + 1024));
    expect(input.read("spectrum.centroid")).toBeGreaterThan(980);
    expect(input.read("spectrum.centroid")).toBeLessThan(1020);
  });

  it("is unsupported when neither way exists", async () => {
    const stream = micStream();
    browser.getUserMedia.mockResolvedValue(stream);
    vi.stubGlobal("AudioWorkletNode", undefined);
    vi.stubGlobal(
      "AudioContext",
      class extends FakeContext {
        constructor() {
          super();
          this.createScriptProcessor = undefined as never;
        }
      },
    );
    expect((await make().start(MIC)).status).toBe("unsupported");
    expect(stream.tracks[0].readyState).toBe("ended");
  });

  it("never loads the worklet from a blob: or data: URL", () => {
    for (const url of ["blob:https://example.com/1", " data:text/javascript,1", ""]) {
      expect(() => make({ workletUrl: url })).toThrow(/workletUrl/);
    }
  });
});

describe("signals and events", () => {
  const running = async (options: AudioInputOptions = {}) => {
    const input = make({ mode: "main-thread", ...options });
    await input.start(MIC);
    const [node] = FakeContext.all[FakeContext.all.length - 1].scripts;
    const feed = (audio: Float32Array) => {
      for (let i = 0; i + 1024 <= audio.length; i += 1024) node.play(audio.subarray(i, i + 1024));
    };
    return { input, feed };
  };

  it("hands out one array for its whole life", async () => {
    const { input, feed } = await running();
    const { signals } = input;
    const { buffer } = signals;
    const seen = new Set<Float32Array>();
    input.on("frame", (s) => seen.add(s));
    feed(noise(1, 0.2));
    input.stop();
    await input.start(MIC);
    expect([...seen]).toEqual([signals]);
    expect(input.signals).toBe(signals);
    expect(signals.buffer).toBe(buffer);
  });

  it.each(["auto", "main-thread"] as const)("gives the band frequencies while a context is open, and null otherwise (%s)", async (mode) => {
    const input = make({ mode, analysis: { bands: 8 } });
    expect(input.bandFrequencies).toBeNull();
    await input.start(MIC);
    const known = input.bandFrequencies;
    expect(known).toEqual(new SignalAnalyser(48000, { bands: 8 }).bandFrequencies);
    // The same object until something changes, so it can be compared by identity.
    expect(input.bandFrequencies).toBe(known);
    input.stop();
    expect(input.bandFrequencies).toBeNull();

    // The next context may run at another rate.
    const slow = Object.assign(new FakeContext(), { sampleRate: 22050 });
    const other = make({ mode, analysis: { bands: 8 }, audioContext: slow as unknown as AudioContext });
    expect(other.bandFrequencies).toBeNull();
    await other.start(MIC);
    expect(other.bandFrequencies).toEqual(new SignalAnalyser(22050, { bands: 8 }).bandFrequencies);
    expect(other.bandFrequencies![7].upper).toBeCloseTo(11025, 6);
  });

  it("has no band frequencies after a failure", async () => {
    browser.getUserMedia.mockRejectedValue(named("NotAllowedError"));
    const input = make();
    await input.start(MIC);
    expect(input.bandFrequencies).toBeNull();
  });

  it("goes back to rest after stop: all 0, and silent", async () => {
    const { input, feed } = await running();
    feed(noise(1, 0.2));
    expect(input.read("level.rms")).toBeGreaterThan(0.1);
    input.stop();
    expect([...input.signals].map((v, i) => (i === SIGNAL.SILENCE ? 1 - v : v)).every((v) => v === 0)).toBe(true);
  });

  it("sends onset, beat and silence events", async () => {
    const { input, feed } = await running({ analysis: { silenceHoldMs: 200 } });
    const seen: Record<string, number> = {};
    for (const type of ["onset", "beat", "silence-start", "silence-end"] as const) {
      input.on(type, (event) => {
        expect(event.type).toBe(type);
        seen[type] = (seen[type] ?? 0) + 1;
      });
    }
    const audio = new Float32Array(48000 * 8);
    for (let t = 0; t < 7; t += 0.5) audio.set(sine(1500, 0.02, 0.8), t * 48000);
    feed(audio);
    expect(seen.beat).toBeGreaterThan(5);
    expect(seen.onset).toBeGreaterThan(12);
    expect(seen["silence-start"]).toBeGreaterThan(0);
    expect(seen["silence-end"]).toBeGreaterThan(0);
  });

  it("allows subscribing, unsubscribing and stopping during dispatch", async () => {
    const { input, feed } = await running();
    const calls: string[] = [];
    let offB = () => {};
    const offA = input.on("frame", () => {
      calls.push("a");
      offA();
      offB();
      input.on("frame", () => calls.push("late"));
    });
    offB = input.on("frame", () => calls.push("b"));
    input.on("frame", () => calls.push("c"));
    feed(noise(0.0214, 0.2)); // one callback, two frames
    expect(calls).toEqual(["a", "c", "c", "late"]);
    offA();

    const late = vi.fn();
    input.on("frame", () => input.stop());
    input.on("frame", late);
    feed(noise(0.1, 0.2));
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("keeps going when a listener throws, and reports the error", async () => {
    const { input, feed } = await running();
    const queue = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => {});
    const after = vi.fn();
    input.on("frame", () => {
      throw new Error("mine");
    });
    input.on("frame", after);
    feed(noise(0.0214, 0.2));
    expect(after).toHaveBeenCalledTimes(2);
    const report = queue.mock.calls[0][0];
    queue.mockRestore();
    expect(report).toThrow("mine");
  });
});

describe("input options", () => {
  it("refuses bad values and unknown names", () => {
    const bad: [string, unknown][] = [
      ["mode", "fast"],
      ["mainThreadBufferSize", 1000],
      ["mainThreadBufferSize", NaN],
      ["gestureTimeoutMs", -1],
      ["streamTimeoutMs", Infinity],
      ["maxFileBytes", 0],
      ["workletUrl", 5],
      ["latency", 1],
    ];
    for (const [name, value] of bad) {
      expect(() => new AudioInput({ [name]: value } as AudioInputOptions), `${name}=${String(value)}`).toThrow(name);
    }
    expect(() => new AudioInput({ analysis: { bands: 5 as never } })).toThrow("bands");
  });

  it("uses a given context and never closes it", async () => {
    const audioContext = new FakeContext();
    const input = make({ audioContext: audioContext as unknown as AudioContext });
    await input.start(MIC);
    expect(FakeContext.all).toHaveLength(1);
    input.stop();
    expect(audioContext.state).toBe("running");
    await input.start(MIC);
    await audioContext.close();
    expect(input.state).toMatchObject({ status: "stopped", stopReason: "context-closed" });
  });
});
