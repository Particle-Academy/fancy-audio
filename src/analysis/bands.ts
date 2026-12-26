import type { BandCount } from "./options";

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

/**
 * Which FFT bins make up each band, with partial weight for a bin that straddles
 * an edge. A low band can be narrower than one bin; it then takes a share of the
 * bin it sits in, so no band is ever permanently empty.
 */
export class BandMap {
  readonly count: number;
  readonly edges: Float64Array;
  readonly start: Int32Array;
  readonly end: Int32Array;
  /** Sum of the weights in each band. */
  readonly total: Float64Array;
  private readonly weights: Float64Array[] = [];

  constructor(count: BandCount, minHz: number, maxHz: number, sampleRate: number, fftSize: number) {
    this.count = count;
    this.edges = bandEdges(count, minHz, Math.min(maxHz, sampleRate / 2));
    this.start = new Int32Array(count);
    this.end = new Int32Array(count);
    this.total = new Float64Array(count);
    const binHz = sampleRate / fftSize;
    const last = fftSize / 2;
    for (let b = 0; b < count; b++) {
      const lo = this.edges[b] / binHz;
      const hi = this.edges[b + 1] / binHz;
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
