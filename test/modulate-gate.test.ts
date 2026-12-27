// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SIGNAL_COUNT, SIGNALS } from "../src/analysis";
import { Modulator, parseGraph } from "../src/modulate";

const graph = (over: Record<string, unknown> = {}) => ({
  version: 1,
  nodes: [
    { id: "source", type: "signal", signal: "level.rms" },
    { id: "control", type: "signal", signal: "level.peak" },
    { id: "g", type: "gate", input: "source", control: "control", threshold: 0.5, ...over },
  ] as Record<string, unknown>[],
  outputs: [{ name: "out", from: "g", min: -10, max: 10, flashing: false }],
});
function frame(m: Modulator, control: number, time: number, input = 1): number {
  const signals = new Float64Array(SIGNAL_COUNT);
  signals[SIGNALS["level.rms"]] = input;
  signals[SIGNALS["level.peak"]] = control;
  return m.evaluate(signals, time)[0];
}
function paths(value: unknown): string[] {
  const result = parseGraph(value);
  return result.ok ? [] : result.errors.map((error) => error.path);
}

describe("gate evaluation", () => {
  it("starts closed below threshold, opens at equality and defaults to closing immediately", () => {
    const m = new Modulator(graph());
    expect(frame(m, 0.49, 0, 0.8)).toBe(0);
    expect(frame(m, 0.5, 0.1, 0.8)).toBe(0.8);
    expect(frame(m, 1, 100, -0.75)).toBe(-0.75);
    expect(frame(m, 0.49, 100.1, 0.8)).toBe(0);
    expect(m.graph.nodes[2]).toMatchObject({ hold: 0, release: 0 });
  });

  it("never holds or releases a gate that has not opened", () => {
    const m = new Modulator(graph({ hold: 1, release: 2 }));
    for (const time of [0, 0.5, 1, 2, 10]) expect(frame(m, 0, time)).toBe(0);
  });

  it("tracks the gate level independently of a zero or negative input", () => {
    const m = new Modulator(graph({ hold: 0.5, release: 1 }));
    expect(frame(m, 1, 0, 0)).toBe(0);
    expect(frame(m, 0, 0.25, 0.75)).toBe(0.75);
    expect(frame(m, 0, 0.75, 0.75)).toBe(0.75);
    expect(frame(m, 0, 1.25, -0.5)).toBeCloseTo(-0.25);
  });

  it("returns zero, not negative zero, when a negative input closes", () => {
    const m = new Modulator(graph({ release: 0.5 }));
    expect(frame(m, 1, 0, -1)).toBe(-1);
    expect(frame(m, 0, 0.25, -1)).toBe(-1);
    expect(frame(m, 0, 0.75, -1)).toBe(0);
  });

  it.each([30, 120])("holds fully, then releases linearly using frame time at %i fps", (fps) => {
    const m = new Modulator(graph({ hold: 0.5, release: 1 }));
    for (let i = 0; i <= 2 * fps; i++) {
      const time = i / fps;
      const level = time <= 1 ? 1 : Math.max(0, 2 - time);
      expect(frame(m, time < 0.5 ? 1 : 0, time, 0.8)).toBeCloseTo(0.8 * level, 10);
    }
    expect(frame(m, 0, 3)).toBe(0);
  });

  it("closes at the end of hold when release is zero", () => {
    const m = new Modulator(graph({ hold: 0.5 }));
    expect(frame(m, 1, 0)).toBe(1);
    expect(frame(m, 0, 0.25)).toBe(1);
    expect(frame(m, 0, 0.5)).toBe(1);
    expect(frame(m, 0, 0.75)).toBe(0);
  });

  it("release starts on the first observed below-threshold frame, without a hold", () => {
    const m = new Modulator(graph({ release: 1 }));
    frame(m, 1, 0);
    expect(frame(m, 0, 0.25)).toBe(1);
    expect(frame(m, 0, 0.75, 0.4)).toBeCloseTo(0.2);
    expect(frame(m, 0, 1.25)).toBe(0);
  });

  it("rising control during hold restarts hold, and during release reopens fully at once", () => {
    const m = new Modulator(graph({ hold: 0.5, release: 1 }));
    frame(m, 1, 0);
    frame(m, 0, 0.25);
    expect(frame(m, 1, 0.5)).toBe(1);
    expect(frame(m, 0, 0.75)).toBe(1);
    expect(frame(m, 0, 1.25)).toBe(1);
    expect(frame(m, 0, 1.75)).toBeCloseTo(0.5);
    expect(frame(m, 0.5, 1.875)).toBe(1);
    expect(frame(m, 0, 2)).toBe(1);
    expect(frame(m, 0, 2.5)).toBe(1);
    expect(frame(m, 0, 3)).toBeCloseTo(0.5);
  });

  it("uses no elapsed time on repeated or reversed frames and repeats deterministically", () => {
    const play = () => {
      const m = new Modulator(graph({ release: 1 }));
      return [[1, 10], [0, 10.25], [0, 10.5], [0, 10.5], [0, 10.375], [0, 10.625]]
        .map(([control, time]) => frame(m, control, time));
    };
    expect(play()).toEqual([1, 1, 0.75, 0.75, 0.75, 0.5]);
    expect(play()).toEqual(play());
  });

  it("orders a control-only dependency before the gate and accepts negative offset controls", () => {
    const g = graph({ threshold: -0.5 });
    g.nodes = [g.nodes[2],
      { id: "control", type: "amount", input: "phase", amount: 2, offset: -1 },
      { id: "source", type: "constant", value: 0.8 },
      { id: "phase", type: "signal", signal: "level.peak" },
    ];
    const m = new Modulator(g);
    expect(frame(m, 0.25, 0)).toBe(0.8); // control is -0.5, exactly the threshold.
    expect(frame(m, 0.2, 0.1)).toBe(0); // control is -0.6.
  });

  it("allows the same node as input and control without a false cycle", () => {
    const m = new Modulator(graph({ control: "source" }));
    expect(frame(m, 0, 0, 0.75)).toBe(0.75);
    expect(frame(m, 1, 0.1, 0.25)).toBe(0);
  });

  it("carries hold and release state through replacement by the same id/type, as smoothing does", () => {
    const m = new Modulator(graph({ hold: 0.5, release: 1 }));
    frame(m, 1, 0);
    frame(m, 0, 0.25);
    expect(m.replace(graph({ hold: 0.5, release: 1 })).ok).toBe(true);
    expect(frame(m, 0, 0.5)).toBe(1);
    expect(frame(m, 0, 1.25)).toBeCloseTo(0.5);
    const edited = graph({ hold: 0.5, release: 2 });
    edited.nodes.reverse();
    expect(m.replace(edited).ok).toBe(true);
    expect(frame(m, 0, 1.5)).toBeCloseTo(0.625);
    expect(m.replace(graph({ control: "missing" })).ok).toBe(false);
    expect(frame(m, 0, 1.75)).toBeCloseTo(0.5);
  });

  it("starts a new gate closed and reset clears gate state without changing the graph", () => {
    const m = new Modulator(graph({ hold: 1, release: 1 }));
    frame(m, 1, 0);
    frame(m, 0, 0.25);
    const renamed = graph({ id: "other", hold: 1, release: 1 });
    renamed.outputs[0].from = "other";
    expect(m.replace(renamed).ok).toBe(true);
    expect(frame(m, 0, 0.5)).toBe(0);
    frame(m, 1, 0.75);
    frame(m, 0, 1);
    const before = m.graph;
    m.reset();
    expect(m.graph).toEqual(before);
    expect(m.read("out")).toBe(0);
    expect(frame(m, 0, 1.25)).toBe(0);
  });

  it("does not resurrect gate state after its id changes type or is removed", () => {
    const m = new Modulator(graph({ hold: 1 }));
    frame(m, 1, 0);
    const replacement = graph();
    replacement.nodes[2] = { id: "g", type: "constant", value: 0.5 };
    expect(m.replace(replacement).ok).toBe(true);
    expect(frame(m, 0, 0.25)).toBe(0.5);
    expect(m.replace(graph({ hold: 1 })).ok).toBe(true);
    expect(frame(m, 0, 0.5)).toBe(0);
    frame(m, 1, 0.75);
    expect(m.replace({ version: 1, nodes: [], outputs: [] }).ok).toBe(true);
    expect(m.replace(graph({ hold: 1 })).ok).toBe(true);
    expect(frame(m, 0, 1)).toBe(0);
  });
});

