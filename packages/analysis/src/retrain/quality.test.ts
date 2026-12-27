import { describe, expect, test } from 'bun:test';
import type { EmbeddingWindow, VoiceFrame } from '../speakers/contracts';
import { QualityTracker, QUALITY_TARGET_MS } from './quality';

const FRAME = 32;
const db = (d: number): number => 10 ** (d / 20);

/** feeds `count` frames starting at frame index `from`; returns the next index */
function frames(q: QualityTracker, from: number, count: number, speech: boolean, rms: number): number {
  for (let i = from; i < from + count; i++) {
    const f: VoiceFrame = { t: i * FRAME, speech, p: speech ? 0.95 : 0.02, rms };
    q.feedFrame(f);
  }
  return from + count;
}

const win = (t0: number, o: Partial<EmbeddingWindow> = {}): EmbeddingWindow => ({
  id: `w${t0}`,
  sourceId: 'mic',
  regionId: 1,
  t0,
  t1: t0 + 1500,
  emb: new Float32Array(4),
  rms: 0.05,
  speechRatio: 0.95,
  short: false,
  ...o,
});

/** a well-recorded stream: noise floor −60 dBFS, speech −25 dBFS */
function goodStream(q: QualityTracker): number {
  let i = frames(q, 0, 20, false, db(-60));
  i = frames(q, i, 60, true, db(-25));
  return i;
}

describe('QualityTracker states', () => {
  test('waiting until speech is heard', () => {
    const q = new QualityTracker();
    expect(q.feedback()).toMatchObject({ state: 'waiting', cleanMs: 0, targetMs: QUALITY_TARGET_MS, done: false, clipping: false });
    frames(q, 0, 30, false, db(-60));
    const fb = q.feedback();
    expect(fb.state).toBe('waiting');
    expect(fb.speechDb).toBeUndefined();
    expect(fb.noiseDb).toBeCloseTo(-60, 1);
  });

  test('ok for clear speech over a quiet floor, reporting dBFS', () => {
    const q = new QualityTracker();
    goodStream(q);
    const fb = q.feedback();
    expect(fb.state).toBe('ok');
    expect(fb.speechDb).toBeCloseTo(-25, 1);
    expect(fb.noiseDb).toBeCloseTo(-60, 1);
    expect(fb.clipping).toBe(false);
  });

  test('tooQuiet below −42 dBFS (and −41 is fine)', () => {
    const quiet = new QualityTracker();
    let i = frames(quiet, 0, 20, false, db(-70));
    frames(quiet, i, 60, true, db(-43));
    expect(quiet.feedback().state).toBe('tooQuiet');

    const fine = new QualityTracker();
    i = frames(fine, 0, 20, false, db(-70));
    frames(fine, i, 60, true, db(-41));
    expect(fine.feedback().state).toBe('ok');
  });

  test('noisy when the floor is above −38 dBFS', () => {
    const q = new QualityTracker();
    const i = frames(q, 0, 20, false, db(-36));
    frames(q, i, 60, true, db(-10));
    expect(q.feedback().state).toBe('noisy');
  });

  test('noisy when speech − noise < 15 dB even with a low absolute floor', () => {
    const q = new QualityTracker();
    const i = frames(q, 0, 20, false, db(-50));
    frames(q, i, 60, true, db(-37)); // 13 dB over the floor, loud enough
    const fb = q.feedback();
    expect(fb.state).toBe('noisy');
    const ok = new QualityTracker();
    const j = frames(ok, 0, 20, false, db(-50));
    frames(ok, j, 60, true, db(-34)); // 16 dB
    expect(ok.feedback().state).toBe('ok');
  });

  test('the noise floor is the 10th percentile, so short bursts in the pauses do not make it noisy', () => {
    const q = new QualityTracker();
    let i = 0;
    for (let k = 0; k < 4; k++) {
      i = frames(q, i, 8, false, db(-60));
      i = frames(q, i, 2, false, db(-20)); // a click
    }
    frames(q, i, 60, true, db(-25));
    const fb = q.feedback();
    expect(fb.noiseDb).toBeCloseTo(-60, 1);
    expect(fb.state).toBe('ok');
  });

  test('speech level is smoothed: a single loud frame does not flip the state', () => {
    const q = new QualityTracker();
    let i = frames(q, 0, 20, false, db(-70));
    i = frames(q, i, 100, true, db(-50)); // tooQuiet
    expect(q.feedback().state).toBe('tooQuiet');
    frames(q, i, 1, true, db(-26));
    expect(q.feedback().state).toBe('tooQuiet');
  });

  test('clipping while a frame above 0.9 rms was seen in the last second', () => {
    const q = new QualityTracker();
    let i = goodStream(q);
    i = frames(q, i, 1, true, 0.95);
    expect(q.feedback().clipping).toBe(true);
    i = frames(q, i, 20, true, db(-25)); // 0.64 s later
    expect(q.feedback().clipping).toBe(true);
    frames(q, i, 20, true, db(-25)); // > 1 s later
    expect(q.feedback().clipping).toBe(false);
  });

  test('reset returns to waiting', () => {
    const q = new QualityTracker();
    goodStream(q);
    q.feedWindow(win(0));
    q.reset();
    expect(q.feedback()).toEqual({ state: 'waiting', cleanMs: 0, targetMs: 6000, done: false, clipping: false });
    q.feedWindow(win(0));
    expect(q.feedback().cleanMs).toBe(0);
  });
});

