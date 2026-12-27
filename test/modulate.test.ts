// @vitest-environment node
import { describe, expect, it } from "vitest";
import { analyseBuffer, SIGNAL, SIGNAL_COUNT, SIGNALS } from "../src/analysis";
import {
  GraphInvalidError,
  Modulator,
  MODULATOR_OPTION_RULES,
  parseGraph,
  type GraphNode,
  type GraphOutput,
  type ModulationGraph,
  type ModulatorOptions,
} from "../src/modulate";
import { beatTimes, clicks, RATE } from "./support/synth";

const graph = (nodes: GraphNode[], outputs: Partial<GraphOutput>[] = [{}]): ModulationGraph => ({
  version: 1,
  nodes,
  outputs: outputs.map((o) => ({ name: "out", from: nodes[nodes.length - 1].id, min: -1000, max: 1000, flashing: false, ...o })),
});
const level: GraphNode = { id: "in", type: "signal", signal: "level.rms" };
const signals = (values: Record<string, number> = {}) => {
  const s = new Float32Array(SIGNAL_COUNT);
  for (const [name, v] of Object.entries(values)) s[SIGNALS[name]] = v;
  return s;
};
/** The output for one input value, or over time. */
const once = (nodes: GraphNode[], x = 0.5, time = 0) => new Modulator(graph(nodes)).evaluate(signals({ "level.rms": x }), time)[0];
const errors = (value: unknown, options?: ModulatorOptions) => {
  const result = new Modulator(undefined, options).validate(value);
  return result.ok ? [] : result.errors.map((e) => e.path);
};

