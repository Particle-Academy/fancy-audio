import { SIGNAL_NAMES } from "../analysis/signals";
import { resolveOptions, type OptionRule } from "../analysis/options";

/** The version this code reads. A graph with another one is refused, never guessed at. */
export const GRAPH_VERSION = 1;

export type CurveShape = "power" | "smooth" | "invert";
export type LfoShape = "sine" | "triangle" | "square" | "saw";
export type CombineOp = "add" | "multiply" | "min" | "max" | "mix";

/** One step. `input`, `inputs` and `control` hold ids of other nodes. Times are in seconds. */
export type GraphNode =
  | { id: string; type: "signal"; signal: string }
  | { id: string; type: "constant"; value: number }
  | { id: string; type: "lfo"; shape: LfoShape; hz: number; phase?: number }
  | { id: string; type: "envelope"; trigger: string; attack?: number; decay: number }
  | { id: string; type: "amount"; input: string; amount: number; offset?: number }
  | { id: string; type: "curve"; input: string; shape: CurveShape; exponent?: number }
  | { id: string; type: "range"; input: string; inMin?: number; inMax?: number; outMin: number; outMax: number }
  | { id: string; type: "smoothing"; input: string; rise: number; fall: number }
  | { id: string; type: "combine"; op: CombineOp; inputs: string[]; mix?: number }
  | { id: string; type: "gate"; input: string; control: string; threshold: number; hold?: number; release?: number };

export interface GraphOutput {
  name: string;
  /** Id of the node it takes its value from. */
  from: string;
  /** The value is clamped to min..max. Default 0 to 1. */
  min?: number;
  max?: number;
  /** True when it changes brightness or colour on screen: its rate is then limited. Must be said for a pulsing output. */
  flashing?: boolean;
}

/** Plain JSON. */
export interface ModulationGraph {
  version: typeof GRAPH_VERSION;
  nodes: GraphNode[];
  outputs: GraphOutput[];
}

export interface GraphError {
  /** Where, for example `nodes[2].input`. */
  path: string;
  message: string;
}

export type GraphResult =
  | { ok: true; graph: ModulationGraph }
  | { ok: false; errors: GraphError[] };

export interface GraphLimitOptions {
  /** Most nodes in a graph. Default 64. */
  maxNodes?: number;
  /** Most outputs in a graph. Default 16. */
  maxOutputs?: number;
  /** Most inputs of one combine node. Default 8. */
  maxInputs?: number;
  /** Largest `min` or `max` of an output, either sign. Default 1000. */
  maxOutputValue?: number;
  /** Fastest LFO, in Hz. Default 20. */
  maxLfoHz?: number;
  /** Longest hold or release of one gate, in seconds. Default 60. */
  maxGateSeconds?: number;
}
export type GraphLimits = Required<GraphLimitOptions>;

/** Every graph limit, with its default and allowed range. */
export const GRAPH_LIMIT_RULES: Readonly<Record<keyof GraphLimitOptions, OptionRule>> = {
  maxNodes: { kind: "number", default: 64, min: 1, max: 1024, integer: true },
  maxOutputs: { kind: "number", default: 16, min: 1, max: 256, integer: true },
  maxInputs: { kind: "number", default: 8, min: 2, max: 64, integer: true },
  maxOutputValue: { kind: "number", default: 1000, min: 1, max: 1000000 },
  maxLfoHz: { kind: "number", default: 20, min: 0.1, max: 100 },
  maxGateSeconds: { kind: "number", default: 60, min: 0, max: 1000000 },
};

export function resolveGraphLimits(options?: GraphLimitOptions): GraphLimits {
  return resolveOptions(options ?? {}, GRAPH_LIMIT_RULES) as unknown as GraphLimits;
}

/** Numbers inside a graph stay within this, so no chain of nodes reaches infinity. */
export const MAX_VALUE = 1e6;
const MAX_ERRORS = 20;
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

type Field =
  | { kind: "number"; min: number; max: number; optional?: number }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "node" }
  | { kind: "nodes" };

const num = (min: number, max: number, optional?: number): Field => ({ kind: "number", min, max, optional });
const any = (optional?: number): Field => num(-MAX_VALUE, MAX_VALUE, optional);
const oneOf = (...values: string[]): Field => ({ kind: "enum", values });
const NODE: Field = { kind: "node" };

