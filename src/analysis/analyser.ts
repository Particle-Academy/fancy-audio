import { analyserEdges, bandFrequencies, BandMap, groupEdges, type BandFrequency } from "./bands";
import { Fft, hann } from "./fft";
import { PeakPicker } from "./onset";
import { assertSampleRate, resolveAnalyserOptions, type AnalyserOptions, type ResolvedAnalyserOptions } from "./options";
import { MAX_BANDS, resetSignals, SIGNAL, SIGNAL_COUNT } from "./signals";
import { TempoTracker } from "./tempo";

export type AnalysisEvent =
  /** An attack anywhere in the spectrum. */
  | { type: "onset"; time: number; strength: number }
  /** An attack in one band, from 0. One hit usually lands in several. */
  | { type: "band-onset"; time: number; band: number; strength: number }
  | { type: "beat"; time: number; bpm: number; confidence: number }
  | { type: "silence-start"; time: number }
  | { type: "silence-end"; time: number };

export type AnalysisEventType = AnalysisEvent["type"];

/** Numbers per event in the raw event buffer: code, time, a, b. */
export const EVENT_STRIDE = 4;
/** One onset per band, one for the whole spectrum, one beat, one silence change. */
export const EVENT_CAPACITY = MAX_BANDS + 3;

const ONSET = 0;
const BEAT = 1;
const SILENCE_START = 2;
const SILENCE_END = 3;
const BAND_ONSET = 4;

/** Turn event `index` of a raw buffer into an object. */
export function decodeEvent(raw: Float64Array, index: number, offset = 0): AnalysisEvent {
  const at = offset + index * EVENT_STRIDE;
  const time = raw[at + 1];
  switch (raw[at]) {
    case ONSET:
      return { type: "onset", time, strength: raw[at + 3] };
    case BAND_ONSET:
      return { type: "band-onset", time, band: raw[at + 2], strength: raw[at + 3] };
    case BEAT:
      return { type: "beat", time, bpm: raw[at + 2], confidence: raw[at + 3] };
    case SILENCE_START:
      return { type: "silence-start", time };
    default:
      return { type: "silence-end", time };
  }
}

/** How strongly level differences are compressed before flux is taken. */
const FLUX_COMPRESSION = 0.1;
/** Flux compares with this many frames back: with overlapping windows, neighbours are too alike. */
const FLUX_DISTANCE = 2;
/** Smallest rise that can be an onset, in the compressed scale: whole spectrum, and one band. */
const FLUX_FLOOR_FULL = 0.002;
const FLUX_FLOOR_BAND = 0.02;
/**
 * An attack in one group also raises the others a little, because no attack is a
 * pure tone. A group counts as hit only when its level rose by more than this share
 * of the rise in a group next to it (-28 dB), or two groups away (-46 dB).
 */
const GROUP_SPILL = [0, 0.04, 0.005];
/** Time constant of the level that flux is measured against. */
const FLUX_LEVEL_SECONDS = 1;
/** Bass, for telling the beat from the off-beat. */
const LOW_HZ = 150;
/** The range people hear: `spectrum.brightness` is 0 at the lowest and 1 at the highest. */
const LOWEST_AUDIBLE_HZ = 20;
const HIGHEST_AUDIBLE_HZ = 20000;
/** Where in the window (samples back from its end, as a share of fftSize) an attack sits when flux peaks. */
const ATTACK_POSITION = 0.45;

/**
 * Turns samples into signals. No Web Audio, no timers, no globals: the same class
 * runs in the audio worklet, on the main thread, in Node and over a whole file.
 *
 * `signals`, `rawEvents` and every internal buffer are allocated once.
 */
export class SignalAnalyser {
  readonly sampleRate: number;
  readonly options: ResolvedAnalyserOptions;
  readonly framesPerSecond: number;
  /** Band edges in Hz, `options.bands + 1` values. */
  readonly bandEdges: Float64Array;
  /** Where each band lies, lowest first: the same edges, with the middle of each band. Frozen. */
  readonly bandFrequencies: readonly BandFrequency[];
  /** The latest frame. Always the same array. */
  readonly signals = new Float32Array(SIGNAL_COUNT);
  /** Events of the latest frame, `eventCount` of them. Read with `decodeEvent`. */
  readonly rawEvents = new Float64Array(EVENT_CAPACITY * EVENT_STRIDE);
  eventCount = 0;

  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private readonly ringMask: number;
  private written = 0;
  private pending = 0;
  private samples = 0;
  private frame = 0;

