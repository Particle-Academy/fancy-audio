/**
 * Tempo, beat phase and confidence from an onset-strength curve.
 *
 * An autocorrelation with exponential forgetting is updated on every frame, so
 * the cost is even: there is no periodic burst on the audio thread. A tempo is
 * scored by how well one, two, three and four of its beats line up. A clock then
 * runs at that tempo and is pulled gently towards the measured beat positions.
 */
export interface TempoSettings {
  framesPerSecond: number;
  minBpm: number;
  maxBpm: number;
  preferredBpm: number;
  memorySeconds: number;
  beatConfidence: number;
  /** Frames between an attack in the audio and its peak in the onset curve. */
  latencyFrames: number;
}

const BEATS_COMPARED = 4;
const GRID_STEP = 0.0025;
const UPDATE_EVERY = 4;
const PHASE_BEATS = 8;
/** Width of the preference around preferredBpm, in octaves. Wide: it only settles near-ties. */
const PREFERENCE_OCTAVES = 1;
/** A new tempo must beat the current one by this factor. */
const STICKINESS = 1.03;
/** The curve has unit energy when it carries real attacks. Far below that, it is rounding noise in a steady sound. */
const MIN_VARIANCE = 0.02;
const CLOCK_PULL = 0.25;
/** Share of the bass in the onset curve. It settles which octave, and which of two offbeats, is the beat. */
const LOW_WEIGHT = 0.5;
/** Largest value of a normalised curve, so the first attack after silence does not outweigh all that follow. */
const CURVE_CAP = 4;
/** Comb values that map to confidence 0 and 1. */
const CONFIDENCE_LOW = 0.15;
const CONFIDENCE_HIGH = 0.55;

/** Removes the slow floor of a novelty curve, smooths it over three frames and scales it to unit energy. */
class Curve {
  private mean = 0;
  private x1 = 0;
  private x2 = 0;
  private energy = 0;
  private weight = 1;
  private readonly meanKeep: number;

  constructor(
    framesPerSecond: number,
    private readonly keep: number,
    private readonly floor: number,
  ) {
    this.meanKeep = Math.exp(-1 / (0.5 * framesPerSecond));
  }

  push(value: number): number {
    this.mean = this.meanKeep * this.mean + (1 - this.meanKeep) * value;
    const x0 = Math.max(0, value - this.mean);
    // Smoothing lets a peak between two frames still line up with itself a beat later.
    const y = 0.25 * x0 + 0.5 * this.x1 + 0.25 * this.x2;
    this.x2 = this.x1;
    this.x1 = x0;
    this.energy = this.keep * this.energy + y * y + 1e-30;
    this.weight = this.keep * this.weight + 1;
    return Math.min(CURVE_CAP, y / (Math.sqrt(this.energy / this.weight) + this.floor));
  }
}

export class TempoTracker {
  bpm = 0;
  confidence = 0;
  /** 0 at a beat, rising to 1 just before the next. */
  phase = 0;
  /** True on the frame in which a beat falls. */
  beat = false;
  /** Frames between that beat and the end of this frame. */
  beatAge = 0;

  private readonly full: Curve;
  private readonly bass: Curve;
  private readonly history: Float64Array;
  private readonly mask: number;
  private readonly minLag: number;
  private readonly maxLag: number;
  private readonly correlation: Float64Array;
  private readonly rho: Float64Array;
  private readonly periods: Float64Array;
  private readonly preference: Float64Array;
  private readonly keep: number;
  private frame = 0;
  private weight = 0;
  private sum = 0;
  private energy = 0;
  private period = 0;
  private sinceBeat = 1e9;
  private sinceEvidence = 1e9;