/** Signals that jump when something happens, so an envelope can be started by them. */
const TRIGGERS = SIGNAL_NAMES.filter((n) => n === "tempo.beat" || /^onset\b/.test(n));
const PULSING = new Set([...TRIGGERS, "tempo.phase"]);

/** The whole schema: a node may have these fields and no others. */
function nodeFields(limits: GraphLimits): Map<string, Record<string, Field>> {
  return new Map<string, Record<string, Field>>([
    ["signal", { signal: { kind: "enum", values: SIGNAL_NAMES } }],
    ["constant", { value: any() }],
    ["lfo", { shape: oneOf("sine", "triangle", "square", "saw"), hz: num(0, limits.maxLfoHz), phase: num(0, 1, 0) }],
    ["envelope", { trigger: { kind: "enum", values: TRIGGERS }, attack: num(0, 10, 0), decay: num(0.001, 60) }],
    ["amount", { input: NODE, amount: any(), offset: any(0) }],
    ["curve", { input: NODE, shape: oneOf("power", "smooth", "invert"), exponent: num(0.05, 20, 2) }],
    ["range", { input: NODE, inMin: any(0), inMax: any(1), outMin: any(), outMax: any() }],
    ["smoothing", { input: NODE, rise: num(0, 60), fall: num(0, 60) }],
    ["combine", { op: oneOf("add", "multiply", "min", "max", "mix"), inputs: { kind: "nodes" }, mix: num(0, 1, 0.5) }],
    ["gate", { input: NODE, control: NODE, threshold: any(), hold: num(0, limits.maxGateSeconds, 0), release: num(0, limits.maxGateSeconds, 0) }],
  ]);
}

/** The same rules as a JSON Schema, to show to whoever writes a graph. `parseGraph` is what decides. */
export function graphJsonSchema(options?: GraphLimitOptions): Record<string, unknown> {
  const limits = resolveGraphLimits(options);
  const id = { type: "string", pattern: NAME.source };
  const describe = (f: Field) =>
    f.kind === "number"
      ? { type: "number", minimum: f.min, maximum: f.max, ...(f.optional === undefined ? {} : { default: f.optional }) }
      : f.kind === "enum"
        ? { type: "string", enum: f.values }
        : f.kind === "node"
          ? id
          : { type: "array", items: id, minItems: 1, maxItems: limits.maxInputs };
  const bound = { type: "number", minimum: -limits.maxOutputValue, maximum: limits.maxOutputValue };
  return {
    type: "object",
    additionalProperties: false,
    required: ["version", "nodes", "outputs"],
    properties: {
      version: { const: GRAPH_VERSION },
      nodes: {
        type: "array",
        maxItems: limits.maxNodes,
        items: {
          oneOf: [...nodeFields(limits)].map(([type, fields]) => ({
            type: "object",
            additionalProperties: false,
            required: ["id", "type", ...Object.keys(fields).filter((k) => !isOptional(fields[k]))],
            properties: {
              id,
              type: { const: type },
              ...Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, describe(f)])),
            },
          })),
        },
      },
      outputs: {
        type: "array",
        maxItems: limits.maxOutputs,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "from"],
          properties: {
            name: id,
            from: id,
            min: { ...bound, default: 0 },
            max: { ...bound, default: 1 },
            flashing: { type: "boolean" },
          },
        },
      },
    },
  };
}

const isOptional = (f: Field) => f.kind === "number" && f.optional !== undefined;