  private readonly fft: Fft;
  private readonly window: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly power: Float64Array;
  private readonly compressed: Float64Array[] = [];
  private readonly rise: Float64Array;
  private readonly lowBins: number;
  private readonly bandMap: BandMap;
  private readonly bandPickers: PeakPicker[] = [];
  /** Low, mid and high, taken from the spectrum itself and not from the bands. */
  private readonly groupMap: BandMap;
  private readonly groupPickers: PeakPicker[] = [];
  /** Amplitude of each group in the last frames, and how much it rose up to the previous frame. */
  private readonly groupLevels: Float64Array[] = [];
  private readonly groupRise: Float64Array;
  private readonly fullPicker: PeakPicker;
  private readonly tempo: TempoTracker;

  private readonly chromaFft: Fft | null;
  private readonly chromaWindow: Float64Array;
  private readonly chromaRe: Float64Array;
  private readonly chromaIm: Float64Array;
  private readonly chromaMag: Float64Array;
  private readonly chromaBins = new Float64Array(12);

  private readonly attack: number;
  private readonly release: number;
  private readonly gainRise: number;
  private readonly gainFall: number;
  private readonly onsetFade: number;
  private readonly levelKeep: number;
  private readonly silenceLevel: number;
  private readonly silenceExit: number;
  private readonly silenceHold: number;
  private loudness = 0;
  private spectrumLevel = 0;
  private quietFor = 0;
  private silent = true;

