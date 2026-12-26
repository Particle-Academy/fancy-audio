/** In-place complex FFT of a fixed power-of-two size. Tables are built once; `forward` allocates nothing. */
export class Fft {
  readonly size: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly reversed: Uint32Array;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0) {
      throw new RangeError(`fancy-audio: FFT size must be a power of two, got ${size}.`);
    }
    this.size = size;
    const half = size >> 1;
    this.cos = new Float64Array(half);
    this.sin = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const angle = (2 * Math.PI * i) / size;
      this.cos[i] = Math.cos(angle);
      this.sin[i] = Math.sin(angle);
    }
    this.reversed = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      let value = i;
      let out = 0;
      for (let b = 0; b < bits; b++) {
        out = (out << 1) | (value & 1);
        value >>= 1;
      }
      this.reversed[i] = out;
    }
  }

  /** X[k] = sum over n of x[n] * exp(-2 pi i k n / size), written over the input. */
  forward(re: Float64Array, im: Float64Array): void {
    const { size, cos, sin, reversed } = this;
    if (re.length !== size || im.length !== size) {
      throw new RangeError(`fancy-audio: FFT buffers must have length ${size}.`);
    }
    for (let i = 0; i < size; i++) {
      const j = reversed[i];
      if (j > i) {
        const r = re[i];
        re[i] = re[j];
        re[j] = r;
        const m = im[i];
        im[i] = im[j];
        im[j] = m;
      }
    }
    for (let span = 1; span < size; span <<= 1) {
      const step = size / (span << 1);
      for (let k = 0; k < span; k++) {
        const c = cos[k * step];
        const s = sin[k * step];
        for (let a = k; a < size; a += span << 1) {
          const b = a + span;
          const tr = re[b] * c + im[b] * s;
          const ti = im[b] * c - re[b] * s;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

/** Periodic Hann window. */
export function hann(size: number): Float64Array {
  const out = new Float64Array(size);
  for (let i = 0; i < size; i++) out[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  return out;
}
