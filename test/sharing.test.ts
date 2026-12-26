import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioInput, type AudioSource } from "../src/index";
import { FakeContext, FakeWorkletNode, installBrowser, micStream, uninstallBrowser, type FakeStream } from "./support/fakes";
import { noise } from "./support/synth";

let stream: FakeStream;
beforeEach(() => {
  const browser = installBrowser();
  stream = micStream();
  browser.getUserMedia.mockImplementation(async () => (stream = micStream()));
});
afterEach(uninstallBrowser);

const MIC: AudioSource = { kind: "microphone" };
const make = () => new AudioInput({ gestureTimeoutMs: 20, mode: "main-thread" });
const file = (): AudioSource => ({ kind: "file", file: new ArrayBuffer(8) });

describe("sharing live values", () => {
  it.each([MIC, { kind: "tab" } as AudioSource])("is off for $kind until it is turned on", async (source) => {
    const input = make();
    const seen: string[] = [];
    input.on("state", (s) => seen.push(s.sharing));
    await input.start(source);
    expect(input.state.sharing).toBe("off");
    expect(new Set(seen)).toEqual(new Set(["off"]));
    expect(input.setLiveSharing(true)).toBe(true);
    expect(input.state).toMatchObject({ sharing: "on", status: "running" });
    expect(input.setLiveSharing(false)).toBe(false);
    expect(input.state.sharing).toBe("off");
  });

  it("does not apply to a file, a stream address or a plain element", async () => {
    const input = make();
    expect(input.state.sharing).toBe("not-live");
    expect(input.setLiveSharing(true)).toBe(false);
    const element = document.createElement("audio");
    element.src = "/song.mp3";
    for (const source of [file(), { kind: "element", element } as AudioSource]) {
      expect((await input.start(source)).status).toBe("running");
      expect(input.setLiveSharing(true)).toBe(false);
      expect(input.state.sharing).toBe("not-live");
    }
  });

  it("cannot be turned on before the capture is open, or after it ended", async () => {
    const input = make();
    const started = input.start(MIC);
    expect(input.setLiveSharing(true)).toBe(false);
    await started;
    input.stop();
    expect(input.setLiveSharing(true)).toBe(false);
    expect(input.state.sharing).toBe("off");
  });

  it("ends with stop, with the track, with a crash of the context, and with another source", async () => {
    const ways: [string, (input: AudioInput) => unknown][] = [
      ["stop", (input) => input.stop()],
      ["track", () => {
        stream.tracks[0].readyState = "ended";
        stream.tracks[0].dispatchEvent(new Event("ended"));
      }],
      ["context", () => FakeContext.all[FakeContext.all.length - 1].change("closed")],
      ["same source again", (input) => input.start(MIC)],
      ["file", (input) => input.start(file())],
    ];
    for (const [name, end] of ways) {
      const input = make();
      await input.start(MIC);
      expect(input.setLiveSharing(true), name).toBe(true);
      const seen: string[] = [];
      input.on("state", (s) => seen.push(s.sharing));
      await end(input);
      expect(input.state.sharing, name).not.toBe("on");
      expect(seen, name).not.toContain("on");
      expect(seen.length, name).toBeGreaterThan(0);
    }
  });

  it("ends when the analyser crashes", async () => {
    const input = new AudioInput({ gestureTimeoutMs: 20, workletUrl: "/worklet.js" });
    await input.start(MIC);
    expect(input.setLiveSharing(true)).toBe(true);
    FakeWorkletNode.last!.onprocessorerror!();
    expect(input.state).toMatchObject({ status: "error", sharing: "off" });
  });

  it("does not come back when the person listens again", async () => {
    const input = make();
    await input.start(MIC);
    input.setLiveSharing(true);
    input.stop();
    await input.start(MIC);
    expect(input.state.sharing).toBe("off");
  });

  it("treats an element that plays a live stream as live, also when it is swapped in later", async () => {
    const element = document.createElement("audio");
    const give = (value: unknown) => Object.defineProperty(element, "srcObject", { configurable: true, value });
    give(micStream());
    const input = make();
    await input.start({ kind: "element", element });
    expect(input.state.sharing).toBe("off");
    expect(input.setLiveSharing(true)).toBe(true);
    const atFrame: string[] = [];
    input.on("frame", () => atFrame.push(input.state.sharing));
    const play = () => FakeContext.all[FakeContext.all.length - 1].scripts[0].play(noise(0.0214, 0.2));
    play();
    give(micStream());
    play();
    give(null);
    play();
    expect(new Set(atFrame.slice(0, 2))).toEqual(new Set(["on"]));
    expect(atFrame[2]).toBe("off");
    expect(atFrame[atFrame.length - 1]).toBe("not-live");
  });

  it("is refused when the browser says there was no click", async () => {
    const input = make();
    await input.start(MIC);
    const activation = { isActive: false };
    vi.stubGlobal("navigator", Object.create(navigator, { userActivation: { value: activation } }));
    expect(input.setLiveSharing(true)).toBe(false);
    activation.isActive = true;
    expect(input.setLiveSharing(true)).toBe(true);
    // Turning it off never needs one.
    activation.isActive = false;
    expect(input.setLiveSharing(false)).toBe(false);
    expect(input.state.sharing).toBe("off");
    vi.unstubAllGlobals();
  });

  it("takes only true or false", () => {
    expect(() => make().setLiveSharing("yes" as unknown as boolean)).toThrow(TypeError);
  });
});