  constructor(sampleRate: number, options?: AnalyserOptions) {
    assertSampleRate(sampleRate);
    const o = resolveAnalyserOptions(options);
    this.sampleRate = sampleRate;
    this.options = o;
    const n = o.fftSize;
    const fps = sampleRate / o.hopSize;
    this.framesPerSecond = fps;

    const ring = Math.max(n, o.chroma ? o.chromaFftSize : 0);
    this.left = new Float32Array(ring);
    this.right = new Float32Array(ring);
    this.ringMask = ring - 1;

    this.fft = new Fft(n);
    this.window = hann(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.power = new Float64Array(n / 2 + 1);
    for (let i = 0; i <= FLUX_DISTANCE; i++) this.compressed.push(new Float64Array(n / 2 + 1));
    this.rise = new Float64Array(n / 2 + 1);
    this.lowBins = Math.max(2, Math.min(n / 2, Math.round((LOW_HZ * n) / sampleRate)));
    this.bandMap = new BandMap(analyserEdges(o, sampleRate), sampleRate, n);
    this.bandEdges = this.bandMap.edges;
    this.bandFrequencies = bandFrequencies(this.bandEdges);
    this.groupMap = new BandMap(groupEdges(o, sampleRate), sampleRate, n);

    const gap = (o.onsetMinIntervalMs / 1000) * fps;
    const hit = Math.ceil(n / o.hopSize) + FLUX_DISTANCE;
    this.fullPicker = new PeakPicker(fps, o.onsetThreshold, gap, FLUX_FLOOR_FULL, hit);
    const bandPicker = () => new PeakPicker(fps, o.onsetThreshold, gap, FLUX_FLOOR_BAND, hit);
    for (let b = 0; b < o.bands; b++) this.bandPickers.push(bandPicker());
    for (let g = 0; g < this.groupMap.count; g++) this.groupPickers.push(bandPicker());
    for (let i = 0; i < FLUX_DISTANCE + 2; i++) this.groupLevels.push(new Float64Array(this.groupMap.count));
    this.groupRise = new Float64Array(this.groupMap.count);
    this.tempo = new TempoTracker({
      framesPerSecond: fps,
      minBpm: o.minBpm,
      maxBpm: o.maxBpm,
      preferredBpm: o.preferredBpm,
      preferredRange: o.preferredRange,
      memorySeconds: o.tempoMemoryMs / 1000,
      beatConfidence: o.beatConfidence,
      latencyFrames: (n * ATTACK_POSITION) / o.hopSize,
    });

    const c = o.chroma ? o.chromaFftSize : 0;
    this.chromaFft = o.chroma ? new Fft(c) : null;
    this.chromaWindow = hann(c);
    this.chromaRe = new Float64Array(c);
    this.chromaIm = new Float64Array(c);
    this.chromaMag = new Float64Array(c / 2 + 1);

    const keep = (ms: number) => (ms <= 0 ? 0 : Math.exp(-1000 / (ms * fps)));
    this.attack = keep(o.attackMs);
    this.release = keep(o.releaseMs);
    this.gainRise = keep(50);
    this.gainFall = keep(o.autoGainReleaseMs);
    this.onsetFade = keep(o.onsetDecayMs);
    this.levelKeep = keep(FLUX_LEVEL_SECONDS * 1000);
    this.silenceLevel = Math.pow(10, o.silenceDb / 20);
    // Leaving silence takes 3 dB more than entering it, so a level on the line does not flicker.
    this.silenceExit = this.silenceLevel * Math.SQRT2;
    this.silenceHold = (o.silenceHoldMs / 1000) * fps;
    resetSignals(this.signals);
  }

  /**
   * Add samples, in chunks of any size. `onFrame` runs once per finished frame,
   * while `signals` and `rawEvents` hold that frame. Pass one channel for mono.
   * Samples that are not finite count as 0.
   */
  process(left: Float32Array, right: Float32Array | null | undefined, onFrame?: (analyser: SignalAnalyser) => void): void {
    const r = right ?? left;
    if (r.length !== left.length) {
      throw new RangeError("fancy-audio: left and right must have the same length.");
    }
    const { ringMask, options } = this;
    for (let i = 0; i < left.length; i++) {
      const a = left[i];
      const b = r[i];
      const at = this.written & ringMask;
      // One NaN would stay in every running average for good.
      this.left[at] = a > -1e4 && a < 1e4 ? a : 0;
      this.right[at] = b > -1e4 && b < 1e4 ? b : 0;
      this.written = (this.written + 1) & 0x3fffffff;
      if (++this.pending === options.hopSize) {
        this.pending = 0;
        this.samples += options.hopSize;
        this.analyseFrame();
        onFrame?.(this);
      }
    }
  }

  private emit(code: number, time: number, a: number, b: number): void {
    const at = this.eventCount * EVENT_STRIDE;
    this.rawEvents[at] = code;
    this.rawEvents[at + 1] = Math.max(0, time);
    this.rawEvents[at + 2] = a;
    this.rawEvents[at + 3] = b;
    this.eventCount++;
  }

  private analyseFrame(): void {
    const { signals, options: o, sampleRate } = this;
    this.eventCount = 0;
    this.frame++;
    const now = this.samples / sampleRate;
    signals[SIGNAL.TIME] = now;

    this.measureWaveform(now);
    const total = this.measureSpectrum();
    this.measureBands();
    this.measureOnsets(now, total);

    const tempo = this.tempo;
    signals[SIGNAL.TEMPO_BPM] = tempo.bpm;
    signals[SIGNAL.TEMPO_PHASE] = tempo.phase - Math.floor(tempo.phase);
    // A Float32 can round 0.99999999 up to 1.
    if (signals[SIGNAL.TEMPO_PHASE] >= 1) signals[SIGNAL.TEMPO_PHASE] = 0;
    signals[SIGNAL.TEMPO_CONFIDENCE] = tempo.confidence;
    signals[SIGNAL.TEMPO_ALTERNATE] = tempo.alternate;
    signals[SIGNAL.TEMPO_BEAT] *= this.onsetFade;
    if (tempo.beat) {
      signals[SIGNAL.TEMPO_BEAT] = 1;
      this.emit(BEAT, now - (tempo.beatAge * o.hopSize) / sampleRate, tempo.bpm, tempo.confidence);
    }

    if (this.chromaFft && this.frame % o.chromaInterval === 0) this.measureChroma(this.chromaFft);
  }

  private measureWaveform(now: number): void {
    const { signals, options: o, left, right, ringMask, window, re, im } = this;
    const n = o.fftSize;
    const start = this.written - n;
    let sumL = 0;
    let sumR = 0;
    let sumMid = 0;
    let sumSide = 0;
    let peak = 0;
    let crossings = 0;
    let sign = 0;
    for (let i = 0; i < n; i++) {
      const at = (start + i) & ringMask;
      const l = left[at];
      const r = right[at];
      sumL += l * l;
      sumR += r * r;
      const mid = 0.5 * (l + r);
      const side = 0.5 * (l - r);
      sumMid += mid * mid;
      sumSide += side * side;
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;
      const s = l > 0 ? 1 : l < 0 ? -1 : 0;
      if (s !== 0) {
        if (sign !== 0 && s !== sign) crossings++;
        sign = s;
      }
      // Both channels go through one complex FFT: left as the real part, right
      // as the imaginary part. Their powers separate again afterwards.
      re[i] = l * window[i];
      im[i] = r * window[i];
    }
    // The left channel can be empty while the right plays.
    if (sumL < sumR * 1e-6) {
      crossings = 0;
      sign = 0;
      for (let i = 0; i < n; i++) {
        const r = right[(start + i) & ringMask];
        const s = r > 0 ? 1 : r < 0 ? -1 : 0;
        if (s !== 0) {
          if (sign !== 0 && s !== sign) crossings++;
          sign = s;
        }
      }
    }

    const rms = Math.sqrt((sumL + sumR) / (2 * n));
    const rmsL = Math.sqrt(sumL / n);
    const rmsR = Math.sqrt(sumR / n);
    const mid = Math.sqrt(sumMid / n);
    const side = Math.sqrt(sumSide / n);
    signals[SIGNAL.LEVEL_RMS] = rms;
    signals[SIGNAL.LEVEL_PEAK] = peak;
    signals[SIGNAL.SPECTRUM_ZCR] = crossings / (n - 1);
    signals[SIGNAL.STEREO_BALANCE] = rmsL + rmsR > 1e-9 ? (rmsR - rmsL) / (rmsL + rmsR) : 0;
    signals[SIGNAL.STEREO_WIDTH] = mid + side > 1e-9 ? side / (mid + side) : 0;

    if (this.silent) {
      if (rms > this.silenceExit) {
        this.silent = false;
        this.quietFor = 0;
        this.emit(SILENCE_END, now, 0, 0);
      }
    } else if (rms < this.silenceLevel) {
      if (++this.quietFor > this.silenceHold) {
        this.silent = true;
        this.emit(SILENCE_START, now, 0, 0);
      }
    } else {
      this.quietFor = 0;
    }
    signals[SIGNAL.SILENCE] = this.silent ? 1 : 0;

    let gain = 1;
    if (o.autoGain) {
      // Hold the gain while input is quiet, so a pause does not turn the noise floor up.
      if (rms >= this.silenceLevel) {
        const k = rms > this.loudness ? this.gainRise : this.gainFall;
        this.loudness = k * this.loudness + (1 - k) * rms;
      }
      gain = this.loudness > 0 ? o.autoGainTarget / this.loudness : 1;
      gain = Math.max(1 / o.autoGainMax, Math.min(o.autoGainMax, gain));
    }
    signals[SIGNAL.LEVEL_GAIN] = gain;
    signals[SIGNAL.LEVEL_NORMALIZED] = Math.min(1, rms * gain);
  }

  /** Fills `power`, scaled so that a sine of amplitude 1 peaks at 1. Returns the summed magnitude. */
  private measureSpectrum(): number {
    const { signals, options: o, re, im, power, sampleRate } = this;
    const n = o.fftSize;
    this.fft.forward(re, im);
    const half = n / 2;
    const scale = 16 / (n * n) / 4;
    let total = 0;
    let weighted = 0;
    let energy = 0;
    power[0] = 0;
    for (let k = 1; k <= half; k++) {
      const m = n - k;
      // (|L|^2 + |R|^2) / 2 from the combined transform.
      const p = scale * (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]);
      power[k] = p;
      const magnitude = Math.sqrt(p);
      total += magnitude;
      weighted += k * magnitude;
      energy += p;
    }
    const binHz = sampleRate / n;
    const centroid = total > 1e-7 ? (weighted / total) * binHz : 0;
    signals[SIGNAL.SPECTRUM_CENTROID] = centroid;
    signals[SIGNAL.SPECTRUM_BRIGHTNESS] =
      this.silent || centroid <= LOWEST_AUDIBLE_HZ
        ? 0
        : Math.min(1, Math.log(centroid / LOWEST_AUDIBLE_HZ) / Math.log(HIGHEST_AUDIBLE_HZ / LOWEST_AUDIBLE_HZ));
    let rolloff = 0;
    if (energy > 1e-14) {
      const wanted = energy * o.rolloff;
      let sum = 0;
      for (let k = 1; k <= half; k++) {
        if (sum + power[k] >= wanted) {
          rolloff = (k - 0.5 + (wanted - sum) / power[k]) * binHz;
          break;
        }
        sum += power[k];
      }
    }
    signals[SIGNAL.SPECTRUM_ROLLOFF] = rolloff;
    return total;
  }