describe('QualityTracker clean speech', () => {
  test('the first clean window counts fully, overlapping ones only their new hop; done at 6 s', () => {
    const q = new QualityTracker();
    goodStream(q);
    expect(q.feedWindow(win(0)).cleanMs).toBe(1500);
    expect(q.feedWindow(win(750)).cleanMs).toBe(2250);
    expect(q.feedWindow(win(1500)).cleanMs).toBe(3000);
    expect(q.feedWindow(win(2250)).cleanMs).toBe(3750);
    expect(q.feedWindow(win(3000)).cleanMs).toBe(4500);
    const almost = q.feedWindow(win(3750));
    expect(almost).toMatchObject({ cleanMs: 5250, done: false });
    const fin = q.feedWindow(win(4500));
    expect(fin).toMatchObject({ cleanMs: 6000, done: true, state: 'ok' });
    expect(q.feedback().done).toBe(true);
  });

  test('windows that do not qualify count nothing and do not advance the covered range', () => {
    const q = new QualityTracker();
    goodStream(q);
    expect(q.feedWindow(win(0, { speechRatio: 0.79 })).cleanMs).toBe(0);
    expect(q.feedWindow(win(750, { short: true, t1: 1250 })).cleanMs).toBe(0);
    expect(q.feedWindow(win(1500)).cleanMs).toBe(1500);
    // a non-clean window in between: the next clean one counts from the end of the last counted audio
    expect(q.feedWindow(win(2250, { speechRatio: 0.5 })).cleanMs).toBe(1500);
    expect(q.feedWindow(win(3000)).cleanMs).toBe(3000);
  });

  test('a speechRatio of exactly 0.8 is clean; a gap between windows counts the full new window', () => {
    const q = new QualityTracker();
    goodStream(q);
    expect(q.feedWindow(win(0, { speechRatio: 0.8 })).cleanMs).toBe(1500);
    expect(q.feedWindow(win(10_000)).cleanMs).toBe(3000);
  });

  test('windows are not counted while the state is not ok or the signal clips', () => {
    const noisy = new QualityTracker();
    const i = frames(noisy, 0, 20, false, db(-30));
    frames(noisy, i, 60, true, db(-10));
    expect(noisy.feedWindow(win(0)).cleanMs).toBe(0);

    const waiting = new QualityTracker();
    expect(waiting.feedWindow(win(0)).cleanMs).toBe(0);

    const clipped = new QualityTracker();
    const j = goodStream(clipped);
    frames(clipped, j, 1, true, 0.99);
    expect(clipped.feedWindow(win(0)).cleanMs).toBe(0);
  });

  test('a custom target is honoured', () => {
    const q = new QualityTracker({ targetMs: 1500 });
    goodStream(q);
    expect(q.feedWindow(win(0))).toMatchObject({ done: true, targetMs: 1500 });
  });
});
