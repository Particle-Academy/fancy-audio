/** Opposite moves smaller than this part of the output's range, and never larger than this, are not counted as a change. */
const TOLERANCE = 0.01;

/**
 * Limits how often a value may turn around. It may move on in the same direction
 * as fast as it likes; a turn is a change, and in any one second only `limit` of
 * them get through. A turn that is too early waits, holding the value still.
 */
export class FlashLimiter {
  value = 0;
  private direction = 0;
  private extreme = 0;
  private started = false;
  /** Times of the last `limit` changes, as a ring. */
  private readonly changes: Float64Array;
  private next = 0;

  constructor(limit: number) {
    this.changes = new Float64Array(limit).fill(-Infinity);
  }

  /** `now` in seconds, never going back. */
  push(target: number, span: number, now: number): number {
    if (!this.started) {
      this.started = true;
      this.value = this.extreme = target;
      return target;
    }
    const away = target - this.extreme;
    if (this.direction !== 0 && away * this.direction >= 0) {
      this.extreme = this.value = target;
    } else if (Math.abs(away) <= Math.min(1, span) * TOLERANCE) {
      this.value = target;
    } else if (now - this.changes[this.next] > 1) {
      // The oldest of the last `limit` changes is more than a second ago.
      this.changes[this.next] = now;
      this.next = (this.next + 1) % this.changes.length;
      this.direction = Math.sign(away);
      this.extreme = this.value = target;
    }
    return this.value;
  }
}
