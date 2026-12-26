import { MAX_BANDS } from "./signals";

export type BandCount = 3 | 8 | 16 | 32;
export type BandScale = "db" | "linear";

export interface AnalyserOptions {
  /** Number of spectrum bands: 3, 8, 16 or 32. Default 16. */
  bands?: BandCount;
  /** Analysis window in samples, a power of two. Default 2048. */
  fftSize?: number;
  /** Samples between frames. Default 512. Not larger than fftSize. */
  hopSize?: number;
  /** Lowest band edge in Hz. Default 40. */
  minFrequency?: number;
  /** Highest band edge in Hz, lowered to half the sample rate when needed. Default 16000. */
  maxFrequency?: number;
  /** Where the low group ends and the mid group starts, in Hz. Above minFrequency. Default 250. */
  lowCrossover?: number;
  /** Where the mid group ends and the high group starts, in Hz. Above lowCrossover, below maxFrequency. Default 4000. */
  highCrossover?: number;
  /** Time constant for a band rising. Default 10. */
  attackMs?: number;
  /** Time constant for a band falling. Default 150. */
  releaseMs?: number;
  /** How band amplitude maps to 0..1. Default "db". */
  bandScale?: BandScale;
  /** Level that maps to 0 with bandScale "db". Default -60. */
  minDb?: number;
  /** Raise quiet input and lower loud input towards autoGainTarget. Default true. */
  autoGain?: boolean;
  /** RMS level that auto-gain aims for. Default 0.25. */
  autoGainTarget?: number;
  /** Largest gain, and 1/this is the smallest. Default 30. */
  autoGainMax?: number;
  /** Time constant for the gain rising again after a loud part. Default 4000. */
  autoGainReleaseMs?: number;
  /** RMS level in dBFS below which input counts as silent. Default -50. */
  silenceDb?: number;
  /** How long input must stay below silenceDb before silence starts. Default 1500. */
  silenceHoldMs?: number;
  /** Onset threshold in deviations above the recent mean. Higher finds fewer. Default 3. */
  onsetThreshold?: number;
  /** Shortest time between two onsets in one band. Default 60. */
  onsetMinIntervalMs?: number;
  /** Time constant of the decaying onset and beat signals. Default 120. */
  onsetDecayMs?: number;
  /** Slowest tempo considered. Default 55. */
  minBpm?: number;
  /** Fastest tempo considered. Default 200. */
  maxBpm?: number;
  /** Tempo preferred when a rhythm fits both a tempo and its half or double. Default 130. */
  preferredBpm?: number;
  /** Tempos you expect, as [lowest, highest] BPM. Half or double outside it then loses, unless it fits far better. Default null. */
  preferredRange?: readonly [number, number] | null;
  /** Time constant of the tempo memory. Shorter follows changes faster and is less steady. Default 4000. */
  tempoMemoryMs?: number;
  /** How regular the pulse must be before beat events are sent. Doubt about half or double does not count here. Default 0.3. */
  beatConfidence?: number;
  /** Share of spectral energy below the rolloff frequency. Default 0.85. */
  rolloff?: number;
  /** Compute chroma. Default true. */
  chroma?: boolean;
  /** Window for chroma in samples, a power of two. Default 8192. */
  chromaFftSize?: number;
  /** Compute chroma once every this many frames. Default 4. */
  chromaInterval?: number;
  /** Lowest frequency counted in chroma. Default 100. */
  chromaMinFrequency?: number;
  /** Highest frequency counted in chroma. Default 5000. */
  chromaMaxFrequency?: number;
  /** Frequency of A4 in Hz. Default 440. */
  tuningHz?: number;
}

export type ResolvedAnalyserOptions = Required<AnalyserOptions>;

/** Rule for one option. `number` rules carry an inclusive range. */
export type OptionRule =
  | { kind: "number"; default: number; min: number; max: number; integer?: boolean; powerOfTwo?: boolean }
  | { kind: "boolean"; default: boolean }
  /** Two numbers, low then high, or null. */
  | { kind: "range"; default: null; min: number; max: number }
  | { kind: "enum"; default: string | number; values: readonly (string | number)[] };

const num = (def: number, min: number, max: number): OptionRule => ({ kind: "number", default: def, min, max });
const int = (def: number, min: number, max: number): OptionRule => ({ kind: "number", default: def, min, max, integer: true });
const pow2 = (def: number, min: number, max: number): OptionRule => ({
  kind: "number",
  default: def,
  min,
  max,
  integer: true,
  powerOfTwo: true,
});

/** Every analyser option with its default and allowed range. */
export const ANALYSER_OPTION_RULES: Readonly<Record<keyof AnalyserOptions, OptionRule>> = {
  bands: { kind: "enum", default: 16, values: [3, 8, 16, MAX_BANDS] },
  fftSize: pow2(2048, 256, 16384),
  hopSize: int(512, 64, 8192),
  minFrequency: num(40, 10, 2000),
  maxFrequency: num(16000, 1000, 96000),
  lowCrossover: num(250, 20, 5000),
  highCrossover: num(4000, 200, 20000),
  attackMs: num(10, 0, 5000),
  releaseMs: num(150, 0, 10000),
  bandScale: { kind: "enum", default: "db", values: ["db", "linear"] },
  minDb: num(-60, -120, -10),
  autoGain: { kind: "boolean", default: true },
  autoGainTarget: num(0.25, 0.01, 1),
  autoGainMax: num(30, 1, 1000),
  autoGainReleaseMs: num(4000, 10, 60000),
  silenceDb: num(-50, -120, 0),
  silenceHoldMs: num(1500, 0, 60000),
  onsetThreshold: num(3, 0.1, 50),
  onsetMinIntervalMs: num(60, 0, 5000),
  onsetDecayMs: num(120, 1, 5000),
  minBpm: num(55, 30, 300),
  maxBpm: num(200, 40, 400),
  preferredBpm: num(130, 30, 400),
  preferredRange: { kind: "range", default: null, min: 30, max: 400 },
  tempoMemoryMs: num(4000, 1000, 30000),
  beatConfidence: num(0.3, 0, 1),
  rolloff: num(0.85, 0.01, 0.99),
  chroma: { kind: "boolean", default: true },
  chromaFftSize: pow2(8192, 1024, 32768),
  chromaInterval: int(4, 1, 64),
  chromaMinFrequency: num(100, 20, 2000),
  chromaMaxFrequency: num(5000, 200, 20000),
  tuningHz: num(440, 400, 480),
};

