import type { BandCount, ResolvedAnalyserOptions } from "./options";

/**
 * Band edges in Hz, `count + 1` of them.
 *
 * Three bands use the usual bass / mid / treble split at 250 Hz and 4 kHz, when
 * both fall inside the range. Everything else is spaced evenly in pitch.
 */
export function bandEdges(count: BandCount, minHz: number, maxHz: number): Float64Array {
  const edges = new Float64Array(count + 1);
  if (count === 3 && minHz < 250 && maxHz > 4000) {
    edges.set([minHz, 250, 4000, maxHz]);
    return edges;
  }
  const ratio = maxHz / minHz;
  for (let i = 0; i <= count; i++) edges[i] = minHz * Math.pow(ratio, i / count);
  return edges;
}

type EdgeOptions = Pick<ResolvedAnalyserOptions, "bands" | "minFrequency" | "maxFrequency" | "lowCrossover" | "highCrossover">;

/** The band edges an analyser with these options measures with. */
export function analyserEdges(o: EdgeOptions, sampleRate: number): Float64Array {
  return bandEdges(o.bands, o.minFrequency, Math.min(o.maxFrequency, sampleRate / 2));
}

/** The edges of the low, mid and high groups. A group above half the sample rate is empty: its edges are equal. */
export function groupEdges(o: EdgeOptions, sampleRate: number): Float64Array {
  const top = Math.min(o.maxFrequency, sampleRate / 2);
  return Float64Array.of(o.minFrequency, Math.min(o.lowCrossover, top), Math.min(o.highCrossover, top), top);
}

/** Where one band lies, in Hz. */
export interface BandFrequency {
  readonly lower: number;
  readonly upper: number;
  /** The middle in pitch: as many octaves above `lower` as below `upper`. */
  readonly centre: number;
}

/** Band edges as one frozen object per band. */
export function bandFrequencies(edges: Float64Array): readonly BandFrequency[] {
  const out: BandFrequency[] = [];
  for (let b = 0; b + 1 < edges.length; b++) {
    out.push(Object.freeze({ lower: edges[b], upper: edges[b + 1], centre: Math.sqrt(edges[b] * edges[b + 1]) }));
  }
  return Object.freeze(out);
}

/**
 * Which FFT bins make up each band, with partial weight for a bin that straddles
 * an edge. A low band can be narrower than one bin; it then takes a share of the
 * bin it sits in, so only a band without any width is empty: its sum is always 0.
 */
export class BandMap {
  readonly count: number;
  readonly start: Int32Array;
  readonly end: Int32Array;
  /** Sum of the weights in each band. */
  readonly total: Float64Array;
  private readonly weights: Float64Array[] = [];

  constructor(readonly edges: Float64Array, sampleRate: number, fftSize: number) {
    const count = edges.length - 1;
    this.count = count;
    this.start = new Int32Array(count);
    this.end = new Int32Array(count);
    this.total = new Float64Array(count);
    const binHz = sampleRate / fftSize;
    const last = fftSize / 2;
    for (let b = 0; b < count; b++) {
      if (edges[b + 1] <= edges[b]) {
        this.total[b] = 1;
        this.weights.push(new Float64Array(0));
        continue;
      }
      const lo = edges[b] / binHz;
      const hi = edges[b + 1] / binHz;
      const first = Math.max(1, Math.min(last, Math.round(lo)));
      const final = Math.max(first, Math.min(last, Math.round(hi)));
      const w = new Float64Array(final - first + 1);
      let total = 0;
      for (let k = first; k <= final; k++) {
        w[k - first] = Math.max(1e-6, Math.min(k + 0.5, hi) - Math.max(k - 0.5, lo));
        total += w[k - first];
      }
      this.start[b] = first;
      this.end[b] = final;
      this.total[b] = total;
      this.weights.push(w);
    }
  }

  /** Weighted sum of `values` over the bins of band `b`. */
  sum(values: Float64Array, b: number): number {
    const w = this.weights[b];
    const first = this.start[b];
    let out = 0;
    for (let i = 0; i < w.length; i++) out += w[i] * values[first + i];
    return out;
  }
}
