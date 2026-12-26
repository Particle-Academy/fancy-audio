import { act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureIndicator, useAudioAnalyser, type AudioAnalyser, type UseAudioAnalyserOptions } from "../src/react";
import { IDLE_STATE, type AudioInputState } from "../src/index";
import { deferred, FakeContext, installBrowser, micStream, tick, uninstallBrowser, type FakeStream } from "./support/fakes";
import { noise } from "./support/synth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let browser: ReturnType<typeof installBrowser>;
let container: HTMLElement;
let root: Root;
let streams: FakeStream[];

beforeEach(() => {
  browser = installBrowser();
  streams = [];
  browser.getUserMedia.mockImplementation(async () => {
    const stream = micStream();
    streams.push(stream);
    return stream;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  uninstallBrowser();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const settle = () => act(async () => void (await tick(5)));
const live = () => streams.filter((s) => s.tracks.some((t) => t.readyState === "live")).length;

let api: AudioAnalyser;
let renders = 0;
function Probe(props: Partial<UseAudioAnalyserOptions>) {
  renders++;
  api = useAudioAnalyser({
    source: { kind: "microphone" },
    options: { mode: "main-thread", analysis: { bands: 8 } },
    ...props,
  });
  return <CaptureIndicator state={api.state} onStop={api.stop} onResume={api.resume} onSharingChange={api.setLiveSharing} offerSharing />;
}

const find = (name: string) => container.querySelector<HTMLElement>(`[data-fancy-audio="${name}"]`);

describe("useAudioAnalyser", () => {
  it("starts and stops on its own state", async () => {
    await render(<Probe />);
    expect(browser.getUserMedia).not.toHaveBeenCalled();
    await act(async () => api.start());
    await settle();
    expect(api.state.status).toBe("running");
    expect(api.active).toBe(true);
    await act(async () => find("capture-stop")!.click());
    expect(api.state.status).toBe("stopped");
    expect(api.active).toBe(false);
    expect(live()).toBe(0);
  });

  it("gives the band frequencies through its input, and new ones for new options", async () => {
    const options = (bands: 3 | 8) => ({ mode: "main-thread" as const, analysis: { bands } });
    await render(<Probe active options={options(8)} />);
    await settle();
    expect(api.input.bandFrequencies).toHaveLength(8);
    await render(<Probe active options={options(3)} />);
    await settle();
    expect(api.input.bandFrequencies!.map((f) => f.lower)).toEqual([40, 250, 4000]);
    await render(<Probe active={false} options={options(3)} />);
    await settle();
    expect(api.input.bandFrequencies).toBeNull();
  });

  it("follows a controlled `active`, and only asks to change it", async () => {
    const onActiveChange = vi.fn();
    await render(<Probe active={false} onActiveChange={onActiveChange} />);
    await act(async () => api.start());
    await settle();
    expect(onActiveChange).toHaveBeenLastCalledWith(true, expect.anything());
    expect(api.state.status).toBe("idle");
    await render(<Probe active onActiveChange={onActiveChange} />);
    await settle();
    expect(api.state.status).toBe("running");
    onActiveChange.mockClear();
    await render(<Probe active={false} onActiveChange={onActiveChange} />);
    expect(api.state.status).toBe("stopped");
    // The app asked for this one, so it is not told again.
    expect(onActiveChange).not.toHaveBeenCalled();
  });

  it("asks once and holds one stream under StrictMode, and none after unmount", async () => {
    await render(
      <StrictMode>
        <Probe defaultActive />
      </StrictMode>,
    );
    await settle();
    expect(browser.getUserMedia).toHaveBeenCalledTimes(1);
    expect(live()).toBe(1);
    await render(null);
    expect(live()).toBe(0);
    expect(FakeContext.all.every((c) => c.state === "closed")).toBe(true);
  });

  it("releases a stream that arrives after unmount", async () => {
    const prompt = deferred<unknown>();
    browser.getUserMedia.mockReturnValue(prompt.promise);
    await render(<Probe defaultActive />);
    await settle();
    await render(null);
    const stream = micStream();
    prompt.resolve(stream);
    await settle();
    expect(stream.tracks[0].readyState).toBe("ended");
  });

  it("turns itself off and keeps the reason when capture fails", async () => {
    browser.getUserMedia.mockRejectedValue(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    const onActiveChange = vi.fn();
    await render(<Probe defaultActive onActiveChange={onActiveChange} />);
    await settle();
    expect(onActiveChange).toHaveBeenCalledWith(false, expect.objectContaining({ status: "denied" }));
    expect(api.active).toBe(false);
    expect(api.state.status).toBe("denied");
  });

  it("shares only after the person's click, shows it, and stops from its own button", async () => {
    await render(<Probe defaultActive />);
    await settle();
    expect(api.state.sharing).toBe("off");
    expect(find("sharing-status")!.textContent).toBe("");
    expect(find("sharing-stop")).toBeNull();
    await act(async () => find("sharing-start")!.click());
    expect(api.state.sharing).toBe("on");
    expect(find("capture-indicator")!.dataset.sharing).toBe("on");
    expect(find("sharing-status")!.textContent).toBe("Sharing measured values");
    expect(find("sharing-start")).toBeNull();
    await act(async () => find("sharing-stop")!.click());
    expect(api.state).toMatchObject({ sharing: "off", status: "running" });
    // Restarting the capture is a new capture.
    await act(async () => find("sharing-start")!.click());
    await render(<Probe defaultActive source={{ kind: "microphone", deviceId: "b" }} />);
    await settle();
    expect(api.state).toMatchObject({ sharing: "off", status: "running" });
  });

  it("does not restart for an equal inline source, and does for a different one", async () => {
    await render(<Probe defaultActive source={{ kind: "microphone", deviceId: "a", constraints: { channelCount: 2 } }} />);
    await settle();
    await render(<Probe defaultActive source={{ kind: "microphone", deviceId: "a", constraints: { channelCount: 2 } }} />);
    await settle();
    expect(browser.getUserMedia).toHaveBeenCalledTimes(1);
    await render(<Probe defaultActive source={{ kind: "microphone", deviceId: "b" }} />);
    await settle();
    expect(browser.getUserMedia).toHaveBeenCalledTimes(2);
    expect(live()).toBe(1);
  });

  it("delivers frames without rendering, to the newest callback", async () => {
    const first = vi.fn();
    const second = vi.fn();
    await render(<Probe defaultActive onFrame={first} />);
    await settle();
    await render(<Probe defaultActive onFrame={second} />);
    const before = renders;
    const [node] = FakeContext.all[FakeContext.all.length - 1].scripts;
    node.play(noise(0.0214, 0.2));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledWith(api.signals);
    expect(api.read("level.rms")).toBeGreaterThan(0);
    expect(renders).toBe(before);
  });
});

describe("CaptureIndicator", () => {
  const state = (over: Partial<AudioInputState>): AudioInputState => ({ ...IDLE_STATE, ...over });

  it("says every status in words, in a status region", async () => {
    const all = ["idle", "needs-gesture", "requesting", "running", "denied", "blocked-by-policy", "unsupported", "no-device", "cors-blocked", "error", "stopped"] as const;
    for (const status of all) {
      await render(<CaptureIndicator state={state({ status })} onStop={() => {}} />);
      expect(find("capture-indicator")!.dataset.status).toBe(status);
      expect(find("capture-status")!.getAttribute("role")).toBe("status");
      expect(find("capture-status")!.textContent!.length).toBeGreaterThan(5);
      expect(Boolean(find("capture-stop"))).toBe(["needs-gesture", "requesting", "running"].includes(status));
    }
  });

  it("offers sharing only when told to, and takes its labels", async () => {
    const onSharingChange = vi.fn();
    const labels = { sharing: "Werte geteilt", stopSharing: "Nicht mehr teilen", share: "Teilen" };
    await render(<CaptureIndicator state={state({ status: "running", sharing: "off" })} onSharingChange={onSharingChange} labels={labels} />);
    expect(find("sharing-start")).toBeNull();
    await render(<CaptureIndicator state={state({ status: "running", sharing: "not-live" })} onSharingChange={onSharingChange} offerSharing />);
    expect(find("sharing-start")).toBeNull();
    await render(<CaptureIndicator state={state({ status: "running", sharing: "on" })} onSharingChange={onSharingChange} labels={labels} />);
    expect(find("sharing-status")!.textContent).toBe("Werte geteilt");
    expect(find("sharing-stop")!.textContent).toBe("Nicht mehr teilen");
    find("sharing-stop")!.click();
    expect(onSharingChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("takes labels as props and offers to resume", async () => {
    const onResume = vi.fn();
    await render(
      <CaptureIndicator
        state={state({ status: "needs-gesture" })}
        onResume={onResume}
        onStop={() => {}}
        labels={{ group: "Ton", stop: "Stopp", resume: "Weiter", status: { "needs-gesture": "Bitte tippen" } }}
      />,
    );
    expect(find("capture-indicator")!.getAttribute("aria-label")).toBe("Ton");
    expect(find("capture-status")!.textContent).toBe("Bitte tippen");
    expect(find("capture-stop")!.textContent).toBe("Stopp");
    expect(find("capture-stop")!.getAttribute("type")).toBe("button");
    find("capture-resume")!.click();
    expect(onResume).toHaveBeenCalledWith();
  });
});
