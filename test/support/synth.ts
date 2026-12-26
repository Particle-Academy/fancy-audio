/** Synthesised audio with known answers. Everything is seeded, so results repeat exactly. */
export const RATE = 48000;

export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(seed: number): () => number {
  const r = random(seed);
  return () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

export const samples = (seconds: number, rate = RATE) => new Float32Array(Math.round(seconds * rate));

export function sine(hz: number, seconds: number, amplitude = 0.5, rate = RATE): Float32Array {
  const out = samples(seconds, rate);
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

export function noise(seconds: number, rms: number, seed = 1, rate = RATE): Float32Array {
  const out = samples(seconds, rate);
  const g = gaussian(seed);
  for (let i = 0; i < out.length; i++) out[i] = rms * g();
  return out;
}

export function mix(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(...parts.map((p) => p.length)));
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i] += p[i];
  return out;
}

function add(out: Float32Array, at: number, length: number, value: (t: number) => number, rate = RATE): void {
  const start = Math.round(at * rate);
  for (let i = 0; i < length * rate && start + i < out.length; i++) if (start + i >= 0) out[start + i] += value(i / rate);
}

/** A metronome: a 10 ms, 1.5 kHz tick on every beat. */
export function clicks(times: number[], seconds: number, amplitude = 0.8): Float32Array {
  const out = samples(seconds);
  for (const t of times) {
    add(out, t, 0.03, (x) => amplitude * Math.sin(2 * Math.PI * 1500 * x) * Math.exp(-x / 0.004));
  }
  return out;
}

export function beatTimes(bpm: number, seconds: number, offset = 0.21): number[] {
  const out: number[] = [];
  for (let t = offset; t < seconds; t += 60 / bpm) out.push(t);
  return out;
}

const kick = (out: Float32Array, at: number, a: number) =>
  add(out, at, 0.25, (t) => a * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-t / 0.03)))) * Math.exp(-t / 0.08));

function snare(out: Float32Array, at: number, a: number, r: () => number): void {
  add(out, at, 0.2, (t) => a * (0.6 * (2 * r() - 1) + 0.4 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t / 0.05));
}

function hat(out: Float32Array, at: number, a: number, r: () => number): void {
  let last = 0;
  add(out, at, 0.06, (t) => {
    const white = 2 * r() - 1;
    const high = white - last;
    last = white;
    return a * high * Math.exp(-t / 0.015);
  });
}

export type Drum = "kick" | "snare" | "hat";

/** Drum hits at stated times, with nothing around them. */
export function hits(seconds: number, list: readonly (readonly [at: number, drum: Drum, amplitude: number])[], seed = 5): Float32Array {
  const out = samples(seconds);
  const r = random(seed);
  for (const [at, drum, amplitude] of list) {
    if (drum === "kick") kick(out, at, amplitude);
    else (drum === "snare" ? snare : hat)(out, at, amplitude, r);
  }
  return out;
}

export type Pattern = "four-on-the-floor" | "backbeat" | "syncopated";

/** A drum loop over a held chord. Beat positions are `beatTimes(bpm, seconds)`. */
export function drums(pattern: Pattern, bpm: number, seconds: number, seed = 7): Float32Array {
  const out = samples(seconds);
  const r = random(seed);
  const beat = 60 / bpm;
  beatTimes(bpm, seconds).forEach((t, i) => {
    const inBar = i % 4;
    if (pattern === "four-on-the-floor") {
      kick(out, t, 0.6);
      hat(out, t + beat / 2, 0.15, r);
      if (inBar % 2) snare(out, t, 0.25, r);
    } else if (pattern === "backbeat") {
      if (inBar % 2 === 0) kick(out, t, 0.6);
      else snare(out, t, 0.45, r);
      hat(out, t, 0.15, r);
      hat(out, t + beat / 2, 0.15, r);
    } else {
      if (inBar === 0) kick(out, t, 0.6);
      if (inBar === 1) kick(out, t + beat * 0.75, 0.55);
      if (inBar === 2) kick(out, t + beat * 0.5, 0.55);
      if (inBar % 2) snare(out, t, 0.45, r);
      for (let q = 0; q < 4; q++) hat(out, t + (q * beat) / 4, q ? 0.08 : 0.14, r);
    }
  });
  for (const hz of [220, 277.18, 329.63]) {
    for (let i = 0; i < out.length; i++) out[i] += 0.03 * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return out;
}

/** Notes at random times, at least `gap` apart, each with a sharp attack and a random pitch. */
export function randomNotes(seconds: number, seed: number, gap = 0.14): { audio: Float32Array; times: number[] } {
  const audio = samples(seconds);
  const r = random(seed);
  const times: number[] = [];
  let t = 0.5;
  while (t < seconds - 0.4) {
    times.push(t);
    const hz = 150 * Math.pow(2, r() * 4);
    const a = 0.3 + 0.4 * r();
    add(audio, t, 0.25, (x) => a * (Math.sin(2 * Math.PI * hz * x) + 0.4 * Math.sin(4 * Math.PI * hz * x)) * Math.exp(-x / 0.05) * Math.min(1, x / 0.001));
    t += gap + r() * 0.35;
  }
  return { audio, times };
}

/** RMS over the 50 ms after each note, which is what the noise level is measured against. */
export function noteRms(audio: Float32Array, times: number[]): number {
  let sum = 0;
  let count = 0;
  for (const t of times) {
    const start = Math.round(t * RATE);
    for (let i = start; i < start + 0.05 * RATE && i < audio.length; i++) {
      sum += audio[i] * audio[i];
      count++;
    }
  }
  return Math.sqrt(sum / count);
}