  private measureBands(): void {
    this.follow(this.bandMap, SIGNAL.BAND);
    this.follow(this.groupMap, SIGNAL.BAND_LOW);
  }

  /** Move the band signals from `first` on towards the level of each band of `map`. */
  private follow(map: BandMap, first: number): void {
    const { signals, options: o, power } = this;
    const gain = signals[SIGNAL.LEVEL_GAIN];
    for (let b = 0; b < map.count; b++) {
      // A Hann window spreads a sine over 1.5 bins of power.
      const amplitude = Math.sqrt(map.sum(power, b) / 1.5) * gain;
      let value: number;
      if (o.bandScale === "db") {
        value = amplitude > 1e-9 ? 1 - (20 * Math.log10(amplitude)) / o.minDb : 0;
      } else {
        value = amplitude;
      }
      value = value < 0 ? 0 : value > 1 ? 1 : value;
      const at = first + b;
      const k = value > signals[at] ? this.attack : this.release;
      signals[at] = k * signals[at] + (1 - k) * value;
    }
  }

  private measureOnsets(now: number, total: number): void {
    const { signals, options: o, power, rise, compressed, bandMap, groupMap } = this;
    const half = o.fftSize / 2;
    const slot = this.frame % (FLUX_DISTANCE + 1);
    const current = compressed[slot];
    const earlier = compressed[(slot + 1) % (FLUX_DISTANCE + 1)];

    // Flux is measured against the recent average level, so it does not depend on volume.
    const level = total / half;
    this.spectrumLevel = Math.max(this.levelKeep * this.spectrumLevel + (1 - this.levelKeep) * level, 1e-7);
    const scale = FLUX_COMPRESSION / Math.max(this.spectrumLevel, (this.silenceLevel * 2) / half);

    let flux = 0;
    let low = 0;
    let compressedTotal = 0;
    for (let k = 1; k <= half; k++) {
      const value = Math.log(1 + scale * Math.sqrt(power[k]));
      current[k] = value;
      compressedTotal += value;
      const d = value - earlier[k];
      rise[k] = d > 0 ? d : 0;
      if (d > 0) flux += d;
      if (k === this.lowBins) low = flux;
    }
    signals[SIGNAL.SPECTRUM_FLUX] = compressedTotal > 1e-9 ? flux / compressedTotal : 0;

    const audible = signals[SIGNAL.LEVEL_RMS] >= this.silenceLevel;
    const novelty = flux / half;
    // The peak was one frame ago.
    const time = now - (o.hopSize + o.fftSize * ATTACK_POSITION) / this.sampleRate;

    signals[SIGNAL.ONSET] *= this.onsetFade;
    const strength = this.fullPicker.push(novelty, audible);
    if (strength > 0) {
      signals[SIGNAL.ONSET] = 1;
      this.emit(ONSET, time, 0, strength);
    }
    for (let b = 0; b < o.bands; b++) {
      const at = SIGNAL.BAND_ONSET + b;
      signals[at] *= this.onsetFade;
      const s = this.bandPickers[b].push(bandMap.sum(rise, b) / bandMap.total[b], audible);
      if (s > 0) {
        signals[at] = 1;
        this.emit(BAND_ONSET, time, b, s);
      }
    }
    this.measureGroupRise();
    for (let g = 0; g < groupMap.count; g++) {
      const at = SIGNAL.ONSET_LOW + g;
      signals[at] *= this.onsetFade;
      const novel = groupMap.sum(rise, g) / groupMap.total[g];
      if (this.groupPickers[g].push(novel, audible && this.groupIsHit(g)) > 0) signals[at] = 1;
    }
    this.tempo.push(audible ? novelty : 0, audible ? low / this.lowBins : 0);
  }

