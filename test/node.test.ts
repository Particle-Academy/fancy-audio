// @vitest-environment node
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

it("imports, constructs and renders in Node without any browser global", async () => {
  for (const name of ["window", "document", "AudioContext", "AudioWorkletNode"]) expect(name in globalThis).toBe(false);
  const { AudioInput } = await import("../src/index");
  const { CaptureIndicator, useAudioAnalyser } = await import("../src/react");
  const { analyseBuffer } = await import("../src/analysis");
  expect(new AudioInput().state.status).toBe("idle");
  expect(analyseBuffer({ channels: [new Float32Array(1024)], sampleRate: 48000 }).frameCount).toBe(2);
  const App = () => {
    const { state } = useAudioAnalyser({ source: { kind: "microphone" }, defaultActive: true });
    return createElement(CaptureIndicator, { state });
  };
  expect(renderToString(createElement(App))).toContain("Audio is off");
  // Asking to start where there is no browser is a state, not a crash.
  expect((await new AudioInput().start({ kind: "microphone" })).status).toBe("unsupported");
});
