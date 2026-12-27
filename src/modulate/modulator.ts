import { SIGNAL_COUNT, SIGNALS } from "../analysis/signals";
import { resolveOptions, type OptionRule } from "../analysis/options";
import { FlashLimiter } from "./flash";
import {
  GRAPH_LIMIT_RULES,
  graphJsonSchema,
  GRAPH_VERSION,
  inputsOf,
  isSafeName,
  MAX_VALUE,
  parseGraph,
  resolveGraphLimits,
  sortNodes,
  type GraphError,
  type GraphLimitOptions,
  type GraphLimits,
  type GraphNode,
  type GraphOutput,
  type GraphResult,
  type ModulationGraph,
} from "./schema";

export interface ModulatorOptions extends GraphLimitOptions {
  /** Changes of direction per second that an output marked as flashing may make. Default 3. */
  maxFlashChangesPerSecond?: number;
  /** Outputs that are always limited, whatever the graph says about them. Default none. */
  flashingOutputs?: readonly string[];
}

/** Every Modulator option that is a plain value, with its default and allowed range. */
export const MODULATOR_OPTION_RULES: Readonly<Record<string, OptionRule>> = {
  ...GRAPH_LIMIT_RULES,
  maxFlashChangesPerSecond: { kind: "number", default: 3, min: 1, max: 60, integer: true },
};

export const EMPTY_GRAPH: ModulationGraph = { version: GRAPH_VERSION, nodes: [], outputs: [] };

export class GraphInvalidError extends Error {
  constructor(readonly errors: GraphError[]) {
    super(`fancy-audio: the modulation graph is invalid. ${errors.map((e) => `${e.path} ${e.message}`).join(" ")}`);
    this.name = "GraphInvalidError";
  }
}

/** A node with its references resolved, in the order it is evaluated. */
interface Step {
  readonly node: GraphNode;
  readonly signal: number;
  readonly inputs: readonly number[];
  value: number;
  /** Envelope: the trigger's last value. */
  last: number;
  /** Envelope: 1 while rising. */
  rising: number;
  /** Smoothing: 0 until it has a value. */
  started: number;
  /** Gate timing is independent of its input value, which may be zero or negative. */
  gate: { open: boolean; below: boolean; elapsed: number } | null;
}

interface Target {
  readonly output: Required<GraphOutput>;
  readonly step: number;
  readonly limiter: FlashLimiter | null;
}

interface Program {
  readonly graph: ModulationGraph;
  readonly steps: readonly Step[];
  readonly targets: readonly Target[];
  readonly names: readonly string[];
  readonly values: Float64Array;
  readonly indexOf: ReadonlyMap<string, number>;
}

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);

function lfo(shape: string, position: number): number {
  const p = position - Math.floor(position);
  if (shape === "sine") return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
  if (shape === "triangle") return p < 0.5 ? 2 * p : 2 - 2 * p;
  if (shape === "square") return p < 0.5 ? 1 : 0;
  return p;
}

/**
 * Turns signals into named outputs, once per frame. The graph is plain JSON and is
 * checked before use; nothing in it runs as code. The same graph, signals and
 * times always give the same outputs.
 */
export class Modulator {
  readonly limits: GraphLimits;
  private readonly flashLimit: number;
  /** Limiters of `flashingOutputs`. They outlive a graph, so swapping graphs cannot flash either. */
  private readonly permanent = new Map<string, FlashLimiter>();
  private unused: FlashLimiter[] = [];
  private program: Program;
  private time = NaN;
  /** Seconds evaluated. Unlike `time` it never goes back, so a restarted clock cannot reset the flash limit. */
  private elapsed = 0;

