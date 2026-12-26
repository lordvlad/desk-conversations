/**
 * Debounce for "your name was called": interim results are re-sent many times while a sentence grows, then replaced
 * by the final text, so the same spoken mention is seen again and again. A mention alerts once:
 *  - per segment, an alert fires only when the number of mentions exceeds the highest count seen so far (a flickering
 *    interim — match, no match, match — or the final repeating the interim never re-alerts; a second "Anna, Anna!" is
 *    still the same call because of the cooldown);
 *  - across segments (several sources hearing the same call, engine restarts that re-key a segment) a cooldown applies.
 */
export type MentionTrackerOptions = {
  /** minimum time between two alerts, ms (default 4000) */
  cooldownMs?: number;
  /** segments remembered before the oldest are dropped (default 200) */
  maxSegments?: number;
};

export class MentionTracker {
  private seen = new Map<string, number>();
  private lastAlertAt = Number.NEGATIVE_INFINITY;
  private readonly cooldownMs: number;
  private readonly maxSegments: number;

  constructor(opts: MentionTrackerOptions = {}) {
    this.cooldownMs = opts.cooldownMs ?? 4000;
    this.maxSegments = opts.maxSegments ?? 200;
  }

  /** `count` = current number of mentions in the segment's text; returns whether to alert now. */
  update(segmentId: string, count: number, now: number): boolean {
    const prev = this.seen.get(segmentId) ?? 0;
    if (count <= prev) return false;
    this.seen.delete(segmentId);
    this.seen.set(segmentId, count);
    if (this.seen.size > this.maxSegments) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    if (now - this.lastAlertAt < this.cooldownMs) return false;
    this.lastAlertAt = now;
    return true;
  }

  reset(): void {
    this.seen.clear();
    this.lastAlertAt = Number.NEGATIVE_INFINITY;
  }
}