const show = (value: unknown): string => (typeof value === "string" ? `"${value}"` : String(value));

/** Check `input` against a rule table and fill in defaults. Unknown names are refused. */
export function resolveOptions<T extends object>(
  input: T | undefined,
  rules: Readonly<Record<string, OptionRule>>,
): Record<string, unknown> {
  if (input !== undefined && (typeof input !== "object" || input === null)) {
    throw new TypeError("fancy-audio: options must be an object.");
  }
  const given = (input ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(given)) {
    if (!Object.prototype.hasOwnProperty.call(rules, name)) {
      throw new RangeError(`fancy-audio: unknown option "${name}".`);
    }
  }
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(rules)) {
    const rule = rules[name];
    const value = given[name];
    if (value === undefined) {
      out[name] = rule.default;
      continue;
    }
    if (rule.kind === "boolean") {
      if (typeof value !== "boolean") throw new TypeError(`fancy-audio: ${name} must be true or false, got ${show(value)}.`);
    } else if (rule.kind === "enum") {
      if (!rule.values.includes(value as string | number)) {
        throw new RangeError(`fancy-audio: ${name} must be one of ${rule.values.join(", ")}, got ${show(value)}.`);
      }
    } else if (rule.kind === "range") {
      if (value !== null) {
        const pair = Array.isArray(value) && value.length === 2 ? (value as unknown[]) : [];
        const [low, high] = pair;
        const inside = (v: unknown): v is number => typeof v === "number" && v >= rule.min && v <= rule.max;
        if (!inside(low) || !inside(high) || low >= high) {
          throw new RangeError(`fancy-audio: ${name} must be null or [low, high] between ${rule.min} and ${rule.max}.`);
        }
      }
    } else {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new TypeError(`fancy-audio: ${name} must be a finite number, got ${show(value)}.`);
      }
      if (value < rule.min || value > rule.max) {
        throw new RangeError(`fancy-audio: ${name} must be between ${rule.min} and ${rule.max}, got ${value}.`);
      }
      if (rule.integer && !Number.isInteger(value)) {
        throw new RangeError(`fancy-audio: ${name} must be a whole number, got ${value}.`);
      }
      if (rule.powerOfTwo && (value & (value - 1)) !== 0) {
        throw new RangeError(`fancy-audio: ${name} must be a power of two, got ${value}.`);
      }
    }
    out[name] = value;
  }
  return out;
}

export function resolveAnalyserOptions(input?: AnalyserOptions): ResolvedAnalyserOptions {
  const o = resolveOptions(input, ANALYSER_OPTION_RULES) as unknown as ResolvedAnalyserOptions;
  if (o.hopSize > o.fftSize) {
    throw new RangeError(`fancy-audio: hopSize (${o.hopSize}) must not be larger than fftSize (${o.fftSize}).`);
  }
  if (o.minFrequency >= o.maxFrequency) {
    throw new RangeError("fancy-audio: minFrequency must be lower than maxFrequency.");
  }
  if (o.lowCrossover <= o.minFrequency || o.lowCrossover >= o.highCrossover) {
    throw new RangeError(
      `fancy-audio: lowCrossover (${o.lowCrossover}) must be above minFrequency (${o.minFrequency}) and below highCrossover (${o.highCrossover}).`,
    );
  }
  if (o.highCrossover >= o.maxFrequency) {
    throw new RangeError(`fancy-audio: highCrossover (${o.highCrossover}) must be below maxFrequency (${o.maxFrequency}).`);
  }
  if (o.chromaMinFrequency >= o.chromaMaxFrequency) {
    throw new RangeError("fancy-audio: chromaMinFrequency must be lower than chromaMaxFrequency.");
  }
  if (o.minBpm >= o.maxBpm) throw new RangeError("fancy-audio: minBpm must be lower than maxBpm.");
  return o;
}

/** Sample rates the analyser accepts. */
export const SAMPLE_RATE_RANGE = { min: 8000, max: 384000 } as const;

export function assertSampleRate(sampleRate: number): void {
  if (typeof sampleRate !== "number" || !Number.isFinite(sampleRate)) {
    throw new TypeError(`fancy-audio: sampleRate must be a finite number, got ${String(sampleRate)}.`);
  }
  if (sampleRate < SAMPLE_RATE_RANGE.min || sampleRate > SAMPLE_RATE_RANGE.max) {
    throw new RangeError(
      `fancy-audio: sampleRate must be between ${SAMPLE_RATE_RANGE.min} and ${SAMPLE_RATE_RANGE.max}, got ${sampleRate}.`,
    );
  }
}