describe("nodes", () => {
  it("takes the grouped onsets as triggers, and counts them as pulsing", () => {
    for (const signal of ["onset.low", "onset.mid", "onset.high"]) {
      const m = new Modulator(graph([{ id: "e", type: "envelope", trigger: signal, decay: 0.2 }]));
      m.evaluate(signals(), 0);
      expect(m.evaluate(signals({ [signal]: 1 }), 0.02)[0]).toBeGreaterThan(0.9);
      expect(errors(graph([{ id: "s", type: "signal", signal }], [{ flashing: undefined }]))).toEqual(["outputs[0].flashing"]);
    }
    expect(errors(graph([{ id: "s", type: "signal", signal: "band.low" }], [{ flashing: undefined }]))).toEqual([]);
  });

  it("signal, constant, amount, curve, range", () => {
    expect(once([level], 0.25)).toBe(0.25);
    expect(once([{ id: "c", type: "constant", value: 7 }])).toBe(7);
    expect(once([level, { id: "a", type: "amount", input: "in", amount: 4, offset: -1 }])).toBe(1);
    expect(once([level, { id: "a", type: "curve", input: "in", shape: "power", exponent: 3 }])).toBe(0.125);
    expect(once([level, { id: "a", type: "curve", input: "in", shape: "smooth" }], 0.25)).toBeCloseTo(0.15625);
    expect(once([level, { id: "a", type: "curve", input: "in", shape: "invert" }], 0.25)).toBe(0.75);
    const range: GraphNode = { id: "r", type: "range", input: "in", inMin: 0.2, inMax: 0.6, outMin: 100, outMax: 0 };
    expect(once([level, range], 0.3)).toBeCloseTo(75);
    expect(once([level, range], 0.9)).toBe(0);
  });

  it("combine", () => {
    const parts: GraphNode[] = [2, 3, 5].map((value, i) => ({ id: `c${i}`, type: "constant", value }));
        const of = (op: "add" | "multiply" | "min" | "max") => once([...parts, { id: "x", type: "combine", op, inputs: ["c0", "c1", "c2"] }]);
    expect([of("add"), of("multiply"), of("min"), of("max")]).toEqual([10, 30, 2, 5]);
    expect(once([...parts, { id: "x", type: "combine", op: "mix", inputs: ["c0", "c2"], mix: 0.25 }])).toBe(2.75);
  });

  it("lfo depends on the time only", () => {
    const at = (shape: "sine" | "triangle" | "square" | "saw", time: number) => once([{ id: "l", type: "lfo", shape, hz: 2 }], 0, time);
    expect([0, 0.125, 0.25].map((t) => at("sine", t))).toEqual([0, 0.5, 1].map((v) => expect.closeTo(v)));
    expect([0, 0.125, 0.25, 0.375].map((t) => at("triangle", t))).toEqual([0, 0.5, 1, 0.5]);
    expect([0.1, 0.3].map((t) => at("square", t))).toEqual([1, 0]);
    expect(at("saw", 0.375)).toBe(0.75);
  });

  it("envelope starts on a hit, rises, falls, and can start again while a hit fades", () => {
    const m = new Modulator(graph([{ id: "e", type: "envelope", trigger: "tempo.beat", attack: 0.1, decay: 0.5 }]));
    const beat = (v: number, t: number) => m.evaluate(signals({ "tempo.beat": v }), t)[0];
    expect(beat(0, 0)).toBe(0);
    beat(1, 0.05);
    expect(beat(0.9, 0.1)).toBeCloseTo(1);
    const falling = beat(0.5, 0.6);
    expect(falling).toBeCloseTo(Math.exp(-1));
    beat(1, 0.7);
    expect(beat(0.9, 0.8)).toBeGreaterThan(falling);
  });

  it("smoothing takes the time it is given, whatever the frame rate", () => {
    const run = (fps: number) => {
      const m = new Modulator(graph([level, { id: "s", type: "smoothing", input: "in", rise: 0.2, fall: 1 }]));
      m.evaluate(signals(), 0);
      for (let i = 1; i <= fps; i++) m.evaluate(signals({ "level.rms": 1 }), i / fps);
      return m.read("out");
    };
    expect(run(60)).toBeCloseTo(1 - Math.exp(-5), 6);
    expect(run(20)).toBeCloseTo(run(60), 6);
  });

  it("does not care in which order the nodes are written, and clamps outputs", () => {
    const nodes: GraphNode[] = [{ id: "a", type: "amount", input: "b", amount: 10 }, { id: "b", type: "amount", input: "in", amount: 10 }, level];
    const m = new Modulator(graph(nodes, [{ name: "raw", from: "a" }, { name: "cut", from: "a", min: 0, max: 1 }]));
    m.evaluate(signals({ "level.rms": 0.5 }), 0);
    expect(m.snapshot()).toEqual({ raw: 50, cut: 1 });
  });

  it("never gives NaN or infinity, whatever comes in", () => {
    const nodes: GraphNode[] = [level];
    for (let i = 0; i < 20; i++) nodes.push({ id: `n${i}`, type: "combine", op: "multiply", inputs: Array(8).fill(i ? `n${i - 1}` : "big") });
    nodes.unshift({ id: "big", type: "amount", input: "in", amount: 1e6 });
    const m = new Modulator(graph(nodes));
    for (const v of [1, -1, NaN, Infinity, -Infinity]) expect(Math.abs(m.evaluate(signals({ "level.rms": v }), 0)[0])).toBeLessThanOrEqual(1000);
  });
});

