import { analyseBuffer, SIGNAL, SIGNAL_COUNT, type AnalyserOptions, type BufferAnalysis } from "../../src/analysis";
import { beatTimes, clicks, drums, mix, noise, noteRms, randomNotes, RATE, type Pattern } from "./synth";

export const CLICK_TEMPOS = [60, 90, 120, 128, 140, 174];

export function run(audio: Float32Array, options?: AnalyserOptions): BufferAnalysis {
  return analyseBuffer({ channels: [audio], sampleRate: RATE }, options);
}

export const at = (a: BufferAnalysis, frame: number, signal: number) => a.frames[frame * SIGNAL_COUNT + signal];
export const final = (a: BufferAnalysis, signal: number) => at(a, a.frameCount - 1, signal);

export function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** Signed distance in seconds from the clock's beat to the nearest true beat, for every frame after `from`. */
export function phaseErrors(a: BufferAnalysis, times: number[], bpm: number, from: number): number[] {
  const out: number[] = [];
  const period = 60 / bpm;
  for (let f = 0; f < a.frameCount; f++) {
    const time = at(a, f, SIGNAL.TIME);
    if (time < from) continue;
    const truth = (time - times[0]) / period;
    let error = at(a, f, SIGNAL.TEMPO_PHASE) - truth;
    error -= Math.round(error);
    out.push(error * period);
  }
  return out;
}

export interface ClickRow {
  bpm: number;
  measured: number;
  confidence: number;
  phaseMedianMs: number;
  phaseWorstMs: number;
  lockSeconds: number;
}

export function measureClicks(bpm: number): ClickRow {
  const seconds = 20;
  const times = beatTimes(bpm, seconds);
  const a = run(clicks(times, seconds));
  const errors = phaseErrors(a, times, bpm, 8).map(Math.abs);
  return {
    bpm,
    measured: final(a, SIGNAL.TEMPO_BPM),
    confidence: final(a, SIGNAL.TEMPO_CONFIDENCE),
    phaseMedianMs: quantile(errors, 0.5) * 1000,
    phaseWorstMs: quantile(errors, 1) * 1000,
    lockSeconds: lockTime(a, bpm, 0),
  };
}

/** First time after `from` from which the tempo stays within 2 % of `bpm` for the rest of the audio. */
export function lockTime(a: BufferAnalysis, bpm: number, from: number): number {
  let lock = Infinity;
  for (let f = a.frameCount - 1; f >= 0; f--) {
    const time = at(a, f, SIGNAL.TIME);
    if (time < from || Math.abs(at(a, f, SIGNAL.TEMPO_BPM) / bpm - 1) > 0.02) break;
    lock = time - from;
  }
  return lock;
}

export type TempoVerdict = "right" | "half" | "double" | "other";

export function tempoVerdict(measured: number, bpm: number): TempoVerdict {
  const near = (x: number) => Math.abs(measured / x - 1) <= 0.02;
  return near(bpm) ? "right" : near(bpm / 2) ? "half" : near(bpm * 2) ? "double" : "other";
}

export const DRUM_TEMPOS = [70, 80, 90, 100, 110, 120, 128, 140, 150, 160, 174, 185];
export const PATTERNS: Pattern[] = ["four-on-the-floor", "backbeat", "syncopated"];

export function measureDrums(pattern: Pattern, snrDb: number | null) {
  const counts: Record<TempoVerdict, number> = { right: 0, half: 0, double: 0, other: 0 };
  const missed: string[] = [];
  const phase: number[] = [];
  const sure = { right: [] as number[], wrong: [] as number[] };
  for (const bpm of DRUM_TEMPOS) {
    const seconds = 16;
    let audio = drums(pattern, bpm, seconds);
    if (snrDb !== null) {
      let sum = 0;
      for (const v of audio) sum += v * v;
      audio = mix(audio, noise(seconds, Math.sqrt(sum / audio.length) * Math.pow(10, -snrDb / 20), bpm));
    }
    const a = run(audio);
    const measured = final(a, SIGNAL.TEMPO_BPM);
    const verdict = tempoVerdict(measured, bpm);
    counts[verdict]++;
    sure[verdict === "right" ? "right" : "wrong"].push(final(a, SIGNAL.TEMPO_CONFIDENCE));
    if (verdict !== "right") missed.push(`${bpm} read as ${measured.toFixed(0)}`);
    else phase.push(...phaseErrors(a, beatTimes(bpm, seconds), bpm, 10).map((e) => Math.abs(e) * 1000));
  }
  return { pattern, snrDb, counts, missed, sure, phaseMedianMs: phase.length ? quantile(phase, 0.5) : NaN };
}

/** Each true onset may be claimed once by a detection within `tolerance` seconds. */
export function scoreOnsets(found: number[], truth: number[], tolerance = 0.05) {
  const used = new Set<number>();
  const offsets: number[] = [];
  for (const t of truth) {
    let best = -1;
    for (let i = 0; i < found.length; i++) {
      if (used.has(i) || Math.abs(found[i] - t) > tolerance) continue;
      if (best < 0 || Math.abs(found[i] - t) < Math.abs(found[best] - t)) best = i;
    }
    if (best >= 0) {
      used.add(best);
      offsets.push(found[best] - t);
    }
  }
  return {
    precision: found.length ? used.size / found.length : 1,
    recall: used.size / truth.length,
    offsets,
  };
}

export const ONSET_SNRS: (number | null)[] = [null, 30, 20, 10, 5, 0];

export function measureOnsets(snrDb: number | null) {
  let precision = 0;
  let recall = 0;
  const offsets: number[] = [];
  const seeds = [11, 12, 13, 14];
  let count = 0;
  for (const seed of seeds) {
    const { audio, times } = randomNotes(20, seed);
    const input = snrDb === null ? audio : mix(audio, noise(20, noteRms(audio, times) * Math.pow(10, -snrDb / 20), seed));
    const found = run(input, { chroma: false })
      .events.filter((e) => e.type === "onset")
      .map((e) => e.time);
    const s = scoreOnsets(found, times);
    precision += s.precision / seeds.length;
    recall += s.recall / seeds.length;
    offsets.push(...s.offsets);
    count += times.length;
  }
  return { snrDb, precision, recall, offsetMs: quantile(offsets, 0.5) * 1000, count };
}

export function measureTempoChange(from: number, to: number) {
  const first = 15;
  const times = beatTimes(from, first);
  let t = times[times.length - 1];
  while ((t += 60 / to) < 35) times.push(t);
  const a = run(clicks(times, 35));
  return { from, to, seconds: lockTime(a, to, first) };
}
