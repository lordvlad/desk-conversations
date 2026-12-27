import type { SpeechRegion } from '../speakers/contracts';

export type RegionConfig = {
  /** speech turns on at p ≥ onThreshold … */
  onThreshold: number;
  /** … and off again at p ≤ offThreshold (hysteresis) */
  offThreshold: number;
  /** a region needs this much accumulated speech before it is reported */
  minSpeechMs: number;
  /** a region closes after this much continuous non-speech; shorter gaps are merged */
  closeSilenceMs: number;
  /** duration of one VAD frame */
  frameMs: number;
};

/**
 * `closeSilenceMs` is deliberately short: the gap between two people taking turns is 0.2–0.6 s, and an embedding window
 * never leaves its region, so a region that bridges a speaker change gives mixed-voice windows that the fusion engine
 * cannot tell apart from a real voice (measured on the P3 eval set: ≥ 2-window turns 100 % right either way, but with a
 * 500 ms bridge the short turns that follow another speaker came out confidently wrong; docs/speaker-eval.md).
 */
export const DEFAULT_REGION_CONFIG: RegionConfig = {
  onThreshold: 0.5,
  offThreshold: 0.35,
  minSpeechMs: 250,
  closeSilenceMs: 150,
  frameMs: 32,
};

/** Schmitt trigger over speech probabilities. */
export class SpeechGate {
  private on = false;
  constructor(
    private readonly onThreshold = DEFAULT_REGION_CONFIG.onThreshold,
    private readonly offThreshold = DEFAULT_REGION_CONFIG.offThreshold,
  ) {}

  update(p: number): boolean {
    if (this.on) {
      if (p <= this.offThreshold) this.on = false;
    } else if (p >= this.onThreshold) {
      this.on = true;
    }
    return this.on;
  }

  get speech(): boolean {
    return this.on;
  }

  reset(): void {
    this.on = false;
  }
}

/**
 * Turns the per-frame speech probabilities of ONE source into {@link SpeechRegion}s.
 *
 * A candidate starts at the first speech frame; once `minSpeechMs` of speech accumulated it is reported as an open
 * region (`t0` = start of its first speech frame). Silence shorter than `closeSilenceMs` is bridged; the region closes
 * when the silence reaches `closeSilenceMs` and ends at the end of its last speech frame. A candidate that never
 * reaches `minSpeechMs` before the silence limit is dropped silently. Events: one snapshot on open and one on close
 * (`t1` of an open region is only final on the close event; `current()` gives the live view). Ids start at 1.
 */
export class RegionTracker {
  private readonly cfg: RegionConfig;
  private readonly gate: SpeechGate;
  private nextId = 1;
  private cand: { t0: number; end: number; speechMs: number } | undefined;
  private open: SpeechRegion | undefined;
  private silenceMs = 0;

  constructor(
    private readonly sourceId: string,
    cfg: Partial<RegionConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_REGION_CONFIG, ...cfg };
    this.gate = new SpeechGate(this.cfg.onThreshold, this.cfg.offThreshold);
  }

  /** `t` = audio ms of the frame start. Returns the hysteresis-smoothed speech flag and the region events it caused. */
  push(t: number, p: number): { speech: boolean; events: SpeechRegion[] } {
    const { frameMs, minSpeechMs, closeSilenceMs } = this.cfg;
    const speech = this.gate.update(p);
    const events: SpeechRegion[] = [];
    if (speech) {
      this.silenceMs = 0;
      const end = t + frameMs;
      if (this.open) {
        this.open.t1 = end;
      } else {
        this.cand ??= { t0: t, end, speechMs: 0 };
        this.cand.end = end;
        this.cand.speechMs += frameMs;
        if (this.cand.speechMs >= minSpeechMs) {
          this.open = { id: this.nextId++, sourceId: this.sourceId, t0: this.cand.t0, t1: end, open: true };
          this.cand = undefined;
          events.push({ ...this.open });
        }
      }
    } else if (this.open || this.cand) {
      this.silenceMs += frameMs;
      if (this.silenceMs >= closeSilenceMs) {
        const closed = this.closeNow();
        if (closed) events.push(closed);
      }
    }
    return { speech, events };
  }

  /** end of stream / discontinuity: closes an open region now (a sub-threshold candidate is dropped) */
  flush(): SpeechRegion[] {
    const closed = this.closeNow();
    this.gate.reset();
    return closed ? [closed] : [];
  }

  /** live snapshot of the open region (growing `t1`), if any */
  current(): SpeechRegion | undefined {
    return this.open ? { ...this.open } : undefined;
  }

  private closeNow(): SpeechRegion | undefined {
    this.cand = undefined;
    this.silenceMs = 0;
    const region = this.open;
    this.open = undefined;
    if (!region) return undefined;
    region.open = false;
    return { ...region };
  }
}