describe("evaluating", () => {
  it("gives the same outputs for the same signals and times", () => {
    const a = analyseBuffer({ channels: [clicks(beatTimes(120, 6), 6)], sampleRate: RATE });
    const g = graph(
      [
        { id: "beat", type: "envelope", trigger: "onset", decay: 0.2 },
        { id: "slow", type: "lfo", shape: "sine", hz: 0.3 },
        { id: "sum", type: "combine", op: "add", inputs: ["beat", "slow"] },
        { id: "soft", type: "smoothing", input: "sum", rise: 0.01, fall: 0.3 },
      ],
      [{ flashing: true, max: 2 }],
    );
    const play = () => {
      const m = new Modulator(g);
      return Array.from({ length: a.frameCount }, (_, f) => {
        const frame = a.frames.subarray(f * SIGNAL_COUNT, (f + 1) * SIGNAL_COUNT);
        return m.evaluate(frame, frame[SIGNAL.TIME])[0];
      });
    };
    const first = play();
    expect(play()).toEqual(first);
    expect(Math.max(...first)).toBeGreaterThan(0.9);
  });

  it.each([false, true])("allocates nothing per frame (gate=%s)", (withGate) => {
    const nodes: GraphNode[] = [
      level,
      { id: "l", type: "lfo", shape: "sine", hz: 1 },
      { id: "e", type: "envelope", trigger: "onset", decay: 0.2 },
      { id: "c", type: "combine", op: "max", inputs: ["in", "l", "e"] },
      ...(withGate ? [{ id: "g", type: "gate", input: "c", control: "l", threshold: 0.5, hold: 0.01, release: 0.05 } as GraphNode] : []),
      { id: "s", type: "smoothing", input: withGate ? "g" : "c", rise: 0.1, fall: 0.1 },
    ];
    const m = new Modulator(graph(nodes, [{ flashing: true }]), { flashingOutputs: ["elsewhere"] });
    const s = signals({ "level.rms": 0.3 });
    let t = 0;
    const frames = (n: number) => {
      for (let i = 0; i < n; i++) m.evaluate(s, (t += 0.01));
    };
    frames(50_000);
    // A garbage collection in between would hide growth, so take the largest of several short stretches.
    const growth = Array.from({ length: 5 }, () => {
      const before = process.memoryUsage().heapUsed;
      frames(50_000);
      return process.memoryUsage().heapUsed - before;
    }).sort((a, b) => a - b)[2];
    // One small object a frame would be more than 800 kB.
    expect(growth).toBeLessThan(200_000);
    expect(m.evaluate(s, t)).toBe(m.evaluate(s, t));
  });

  it("refuses a time that is not a number and a signal array that is too short", () => {
    const m = new Modulator();
    expect(() => m.evaluate(signals(), NaN)).toThrow(/time/);
    expect(() => m.evaluate(new Float32Array(3), 0)).toThrow(/102/);
  });
});

