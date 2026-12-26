import { categoryDef, scoreCategories, SOUND_CATEGORIES, type SoundCategoryId, type SoundSettings } from './categories';

export type SoundWindow = {
  sourceId: string;
  /** ms since session start at the END of the analysed window */
  endMs: number;
  /** length of the analysed window, ms */
  durationMs: number;
  /** YAMNet scores for the window (521 values) */
  scores: ArrayLike<number>;
  /** RMS of the window's samples, 0..1 */
  rms: number;
};

export type SoundEventUpdate = {
  /** `start`: a new event begins (create the chip, alert). `end`: it is over (final t1 / peak confidence) */
  type: 'start' | 'end';
  /** stable per event; the same id is used for `start` and `end` */
  eventId: string;
  category: SoundCategoryId;
  /** category-specific sub-label id (e.g. `knock`), when the strongest class has one */
  sub?: string;
  /** peak score so far, 0..1 */
  confidence: number;
  sourceId: string;
  t0: number;
  t1: number;
  urgent: boolean;
};

/** An active event stays alive while the score is at least this fraction of the threshold (hysteresis). */
const RELEASE_RATIO = 0.7;

type Active = {
  eventId: string;
  sourceId: string;
  t0: number;
  lastAboveMs: number;
  peak: number;
  sub?: string;
  /** t1 already reported */
  reportedT1: number;
};

type Pending = { count: number; firstStartMs: number; peak: number; sub?: string; sourceId: string };

/**
 * Turns the stream of per-window scores into discrete events: per category a state machine
 *   idle → (score ≥ threshold for `confirmWindows` windows) → active → (no score ≥ threshold×0.7 for `holdMs`) → idle.
 * While a category is active, detections from ANY source extend it (several phones hearing one doorbell give one
 * chip). Disabled categories never start events. Time is the `endMs` of the windows, so the tracker is deterministic.
 */
export class SoundEventTracker {
  private active = new Map<SoundCategoryId, Active>();
  private pending = new Map<SoundCategoryId, Pending>();
  private seq = 0;

  constructor(
    private getSettings: () => SoundSettings,
    private newEventId: (seq: number) => string = (n) => `snd-${n}`,
  ) {}

  push(w: SoundWindow): SoundEventUpdate[] {
    const settings = this.getSettings();
    const updates: SoundEventUpdate[] = [];
    const scored = scoreCategories(w.scores, w.rms);
    const startMs = Math.max(0, w.endMs - w.durationMs);

    for (const def of SOUND_CATEGORIES) {
      const cfg = settings[def.id];
      const { score, classIndex } = scored[def.id];
      const act = this.active.get(def.id);
      const sub = def.sub?.[classIndex];

      if (!cfg.enabled) {
        // turning a category off ends its running event immediately
        if (act) updates.push(this.end(def.id, act, w.endMs));
        this.pending.delete(def.id);
        continue;
      }

      if (act) {
        if (score >= cfg.threshold * RELEASE_RATIO) {
          act.lastAboveMs = w.endMs;
          if (score > act.peak) {
            act.peak = score;
            if (sub) act.sub = sub;
          }
        }
        continue;
      }

      if (score >= cfg.threshold) {
        const p = this.pending.get(def.id) ?? { count: 0, firstStartMs: startMs, peak: 0, sourceId: w.sourceId };
        p.count += 1;
        if (score > p.peak) {
          p.peak = score;
          p.sub = sub;
          p.sourceId = w.sourceId;
        }
        this.pending.set(def.id, p);
        if (p.count >= def.confirmWindows) {
          this.pending.delete(def.id);
          const eventId = this.newEventId(++this.seq);
          this.active.set(def.id, {
            eventId,
            sourceId: p.sourceId,
            t0: p.firstStartMs,
            lastAboveMs: w.endMs,
            peak: p.peak,
            sub: p.sub,
            reportedT1: w.endMs,
          });
          updates.push({
            type: 'start',
            eventId,
            category: def.id,
            sub: p.sub,
            confidence: p.peak,
            sourceId: p.sourceId,
            t0: p.firstStartMs,
            t1: w.endMs,
            urgent: def.urgent,
          });
        }
      } else {
        this.pending.delete(def.id);
      }
    }

    // end events whose hold time ran out
    updates.push(...this.expire(w.endMs, settings));
    return updates;
  }

  /** Ends events that have been quiet for longer than their hold time (call from a timer when audio stops). */
  flush(nowMs: number): SoundEventUpdate[] {
    return this.expire(nowMs, this.getSettings());
  }

  /** Ends every running event (session stop / pause). */
  endAll(nowMs: number): SoundEventUpdate[] {
    const out: SoundEventUpdate[] = [];
    for (const [id, act] of [...this.active]) out.push(this.end(id, act, nowMs));
    this.pending.clear();
    return out;
  }

  private expire(nowMs: number, settings: SoundSettings): SoundEventUpdate[] {
    const out: SoundEventUpdate[] = [];
    for (const [id, act] of [...this.active]) {
      if (nowMs - act.lastAboveMs >= settings[id].holdMs) out.push(this.end(id, act, act.lastAboveMs));
    }
    return out;
  }

  private end(id: SoundCategoryId, act: Active, t1: number): SoundEventUpdate {
    this.active.delete(id);
    return {
      type: 'end',
      eventId: act.eventId,
      category: id,
      sub: act.sub,
      confidence: act.peak,
      sourceId: act.sourceId,
      t0: act.t0,
      t1: Math.max(t1, act.t0),
      urgent: categoryDef(id).urgent,
    };
  }
}