  constructor(graph: unknown = EMPTY_GRAPH, options: ModulatorOptions = {}) {
    if (typeof options !== "object" || options === null) throw new TypeError("fancy-audio: options must be an object.");
    const { flashingOutputs = [], ...plain } = options;
    const { maxFlashChangesPerSecond, ...limits } = resolveOptions(plain, MODULATOR_OPTION_RULES);
    this.limits = resolveGraphLimits(limits as GraphLimitOptions);
    this.flashLimit = maxFlashChangesPerSecond as number;
    if (!Array.isArray(flashingOutputs) || !flashingOutputs.every(isSafeName)) {
      throw new TypeError("fancy-audio: flashingOutputs must be a list of output names.");
    }
    for (const name of flashingOutputs) this.permanent.set(name, new FlashLimiter(this.flashLimit));
    const result = parseGraph(graph, this.limits);
    if (!result.ok) throw new GraphInvalidError(result.errors);
    this.program = this.compile(result.graph, null);
  }

  /** The running graph, as a copy with every default filled in. */
  get graph(): ModulationGraph {
    return structuredClone(this.program.graph);
  }

  /** The graph format as a JSON Schema with this modulator's limits. */
  get schema(): Record<string, unknown> {
    return graphJsonSchema(this.limits);
  }

  /** Names of the outputs, in the order of `evaluate`'s values. */
  get outputNames(): readonly string[] {
    return this.program.names;
  }

  /** Check a graph without using it. */
  validate(graph: unknown): GraphResult {
    return parseGraph(graph, this.limits);
  }

  /** Use another graph. An invalid one is refused with its errors, and the running graph goes on. */
  replace(graph: unknown): GraphResult {
    const result = parseGraph(graph, this.limits);
    if (result.ok) this.program = this.compile(result.graph, this.program);
    return result.ok ? { ok: true, graph: this.graph } : result;
  }

  /** Forget envelopes, smoothing, gates and output values. The graph and the flash limit stay. */
  reset(): void {
    for (const step of this.program.steps) {
      step.value = step.last = step.rising = step.started = 0;
      if (step.gate) {
        step.gate.open = step.gate.below = false;
        step.gate.elapsed = 0;
      }
    }
    this.program.values.fill(0);
    this.time = NaN;
  }

  /** The value of an output after the last `evaluate`. 0 for a name the graph does not have. */
  read(name: string): number {
    const { indexOf, values } = this.program;
    const i = indexOf.get(name);
    return i === undefined ? (this.permanent.get(name)?.value ?? 0) : values[i];
  }