  /** The picker judges the previous frame, so the rise is taken up to that one. */
  private measureGroupRise(): void {
    const { groupMap, groupLevels, groupRise, power, frame } = this;
    const depth = FLUX_DISTANCE + 2;
    const current = groupLevels[frame % depth];
    const previous = groupLevels[(frame - 1) % depth];
    const earlier = groupLevels[(frame + 1) % depth];
    for (let g = 0; g < groupMap.count; g++) {
      groupRise[g] = previous[g] - earlier[g];
      current[g] = Math.sqrt(groupMap.sum(power, g));
    }
  }

  /** Whether group `g` rose by itself, and not only by what another group spilled into it. */
  private groupIsHit(g: number): boolean {
    const { groupRise } = this;
    let spill = 0;
    for (let h = 0; h < groupRise.length; h++) spill = Math.max(spill, groupRise[h] * GROUP_SPILL[Math.abs(h - g)]);
    return groupRise[g] > spill;
  }

  private measureChroma(fft: Fft): void {
    const { signals, options: o, left, right, ringMask, chromaWindow, chromaRe, chromaIm, chromaMag, chromaBins } = this;
    const n = fft.size;
    const start = this.written - n;
    for (let i = 0; i < n; i++) {
      const at = (start + i) & ringMask;
      chromaRe[i] = left[at] * chromaWindow[i];
      chromaIm[i] = right[at] * chromaWindow[i];
    }
    fft.forward(chromaRe, chromaIm);
    const binHz = this.sampleRate / n;
    const first = Math.max(2, Math.floor(o.chromaMinFrequency / binHz));
    const last = Math.min(n / 2 - 2, Math.ceil(o.chromaMaxFrequency / binHz));
    let top = 0;
    for (let k = first - 1; k <= last + 1; k++) {
      const m = n - k;
      const p = chromaRe[k] * chromaRe[k] + chromaIm[k] * chromaIm[k] + chromaRe[m] * chromaRe[m] + chromaIm[m] * chromaIm[m];
      chromaMag[k] = Math.sqrt(p);
      if (chromaMag[k] > top) top = chromaMag[k];
    }
    chromaBins.fill(0);
    let loudest = 0;
    if (!this.silent && top > 0) {
      for (let k = first; k <= last; k++) {
        const b = chromaMag[k];
        // Only spectral peaks count, and only those within 40 dB of the strongest.
        if (b < top * 0.01 || b <= chromaMag[k - 1] || b < chromaMag[k + 1]) continue;
        const la = Math.log(chromaMag[k - 1] + 1e-12);
        const lb = Math.log(b);
        const lc = Math.log(chromaMag[k + 1] + 1e-12);
        const bend = la - 2 * lb + lc;
        const hz = (k + (bend < 0 ? (0.5 * (la - lc)) / bend : 0)) * binHz;
        if (hz < o.chromaMinFrequency || hz > o.chromaMaxFrequency) continue;
        const pitch = 69 + 12 * Math.log2(hz / o.tuningHz);
        const nearest = Math.round(pitch);
        const value = (chromaBins[((nearest % 12) + 12) % 12] += b);
        if (value > loudest) loudest = value;
      }
    }
    for (let i = 0; i < 12; i++) signals[SIGNAL.CHROMA + i] = loudest > 0 ? chromaBins[i] / loudest : 0;
  }
}
