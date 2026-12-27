import type { QualityFeedback } from '@dc/analysis';

/** Keys under `enrollment:quality.state.*`. */
export type QualityStateKey = 'waiting' | 'tooQuiet' | 'noisy' | 'ok' | 'done';

export type QualityView = {
  /** headline chip: what the person should know right now */
  state: QualityStateKey;
  /** Mantine colour of the chip (text always accompanies it; colour is never the only signal) */
  color: 'gray' | 'yellow' | 'orange' | 'green';
  /** the input clipped (too loud) — shown as an extra chip next to the state */
  clipping: boolean;
  /** 0..1 progress towards the clean-speech target (drives the ring) */
  fraction: number;
  /** whole seconds of clean speech collected / needed (for the ring's text) */
  seconds: number;
  targetSeconds: number;
};

const COLORS: Record<QualityStateKey, QualityView['color']> = {
  waiting: 'gray',
  tooQuiet: 'yellow',
  noisy: 'orange',
  ok: 'green',
  done: 'green',
};

/** Maps the tracker's feedback to what the round screen shows (state chip, ring fraction). */
export function qualityView(fb: QualityFeedback): QualityView {
  const target = Math.max(1, fb.targetMs);
  const state: QualityStateKey = fb.done ? 'done' : fb.state;
  return {
    state,
    color: COLORS[state],
    clipping: fb.clipping,
    fraction: Math.min(1, Math.max(0, fb.cleanMs / target)),
    seconds: Math.min(Math.floor(fb.cleanMs / 1000), Math.ceil(target / 1000)),
    targetSeconds: Math.ceil(target / 1000),
  };
}

/** The level meter's 0..1 fill for a dBFS reading (−60 dBFS = empty, 0 dBFS = full). */
export function levelFraction(db: number): number {
  return Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0;
}