  /** All outputs as a new object. For a loop, use `read` or the array from `evaluate`. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.program.names.map((name, i) => [name, this.program.values[i]]));
  }

  /**
   * Compute the outputs for one frame. `time` is in seconds, from any clock that
   * runs forward. Allocates nothing, and returns the same array until `replace`.
   */
  evaluate(signals: ArrayLike<number>, time: number): Float64Array {
    if (!Number.isFinite(time)) throw new RangeError("fancy-audio: time must be a finite number of seconds.");
    if (signals.length < SIGNAL_COUNT) throw new RangeError(`fancy-audio: signals must hold ${SIGNAL_COUNT} values.`);
    const dt = time > this.time ? time - this.time : 0;
    this.time = time;
    this.elapsed += dt;
    const { steps, targets, values } = this.program;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const v = this.run(step, steps, signals, time, dt);
      step.value = v === v ? clamp(v, -MAX_VALUE, MAX_VALUE) : 0;
    }
    for (let i = 0; i < targets.length; i++) {
      const { output, step, limiter } = targets[i];
      const v = clamp(steps[step].value, output.min, output.max);
      // Not clamped again: after a replace, holding still matters more than the new range.
      values[i] = limiter ? limiter.push(v, output.max - output.min, this.elapsed) : v;
    }
    // A name the app marked keeps its limiter running while no graph drives it.
    for (let i = 0; i < this.unused.length; i++) this.unused[i].push(0, 1, this.elapsed);
    return values;
  }

  private run(step: Step, steps: readonly Step[], signals: ArrayLike<number>, time: number, dt: number): number {
    const { node, inputs } = step;
    const x = inputs.length > 0 ? steps[inputs[0]].value : 0;
    switch (node.type) {
      case "signal":
        return signals[step.signal];
      case "constant":
        return node.value;
      case "lfo":
        return lfo(node.shape, node.hz * time + node.phase!);
      case "envelope": {
        const trigger = signals[step.signal];
        // Trigger signals jump up and fade, so any rise is a new hit.
        if (trigger > step.last + 0.001) step.rising = 1;
        step.last = trigger;
        if (step.rising === 1) {
          const v = node.attack! > 0 ? step.value + dt / node.attack! : 1;
          if (v >= 1) step.rising = 0;
          return Math.min(1, v);
        }
        return step.value * Math.exp(-dt / node.decay);
      }
      case "amount":
        return x * node.amount + node.offset!;
      case "curve": {
        const c = clamp(x, 0, 1);
        return node.shape === "power" ? Math.pow(c, node.exponent!) : node.shape === "smooth" ? c * c * (3 - 2 * c) : 1 - c;
      }
      case "range":
        return node.outMin + clamp((x - node.inMin!) / (node.inMax! - node.inMin!), 0, 1) * (node.outMax - node.outMin);
      case "smoothing": {
        if (step.started === 0) {
          step.started = 1;
          return x;
        }
        const seconds = x > step.value ? node.rise : node.fall;
        return seconds > 0 ? x + (step.value - x) * Math.exp(-dt / seconds) : x;
      }
      case "gate": {
        const gate = step.gate!;
        if (steps[inputs[1]].value >= node.threshold) {
          gate.open = true;
          gate.below = false;
          gate.elapsed = 0;
          return x;
        }
        if (!gate.open) return 0;
        // The first below-threshold frame starts the timer. Do not charge the
        // preceding interval, when control was still observed above threshold.
        if (gate.below) gate.elapsed += dt;
        else gate.below = true;
        const releasing = gate.elapsed - node.hold!;
        if (releasing < 0) return x;
        const level = node.release! > 0 ? Math.max(0, 1 - releasing / node.release!) : 0;
        if (level === 0) {
          gate.open = false;
          return 0;
        }
        return x * level;
      }
      case "combine": {
        if (node.op === "mix") return x + (steps[inputs[1]].value - x) * node.mix!;
        let total = x;
        for (let i = 1; i < inputs.length; i++) {
          const v = steps[inputs[i]].value;
          if (node.op === "add") total += v;
          else if (node.op === "multiply") total *= v;
          else if (node.op === "min") total = Math.min(total, v);
          else total = Math.max(total, v);
        }
        return total;
      }
    }
  }

  /** `previous` hands its state to nodes and outputs that stay, so an edit does not make them jump. */
  private compile(graph: ModulationGraph, previous: Program | null): Program {
    const place = new Map<string, number>();
    const steps = sortNodes(graph).map((i, k): Step => {
      const node = graph.nodes[i];
      place.set(node.id, k);
      const old = previous?.steps.find((s) => s.node.id === node.id && s.node.type === node.type);
      const signal = node.type === "signal" ? node.signal : node.type === "envelope" ? node.trigger : null;
      const inputs = inputsOf(node);
      return {
        node,
        signal: signal === null ? -1 : SIGNALS[signal],
        inputs: inputs.map((id) => place.get(id)!),
        value: old?.value ?? 0,
        last: old?.last ?? 0,
        rising: old?.rising ?? 0,
        started: old?.started ?? 0,
        gate: node.type === "gate" ? {
          open: old?.gate?.open ?? false,
          below: old?.gate?.below ?? false,
          elapsed: old?.gate?.elapsed ?? 0,
        } : null,
      };
    });
    const names = graph.outputs.map((o) => o.name);
    const targets = graph.outputs.map((o): Target => {
      const output = o as Required<GraphOutput>;
      const kept = previous?.targets.find((t) => t.output.name === o.name)?.limiter;
      const limiter = this.permanent.get(o.name) ?? (o.flashing ? (kept ?? new FlashLimiter(this.flashLimit)) : null);
      return { output, step: place.get(o.from)!, limiter };
    });
    this.unused = [...this.permanent].filter(([name]) => !names.includes(name)).map(([, limiter]) => limiter);
    return {
      graph,
      steps,
      targets,
      names,
      values: Float64Array.from(names, (name) => previous?.values[previous.indexOf.get(name) ?? -1] ?? 0),
      indexOf: new Map(names.map((name, i) => [name, i])),
    };
  }
}