/** Text from a graph, short enough to repeat in a message. */
const quote = (value: unknown) => {
  const text = typeof value === "string" ? value : value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}...` : text);
};

export function isSafeName(value: unknown): value is string {
  return typeof value === "string" && NAME.test(value) && !(value in Object.prototype) && value !== "prototype";
}

class Checker {
  readonly errors: GraphError[] = [];

  fail(path: string, message: string): undefined {
    if (this.errors.length < MAX_ERRORS) this.errors.push({ path, message });
    return undefined;
  }

  /** A plain object with no field outside `allowed`, copied so that each field is read once. */
  object(value: unknown, path: string, allowed: readonly string[]): Map<string, unknown> | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return this.fail(path, "must be an object.");
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) return this.fail(path, "must be a plain object.");
    const out = new Map<string, unknown>();
    let extra = 0;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "string" && allowed.includes(key)) out.set(key, (value as Record<string, unknown>)[key]);
      else if (extra++ < 3) this.fail(path, `has an unknown field ${quote(String(key))}. Allowed: ${allowed.join(", ")}.`);
    }
    return out;
  }

  list(value: unknown, path: string, max: number): unknown[] | undefined {
    if (!Array.isArray(value)) return this.fail(path, "must be a list.");
    if (value.length > max) return this.fail(path, `has ${value.length} entries; at most ${max} are allowed.`);
    return Array.from(value as unknown[]);
  }

  name(value: unknown, path: string, taken?: Set<string>): string | undefined {
    if (!isSafeName(value)) {
      return this.fail(path, `must start with a letter and hold up to 64 letters, digits, "_", "." or "-". ${quote(value)} is not allowed.`);
    }
    if (taken?.has(value)) return this.fail(path, `${quote(value)} is used twice.`);
    taken?.add(value);
    return value;
  }

  number(value: unknown, path: string, min: number, max: number): number | undefined {
    if (typeof value !== "number" || !(value >= min && value <= max)) {
      return this.fail(path, `must be a number from ${min} to ${max}.`);
    }
    return value;
  }
}

/**
 * Check a graph that may come from anywhere, an agent included. Returns a clean
 * copy holding known fields only, or every problem with its path.
 */
export function parseGraph(value: unknown, options?: GraphLimitOptions): GraphResult {
  const limits = resolveGraphLimits(options);
  const check = new Checker();
  const refused = (): GraphResult => ({ ok: false, errors: check.errors });

  const root = check.object(value, "graph", ["version", "nodes", "outputs"]);
  if (!root) return refused();
  if (root.get("version") !== GRAPH_VERSION) check.fail("version", `must be ${GRAPH_VERSION}.`);
  const rawNodes = check.list(root.get("nodes"), "nodes", limits.maxNodes);
  const rawOutputs = check.list(root.get("outputs"), "outputs", limits.maxOutputs);
  if (!rawNodes || !rawOutputs) return refused();

  const kinds = nodeFields(limits);
  const ids = new Set<string>();
  const nodes: GraphNode[] = [];
  const references: { to: string; path: string }[] = [];

  rawNodes.forEach((raw, i) => {
    const path = `nodes[${i}]`;
    const type: unknown = typeof raw === "object" && raw !== null ? (raw as { type?: unknown }).type : undefined;
    const fields = typeof type === "string" ? kinds.get(type) : undefined;
    if (!fields) {
      check.fail(`${path}.type`, `must be one of ${[...kinds.keys()].join(", ")}.`);
      return;
    }
    const given = check.object(raw, path, ["id", "type", ...Object.keys(fields)]);
    if (!given) return;
    const node: Record<string, unknown> = { id: check.name(given.get("id"), `${path}.id`, ids), type };
    for (const [key, field] of Object.entries(fields)) {
      const at = `${path}.${key}`;
      const v = given.get(key);
      if (field.kind === "number") {
        node[key] = v === undefined && field.optional !== undefined ? field.optional : check.number(v, at, field.min, field.max);
      } else if (field.kind === "enum") {
        if (typeof v === "string" && field.values.includes(v)) node[key] = v;
        else if (field.values.length > 12) check.fail(at, `${quote(v)} is not a signal that can be used here.`);
        else check.fail(at, `must be one of ${field.values.join(", ")}.`);
      } else if (field.kind === "node") {
        const to = check.name(v, at);
        if (to !== undefined) references.push({ to, path: at });
        node[key] = to;
      } else {
        const list = check.list(v, at, limits.maxInputs);
        if (list?.length === 0) check.fail(at, "must not be empty.");
        node[key] = list?.map((entry, k) => {
          const to = check.name(entry, `${at}[${k}]`);
          if (to !== undefined) references.push({ to, path: `${at}[${k}]` });
          return to;
        });
      }
    }
    if (type === "range" && node.inMin === node.inMax) check.fail(`${path}.inMax`, "must differ from inMin.");
    if (type === "combine" && node.op === "mix" && (node.inputs as unknown[] | undefined)?.length !== 2) {
      check.fail(`${path}.inputs`, "must hold exactly 2 nodes for mix.");
    }
    if (type === "combine" && node.op !== "mix") {
      if (given.has("mix")) check.fail(`${path}.mix`, 'is only for op "mix".');
      delete node.mix;
    }
    if (type === "curve" && node.shape !== "power") {
      if (given.has("exponent")) check.fail(`${path}.exponent`, 'is only for shape "power".');
      delete node.exponent;
    }
    nodes[i] = node as unknown as GraphNode;
  });

  for (const { to, path } of references) if (!ids.has(to)) check.fail(path, `there is no node ${quote(to)}.`);

  const names = new Set<string>();
  const outputs = rawOutputs.map((raw, i): GraphOutput | undefined => {
    const path = `outputs[${i}]`;
    const given = check.object(raw, path, ["name", "from", "min", "max", "flashing"]);
    if (!given) return undefined;
    const name = check.name(given.get("name"), `${path}.name`, names);
    const from = check.name(given.get("from"), `${path}.from`);
    if (from !== undefined && !ids.has(from)) check.fail(`${path}.from`, `there is no node ${quote(from)}.`);
    const bound = limits.maxOutputValue;
    const min = given.has("min") ? check.number(given.get("min"), `${path}.min`, -bound, bound) : 0;
    const max = given.has("max") ? check.number(given.get("max"), `${path}.max`, -bound, bound) : 1;
    if (min !== undefined && max !== undefined && min >= max) check.fail(`${path}.max`, "must be above min.");
    const flashing = given.get("flashing");
    if (flashing !== undefined && typeof flashing !== "boolean") check.fail(`${path}.flashing`, "must be true or false.");
    return { name: name!, from: from!, min: min!, max: max!, ...(typeof flashing === "boolean" ? { flashing } : {}) };
  });
  if (check.errors.length > 0) return refused();

  const graph: ModulationGraph = { version: GRAPH_VERSION, nodes, outputs: outputs as GraphOutput[] };
  const sorted = sortNodes(graph);
  if (sorted.length < nodes.length) {
    const inOrder = new Set(sorted);
    // What is left includes nodes that only hang off a cycle. Walking inputs always ends in one.
    let id = nodes.findIndex((_, i) => !inOrder.has(i));
    const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
    const seen: number[] = [];
    while (!seen.includes(id)) {
      seen.push(id);
      id = inputsOf(nodes[id]).map((to) => indexOf.get(to)!).find((to) => !inOrder.has(to))!;
    }
    const cycle = [...seen.slice(seen.indexOf(id)), id].map((i) => nodes[i].id);
    check.fail(`nodes[${id}]`, `is part of a cycle: ${cycle.slice(0, 8).join(" < ")}${cycle.length > 8 ? " ..." : ""}.`);
    return refused();
  }

  const pulsing = new Set<string>();
  for (const i of sorted) {
    const node = nodes[i];
    const own = node.type === "lfo" || node.type === "envelope" || (node.type === "signal" && PULSING.has(node.signal));
    if (own || inputsOf(node).some((to) => pulsing.has(to))) pulsing.add(node.id);
  }
  graph.outputs.forEach((output, i) => {
    if (output.flashing === undefined && pulsing.has(output.from)) {
      check.fail(`outputs[${i}].flashing`, "must be given, because this output pulses: true if it changes brightness or colour on screen, false if not.");
    }
  });
  return check.errors.length > 0 ? refused() : { ok: true, graph };
}

export function inputsOf(node: GraphNode): readonly string[] {
  return node.type === "gate" ? [node.input, node.control] : "inputs" in node ? node.inputs : "input" in node ? [node.input] : [];
}

/** Node indices with every node after its inputs. Shorter than the graph when there is a cycle. */
export function sortNodes({ nodes }: ModulationGraph): number[] {
  const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
  const users = nodes.map((): number[] => []);
  const waiting = nodes.map((node, i) => {
    const inputs = inputsOf(node);
    for (const to of inputs) users[indexOf.get(to)!].push(i);
    return inputs.length;
  });
  const order = waiting.flatMap((n, i) => (n === 0 ? [i] : []));
  for (let k = 0; k < order.length; k++) {
    for (const user of users[order[k]]) if (--waiting[user] === 0) order.push(user);
  }
  return order;
}
