/**
 * Picks peaks out of one novelty curve (spectral flux of a band or of the whole
 * spectrum), one value per frame. A peak must be a local maximum, so an onset is
 * reported one frame after it happens.
 */
export class PeakPicker {
  private mean = 0;
  private deviation = 0;
  private previous = 0;
  private beforePrevious = 0;
  private sinceLast = 1e9;
  private above = 0;
  private readonly keep: number;

  constructor(
    framesPerSecond: number,
    private readonly threshold: number,
    private readonly minIntervalFrames: number,
    private readonly floor: number,
    /** Frames one attack can keep the curve high: how many windows contain it. */
    private readonly longestHit: number,
    memorySeconds = 0.5,
  ) {
    this.keep = Math.exp(-1 / (memorySeconds * framesPerSecond));
  }

  /** Feed one value. Returns the strength (above 0) when the PREVIOUS frame was an onset, else 0. */
  push(value: number, enabled: boolean): number {
    const candidate = this.previous;
    const limit = this.mean + this.threshold * this.deviation + this.floor;
    this.sinceLast++;
    let strength = 0;
    if (
      enabled &&
      candidate > limit &&
      candidate >= this.beforePrevious &&
      candidate > value &&
      this.sinceLast >= this.minIntervalFrames
    ) {
      strength = candidate;
      this.sinceLast = 0;
    }
    // The candidate joins the statistics only after it was judged, and a very
    // high one is clipped, so one hit does not hide the next. A curve that STAYS
    // high is not a hit: noise has started, and the statistics catch up quickly.
    this.above = candidate > limit ? this.above + 1 : 0;
    const settled = this.above <= this.longestHit;
    const keep = settled ? this.keep : 0.7;
    const clipped = settled ? Math.min(candidate, limit) : candidate;
    this.mean = keep * this.mean + (1 - keep) * clipped;
    this.deviation = keep * this.deviation + (1 - keep) * Math.abs(clipped - this.mean);
    this.beforePrevious = candidate;
    this.previous = value;
    return strength;
  }
}