  constructor(private readonly settings: TempoSettings) {
    const { framesPerSecond: fps, minBpm, maxBpm, preferredBpm } = settings;
    const longest = (60 / minBpm) * fps;
    const shortest = (60 / maxBpm) * fps;
    this.minLag = Math.max(1, Math.floor(shortest) - 2);
    this.maxLag = Math.ceil(longest * BEATS_COMPARED) + 3;
    let size = 2;
    while (size < Math.max(this.maxLag, longest * PHASE_BEATS) + 4) size <<= 1;
    this.history = new Float64Array(size);
    this.mask = size - 1;
    this.correlation = new Float64Array(this.maxLag + 1);
    this.rho = new Float64Array(this.maxLag + 1);
    const count = Math.floor(Math.log(maxBpm / minBpm) / GRID_STEP) + 1;
    this.periods = new Float64Array(count);
    this.preference = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const bpm = minBpm * Math.exp(i * GRID_STEP);
      this.periods[i] = (60 / bpm) * fps;
      this.preference[i] = this.prefer(bpm, preferredBpm);
    }
    this.keep = Math.exp(-1 / (settings.memorySeconds * fps));
    this.full = new Curve(fps, this.keep, 3e-4);
    this.bass = new Curve(fps, this.keep, 3e-3);
  }

  private prefer(bpm: number, preferred: number): number {
    const octaves = Math.log2(bpm / preferred) / PREFERENCE_OCTAVES;
    return Math.exp(-0.5 * octaves * octaves);
  }

  private rhoAt(lag: number): number {
    if (lag >= this.maxLag) return 0;
    const i = Math.floor(lag);
    const f = lag - i;
    return this.rho[i] * (1 - f) + this.rho[i + 1] * f;
  }

  private comb(period: number): number {
    let total = 0;
    for (let m = 1; m <= BEATS_COMPARED; m++) total += this.rhoAt(period * m);
    return total / BEATS_COMPARED;
  }

  private historyAt(age: number): number {
    const i = Math.floor(age);
    const f = age - i;
    const { history, mask, frame } = this;
    return history[(frame - i) & mask] * (1 - f) + history[(frame - i - 1) & mask] * f;
  }

  /**
   * Add one frame. `low` is the same measure for bass only: between two equally
   * good beat positions, the one with the bass drum on it is the beat.
   */
  push(novelty: number, low: number): void {
    const y = this.full.push(novelty) + LOW_WEIGHT * this.bass.push(low);

    this.frame = (this.frame + 1) | 0;
    const { history, mask, frame, keep, correlation, minLag, maxLag } = this;
    history[frame & mask] = y;
    for (let lag = minLag; lag <= maxLag; lag++) {
      // The tiny constant keeps decayed values out of the slow denormal range.
      correlation[lag] = keep * correlation[lag] + y * history[(frame - lag) & mask] + 1e-30;
    }
    this.weight = keep * this.weight + 1;
    this.sum = keep * this.sum + y;
    this.energy = keep * this.energy + y * y + 1e-30;

    if (y > Math.sqrt(this.energy / this.weight) && y > 1e-6) this.sinceEvidence = 0;
    else this.sinceEvidence++;

    if (frame % UPDATE_EVERY === 0) this.estimate();
    this.advance();
  }

  private estimate(): void {
    const mean = this.sum / this.weight;
    const variance = this.energy / this.weight - mean * mean;
    if (!(variance > MIN_VARIANCE)) {
      this.confidence = 0;
      return;
    }
    const { rho, correlation, weight, minLag, maxLag } = this;
    const meanSquare = mean * mean;
    for (let lag = minLag; lag <= maxLag; lag++) {
      rho[lag] = (correlation[lag] / weight - meanSquare) / variance;
    }

    let best = 0;
    let bestScore = 0;
    for (let i = 0; i < this.periods.length; i++) {
      const score = this.comb(this.periods[i]) * this.preference[i];
      if (score > bestScore) {
        bestScore = score;
        best = this.periods[i];
      }
    }
    if (best === 0) {
      this.confidence = 0;
      return;
    }
    const fps = this.settings.framesPerSecond;
    if (this.period > 0 && Math.abs(best / this.period - 1) > 0.04) {
      const current = this.comb(this.period) * this.prefer((60 * fps) / this.period, this.settings.preferredBpm);
      if (bestScore < current * STICKINESS) best = this.period;
    }
    this.period = this.refine(best);
    this.bpm = (60 * fps) / this.period;

    const fit = (this.comb(this.period) - CONFIDENCE_LOW) / (CONFIDENCE_HIGH - CONFIDENCE_LOW);
    // Two beats without any attack is normal; after that the tempo is a memory.
    const stale = this.sinceEvidence / this.period - 2.5;
    const recency = stale <= 0 ? 1 : Math.max(0, 1 - stale / 2);
    this.confidence = Math.max(0, Math.min(1, fit)) * recency;

    this.pullClock();
  }

  /** Read the period off the furthest multiple that still has a clear peak: an error there is divided by the multiple. */
  private refine(period: number): number {
    const { rho } = this;
    const reference = this.rhoAt(period);
    for (let m = BEATS_COMPARED; m >= 1; m--) {
      const centre = Math.round(period * m);
      const reach = Math.max(2, Math.round(period * m * 0.015));
      let peak = -1;
      let top = 0;
      for (let lag = Math.max(this.minLag + 1, centre - reach); lag <= Math.min(this.maxLag - 1, centre + reach); lag++) {
        if (rho[lag] > top && rho[lag] >= rho[lag - 1] && rho[lag] >= rho[lag + 1]) {
          top = rho[lag];
          peak = lag;
        }
      }
      if (peak < 0 || top < 0.6 * reference) continue;
      const a = rho[peak - 1];
      const c = rho[peak + 1];
      const bend = a - 2 * top + c;
      const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / bend)) : 0;
      return (peak + shift) / m;
    }
    return period;
  }

  private pullClock(): void {
    const period = this.period;
    const count = Math.max(1, Math.floor(period));
    let bestAge = 0;
    let best = -1;
    for (let age = 0; age < count; age++) {
      const value = this.beatEvidence(age);
      if (value > best) {
        best = value;
        bestAge = age;
      }
    }
    if (best <= 0) return;
    const a = this.beatEvidence(bestAge > 0 ? bestAge - 1 : bestAge - 1 + period);
    const c = this.beatEvidence(bestAge + 1);
    const bend = a - 2 * best + c;
    const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / bend)) : 0;
    // The three-frame smoothing delays the curve by one frame, and `advance` is
    // about to move the clock by one frame: the two cancel.
    const age = bestAge + shift + this.settings.latencyFrames;
    let error = age / period - this.phase;
    error -= Math.round(error);
    this.phase += error * CLOCK_PULL;
  }

  private beatEvidence(age: number): number {
    let total = 0;
    let weight = 1;
    for (let j = 0; j < PHASE_BEATS; j++) {
      total += weight * this.historyAt(age + j * this.period);
      weight *= 0.85;
    }
    return total;
  }

  private advance(): void {
    this.beat = false;
    this.sinceBeat++;
    if (this.period <= 0) return;
    this.phase += 1 / this.period;
    if (this.phase < 0) this.phase += 1;
    if (this.phase >= 1) {
      this.phase -= Math.floor(this.phase);
      const age = this.phase * this.period;
      if (this.confidence >= this.settings.beatConfidence && this.confidence > 0 && this.sinceBeat > this.period * 0.5) {
        this.beat = true;
        this.beatAge = age;
        this.sinceBeat = 0;
      }
    }
  }
}