describe("graphs from anywhere", () => {
  const ok = graph([level]);
  const node = (over: object) => ({ ...ok, nodes: [{ ...level, ...over }] });

  it.each<[string, unknown, string]>([
    ["nothing", null, "graph"],
    ["a list", [], "graph"],
    ["a class instance", new (class { version = 1; nodes = []; outputs = []; })(), "graph"],
    ["an unknown version", { ...ok, version: 2 }, "version"],
    ["an unknown field at the top", { ...ok, script: "x" }, "graph"],
    ["an unknown node type", node({ type: "expression" }), "nodes[0].type"],
    ["a type from the prototype", node({ type: "constructor" }), "nodes[0].type"],
    ["an unknown field in a node", node({ code: "alert(1)" }), "nodes[0]"],
    ["an unknown signal", node({ signal: "level.secret" }), "nodes[0].signal"],
    ["a signal from the prototype", node({ signal: "toString" }), "nodes[0].signal"],
    ["a trigger that never jumps", { ...ok, nodes: [{ id: "in", type: "envelope", trigger: "level.rms", decay: 1 }] }, "nodes[0].trigger"],
    ["NaN", { ...ok, nodes: [{ id: "in", type: "constant", value: NaN }] }, "nodes[0].value"],
    ["a number as text", { ...ok, nodes: [{ id: "in", type: "constant", value: "1" }] }, "nodes[0].value"],
    ["a number too large", { ...ok, nodes: [{ id: "in", type: "constant", value: 1e9 }] }, "nodes[0].value"],
    ["a missing number", { ...ok, nodes: [{ id: "in", type: "constant" }] }, "nodes[0].value"],
    ["a fast LFO", { ...ok, nodes: [{ id: "in", type: "lfo", shape: "sine", hz: 21 }] }, "nodes[0].hz"],
    ["an input that does not exist", { ...ok, nodes: [level, { id: "a", type: "amount", input: "nope", amount: 1 }] }, "nodes[1].input"],
    ["an id used twice", { ...ok, nodes: [level, level] }, "nodes[1].id"],
    ["a node that is not an object", { ...ok, nodes: [level, 5] }, "nodes[1].type"],
    ["an output from nowhere", { ...ok, outputs: [{ name: "x", from: "nope" }] }, "outputs[0].from"],
    ["an output name used twice", { ...ok, outputs: [ok.outputs[0], ok.outputs[0]] }, "outputs[1].name"],
    ["an output beyond the largest value", { ...ok, outputs: [{ name: "x", from: "in", max: 1001 }] }, "outputs[0].max"],
    ["an empty output range", { ...ok, outputs: [{ name: "x", from: "in", min: 1, max: 1 }] }, "outputs[0].max"],
    ["mix of three", { ...ok, nodes: [level, { id: "a", type: "combine", op: "mix", inputs: ["in", "in", "in"] }] }, "nodes[1].inputs"],
    ["a field for another shape", { ...ok, nodes: [level, { id: "a", type: "curve", input: "in", shape: "smooth", exponent: 2 }] }, "nodes[1].exponent"],
  ])("refuses %s, and says where", (_, value, path) => {
    expect(errors(value)).toContain(path);
  });

  it.each(["__proto__", "constructor", "prototype", "toString", "hasOwnProperty", "", "a b", "1a", "a".repeat(65), 5, null])(
    "refuses %s as an id, a name and a reference",
    (name) => {
      const text = (part: object) => JSON.parse(JSON.stringify({ ...ok, ...part }));
      expect(errors(text({ nodes: [{ ...level, id: name }] }))).toContain("nodes[0].id");
      expect(errors(text({ outputs: [{ name, from: "in" }] }))).toContain("outputs[0].name");
      expect(errors(text({ outputs: [{ name: "x", from: name }] }))).toContain("outputs[0].from");
      expect(errors(text({ nodes: [level, { id: "a", type: "amount", input: name, amount: 1 }] }))).toContain("nodes[1].input");
      expect(() => new Modulator(ok, { flashingOutputs: [name as string] })).toThrow(/flashingOutputs/);
    },
  );

  it("refuses __proto__ as a key at every level, and leaves Object.prototype alone", () => {
    const bad = '{"version":1,"nodes":[{"id":"in","type":"constant","value":1,"__proto__":{"polluted":1}}],"outputs":[{"name":"x","from":"in","__proto__":{"polluted":1}}],"__proto__":{"polluted":1}}';
    expect(errors(JSON.parse(bad))).toEqual(["graph", "nodes[0]", "outputs[0]"]);
    // Written in code instead of JSON it changes the prototype, and hides fields there.
    expect(errors({ __proto__: ok })).toEqual(["graph"]);
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
  });

  it("refuses cycles and names one, also behind a long chain", () => {
    const amount = (id: string, input: string): GraphNode => ({ id, type: "amount", input, amount: 1 });
    expect(errors({ ...ok, nodes: [amount("in", "in")] })).toEqual(["nodes[0]"]);
    const result = parseGraph({ ...ok, nodes: [amount("in", "a"), amount("a", "b"), amount("b", "c"), amount("c", "a")] });
    expect(result).toMatchObject({ ok: false, errors: [{ path: "nodes[1]", message: "is part of a cycle: a < b < c < a." }] });
  });

  it("limits nodes, outputs and inputs, and the app can move the limits", () => {
    const many = (n: number) => graph(Array.from({ length: n }, (_, i): GraphNode => ({ id: `n${i}`, type: "constant", value: 1 })));
    expect(errors(many(64))).toEqual([]);
    expect(errors(many(65))).toEqual(["nodes"]);
    expect(errors(many(3), { maxNodes: 2 })).toEqual(["nodes"]);
    const outputs = (n: number) => ({ ...ok, outputs: Array.from({ length: n }, (_, i) => ({ name: `o${i}`, from: "in" })) });
    expect(errors(outputs(16))).toEqual([]);
    expect(errors(outputs(17))).toEqual(["outputs"]);
    expect(errors(outputs(17), { maxOutputs: 17 })).toEqual([]);
    const inputs = (n: number) => ({ ...ok, nodes: [level, { id: "a", type: "combine", op: "add", inputs: Array(n).fill("in") }] });
    expect(errors(inputs(9))).toEqual(["nodes[1].inputs"]);
    expect(errors(inputs(0))).toEqual(["nodes[1].inputs"]);
    expect(errors({ ...ok, outputs: [{ name: "x", from: "in", max: 3000 }] }, { maxOutputValue: 5000 })).toEqual([]);
    expect(errors({ ...ok, nodes: [{ id: "in", type: "lfo", shape: "sine", hz: 30 }] }, { maxLfoHz: 40 })).toEqual([]);
    // A huge list costs nothing, and the list of errors is short.
    expect(errors({ ...ok, nodes: new Array(4e9) })).toEqual(["nodes"]);
    expect(errors({ ...ok, nodes: Array(64).fill({}) }).length).toBeLessThanOrEqual(20);
  });

  it("validates its own options", () => {
    for (const [name, rule] of Object.entries(MODULATOR_OPTION_RULES)) {
      const { min, max } = rule as { min: number; max: number };
      for (const value of [NaN, Infinity, min / 2 - 1, max * 2, "3"]) {
        expect(() => new Modulator(ok, { [name]: value } as ModulatorOptions), `${name} ${value}`).toThrow(name);
      }
    }
    expect(() => new Modulator(ok, { maxNode: 3 } as ModulatorOptions)).toThrow(/maxNode/);
  });

  it("keeps the running graph when a replacement is invalid", () => {
    const m = new Modulator(graph([level]));
    const before = m.graph;
    const result = m.replace(node({ type: "expression" }));
    expect(result.ok).toBe(false);
    expect(m.graph).toEqual(before);
    expect(m.evaluate(signals({ "level.rms": 0.4 }), 0)[0]).toBeCloseTo(0.4);
    expect(() => new Modulator(node({ type: "expression" }))).toThrow(GraphInvalidError);
  });

  it("cannot be changed from outside after the check", () => {
    const mine = graph([{ id: "c", type: "constant", value: 1 }]);
    const m = new Modulator(mine);
    (mine.nodes[0] as { value: number }).value = 1e9;
    (m.graph.nodes[0] as { value: number }).value = 1e9;
    expect(m.evaluate(signals(), 0)[0]).toBe(1);
  });

  it("goes on without a jump when a replacement keeps a node", () => {
    const smooth = (fall: number) => graph([level, { id: "s", type: "smoothing", input: "in", rise: 0, fall }]);
    const m = new Modulator(smooth(10));
    m.evaluate(signals({ "level.rms": 1 }), 0);
    expect(m.replace(smooth(5)).ok).toBe(true);
    expect(m.read("out")).toBe(1);
    expect(m.evaluate(signals(), 0.1)[0]).toBeGreaterThan(0.9);
    m.reset();
    expect(m.read("out")).toBe(0);
    expect(m.evaluate(signals(), 0.2)[0]).toBe(0);
  });

  it("offers a JSON Schema with the same types and limits", () => {
    const schema = JSON.parse(JSON.stringify(new Modulator(undefined, { maxNodes: 5 }).schema));
    expect(schema.properties.nodes.maxItems).toBe(5);
    const types = schema.properties.nodes.items.oneOf.map((o: { properties: { type: { const: string } } }) => o.properties.type.const);
    expect(types).toEqual(["signal", "constant", "lfo", "envelope", "amount", "curve", "range", "smoothing", "combine", "gate"]);
  });
});