describe("gate validation", () => {
  for (const field of ["threshold", "hold", "release"]) {
    it.each([NaN, Infinity, -Infinity, "1", null])(`refuses non-finite or non-numeric ${field} (%s)`, (value) => {
      expect(paths(graph({ [field]: value }))).toContain(`nodes[2].${field}`);
    });
  }
  it.each(["hold", "release"])("refuses negative %s", (field) => {
    expect(paths(graph({ [field]: -0.001 }))).toContain(`nodes[2].${field}`);
  });
  it.each(["input", "control", "threshold"])("requires %s", (field) => {
    expect(paths(graph({ [field]: undefined }))).toContain(`nodes[2].${field}`);
  });
  it.each(["input", "control"])("checks an unknown id through %s", (field) => {
    expect(paths(graph({ [field]: "missing" }))).toEqual([`nodes[2].${field}`]);
  });
  it.each(["input", "control"])("checks a self cycle through %s", (field) => {
    const result = parseGraph(graph({ [field]: "g" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((error) => /cycle/.test(error.message))).toBe(true);
  });
  it("checks a multi-node cycle reached only through control", () => {
    const g = graph();
    g.nodes[1] = { id: "control", type: "amount", input: "g", amount: 1 };
    const result = parseGraph(g);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((error) => /cycle/.test(error.message))).toBe(true);
  });
  it("bounds thresholds like every graph value, allowing either sign", () => {
    for (const threshold of [-1e6, -1, 0, 1e6]) expect(parseGraph(graph({ threshold })).ok).toBe(true);
    for (const threshold of [-1e6 - 1, 1e6 + 1]) expect(paths(graph({ threshold }))).toContain("nodes[2].threshold");
  });
  it("limits both times, permits zero, and exposes the configured bound in JSON Schema", () => {
    for (const field of ["hold", "release"]) {
      expect(paths(graph({ [field]: 60.001 }))).toContain(`nodes[2].${field}`);
      expect(parseGraph(graph({ [field]: 0 })).ok).toBe(true);
      expect(parseGraph(graph({ [field]: 90 }), { maxGateSeconds: 120 }).ok).toBe(true);
      expect(parseGraph(graph({ [field]: 0.3 }), { maxGateSeconds: 0.25 }).ok).toBe(false);
    }
    const schema = JSON.parse(JSON.stringify(new Modulator(undefined, { maxGateSeconds: 0.25 }).schema));
    const node = schema.properties.nodes.items.oneOf.find((item: { properties: { type: { const: string } } }) => item.properties.type.const === "gate");
    expect(node.required).toEqual(["id", "type", "input", "control", "threshold"]);
    expect(node.properties.hold).toEqual({ type: "number", minimum: 0, maximum: 0.25, default: 0 });
    expect(node.properties.release).toEqual(node.properties.hold);
    expect(node.properties.threshold).toEqual({ type: "number", minimum: -1e6, maximum: 1e6 });
    expect(node.additionalProperties).toBe(false);
  });
  it("copies new fields once and refuses unknown gate fields", () => {
    const g = graph();
    let reads = 0;
    Object.defineProperty(g.nodes[2], "threshold", { enumerable: true, get: () => (++reads === 1 ? 0.5 : NaN) });
    const m = new Modulator(g);
    expect(reads).toBe(1);
    g.nodes[2].control = "missing";
    expect(frame(m, 1, 0)).toBe(1);
    expect(paths(graph({ code: "unexpected" }))).toContain("nodes[2]");
  });
});

describe("gate flash protection", () => {
  const pulsing = () => ({
    version: 1,
    nodes: [{ id: "source", type: "constant", value: 1 },
      { id: "control", type: "lfo", shape: "square", hz: 10 },
      { id: "g", type: "gate", input: "source", control: "control", threshold: 0.5 }],
    outputs: [{ name: "out", from: "g", min: 0, max: 1 }],
  });
  it("requires flashing disclosure when pulses reach only control", () => {
    expect(paths(pulsing())).toEqual(["outputs[0].flashing"]);
  });
  it.each([false, true])("still limits the output after the gate (graph flashing=%s)", (flashing) => {
    const g = pulsing();
    const m = new Modulator({ ...g, outputs: [{ ...g.outputs[0], flashing }] }, { flashingOutputs: ["out"] });
    const times: number[] = [];
    let previous = 0;
    for (let i = 0; i < 600; i++) {
      const value = frame(m, 0, i / 60);
      if (i > 0 && value !== previous) times.push(i / 60);
      previous = value;
    }
    expect(times.length).toBeGreaterThan(5);
    expect(Math.max(...times.map((t) => times.filter((u) => u >= t && u < t + 1).length))).toBeLessThanOrEqual(3);
  });
});