describe("flashing", () => {
  const square = (hz: number, output: Partial<GraphOutput> = {}) =>
    graph([{ id: "l", type: "lfo", shape: "square", hz }], [{ flashing: true, min: 0, max: 1, ...output }]);
  /** Most turns in any one second. */
  const busiest = (values: number[], fps: number) => {
    const turns: number[] = [];
    let direction = 0;
    for (let i = 1; i < values.length; i++) {
      const d = Math.sign(values[i] - values[i - 1]);
      if (d !== 0 && d !== direction) {
        turns.push(i / fps);
        direction = d;
      }
    }
    return Math.max(0, ...turns.map((t) => turns.filter((u) => u >= t && u < t + 1).length));
  };
  const play = (m: Modulator, seconds: number, fps = 60, each?: (i: number) => void) =>
    Array.from({ length: seconds * fps }, (_, i) => {
      each?.(i);
      m.evaluate(signals(), i / fps);
      return m.read("out");
    });

  it.each([1, 3, 7, 20])("is limited to 3 changes a second with a %i Hz square", (hz) => {
    const values = play(new Modulator(square(hz)), 10);
    expect(busiest(values, 60)).toBeLessThanOrEqual(3);
    expect(busiest(values, 60)).toBeGreaterThan(1);
  });

  it("is not limited when the output does not flash, and follows the app's limit", () => {
    expect(busiest(play(new Modulator(square(5, { flashing: false })), 5), 60)).toBeGreaterThan(9);
    const six = busiest(play(new Modulator(square(5), { maxFlashChangesPerSecond: 6 }), 5), 60);
    expect(six).toBe(6);
  });

  it("leaves slow and one-way moves alone", () => {
    const m = new Modulator(graph([level, { id: "a", type: "amount", input: "in", amount: 1 }], [{ flashing: true }]));
    for (let i = 0; i <= 100; i++) expect(m.evaluate(signals({ "level.rms": i / 100 }), i / 60)[0]).toBeCloseTo(i / 100);
  });

  it("must be said for an output that pulses, also through other nodes", () => {
    const g = (flashing?: boolean) => ({
      version: 1,
      nodes: [{ id: "b", type: "signal", signal: "tempo.beat" }, { id: "s", type: "smoothing", input: "b", rise: 0, fall: 0.1 }],
      outputs: [{ name: "glow", from: "s", ...(flashing === undefined ? {} : { flashing }) }],
    });
    expect(errors(g())).toEqual(["outputs[0].flashing"]);
    expect(errors(g(true))).toEqual([]);
    expect(errors(g(false))).toEqual([]);
  });

  it("holds for outputs the app names, whatever the graph says or how often it is swapped", () => {
    const options = { flashingOutputs: ["out"] };
    expect(busiest(play(new Modulator(square(8, { flashing: false }), options), 5), 60)).toBeLessThanOrEqual(3);
    // A huge range must not make a full flash look like a small wobble.
    expect(busiest(play(new Modulator(square(8, { flashing: false, max: 1000 }), options), 5), 60)).toBeLessThanOrEqual(3);
    const constant = (value: number, over: Partial<GraphOutput> = {}) =>
      graph([{ id: "c", type: "constant", value }], [{ flashing: false, min: 0, max: 1, ...over }]);
    const swaps = [constant(1), constant(0), constant(1, { name: "other" }), constant(0.95, { min: 0.9 }), constant(0.05, { max: 0.1 })];
    const m = new Modulator(swaps[0], options);
    const values = play(m, 10, 60, (i) => expect(m.replace(swaps[i % swaps.length]).ok).toBe(true));
    expect(busiest(values, 60)).toBeLessThanOrEqual(3);
  });

  it("stays limited when the clock starts again", () => {
    const m = new Modulator(square(5));
    const values = Array.from({ length: 600 }, (_, i) => m.evaluate(signals(), (i % 20) / 60)[0]);
    expect(busiest(values, 60)).toBeLessThanOrEqual(3);
    // Limited, not stuck.
    expect(busiest(values.slice(300), 60)).toBeGreaterThan(1);
  });
});
