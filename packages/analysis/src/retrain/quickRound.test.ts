import { describe, expect, test } from 'bun:test';
import type { QuickRoundState } from '../speakers/contracts';
import { QUICK_ROUND_TARGET_MS, QuickRound, type QuickRoundResult } from './quickRound';

describe('QuickRound', () => {
  test('idle by default with the 6 s target', () => {
    const q = new QuickRound();
    expect(q.state).toEqual({ active: false, queue: [], collectedMs: 0, targetMs: QUICK_ROUND_TARGET_MS, done: [] });
    expect(QUICK_ROUND_TARGET_MS).toBe(6000);
  });

  test('progresses through the queue as clean speech arrives', () => {
    const done: string[] = [];
    const finished: QuickRoundResult[] = [];
    const q = new QuickRound({ onSpeakerDone: (id) => done.push(id), onFinished: (r) => finished.push(r) });
    expect(q.start(['A', 'B'])).toBe(true);
    expect(q.state).toMatchObject({ active: true, queue: ['A', 'B'], current: 'A', collectedMs: 0 });
    q.feedSpeech(2500);
    q.feedSpeech(3000);
    expect(q.state).toMatchObject({ current: 'A', collectedMs: 5500, done: [] });
    q.feedSpeech(500);
    expect(done).toEqual(['A']);
    expect(q.state).toMatchObject({ active: true, queue: ['B'], current: 'B', collectedMs: 0, done: ['A'] });
    q.feedSpeech(6000);
    expect(done).toEqual(['A', 'B']);
    expect(q.state).toMatchObject({ active: false, queue: [], done: ['A', 'B'] });
    expect(q.state.current).toBeUndefined();
    expect(finished).toEqual([{ done: ['A', 'B'], skipped: [], cancelled: false }]);
  });

  test('excess speech never leaks to the next person; junk input is ignored', () => {
    const q = new QuickRound();
    q.start(['A', 'B']);
    q.feedSpeech(Number.NaN);
    q.feedSpeech(-5);
    q.feedSpeech(0);
    expect(q.state.collectedMs).toBe(0);
    q.feedSpeech(20_000);
    expect(q.state).toMatchObject({ current: 'B', collectedMs: 0, done: ['A'] });
  });

  test('skip drops the current person and moves on; skipping the last one finishes', () => {
    const finished: QuickRoundResult[] = [];
    const q = new QuickRound({ onFinished: (r) => finished.push(r) });
    q.start(['A', 'B', 'C']);
    q.feedSpeech(3000);
    q.skip();
    expect(q.state).toMatchObject({ current: 'B', collectedMs: 0, queue: ['B', 'C'], done: [] });
    q.feedSpeech(6000);
    q.skip();
    expect(q.state.active).toBe(false);
    expect(finished).toEqual([{ done: ['B'], skipped: ['A', 'C'], cancelled: false }]);
  });

  test('cancel ends the round; everyone still queued counts as skipped; idle cancel is a no-op', () => {
    const finished: QuickRoundResult[] = [];
    const q = new QuickRound({ onFinished: (r) => finished.push(r) });
    q.cancel();
    expect(finished).toEqual([]);
    q.start(['A', 'B', 'C']);
    q.feedSpeech(6000);
    q.cancel();
    expect(q.state).toMatchObject({ active: false, queue: [], done: ['A'] });
    expect(finished).toEqual([{ done: ['A'], skipped: ['B', 'C'], cancelled: true }]);
    q.feedSpeech(6000); // ignored when idle
    expect(q.state.done).toEqual(['A']);
  });

  test('duplicates are dropped, an empty list stays idle, starting again cancels the running round', () => {
    const finished: QuickRoundResult[] = [];
    const q = new QuickRound({ targetMs: 1000, onFinished: (r) => finished.push(r) });
    expect(q.start([])).toBe(false);
    expect(q.state.active).toBe(false);
    q.start(['A', 'A', 'B']);
    expect(q.state.queue).toEqual(['A', 'B']);
    q.start(['C']);
    expect(finished).toEqual([{ done: [], skipped: ['A', 'B'], cancelled: true }]);
    expect(q.state).toMatchObject({ queue: ['C'], targetMs: 1000, done: [] });
  });

  test('subscribers receive a snapshot per change and can unsubscribe', () => {
    const q = new QuickRound({ targetMs: 1000 });
    const seen: QuickRoundState[] = [];
    const off = q.subscribe((s) => seen.push(s));
    q.start(['A']);
    q.feedSpeech(400);
    q.feedSpeech(600);
    expect(seen.map((s) => [s.active, s.collectedMs, s.done.length])).toEqual([
      [true, 0, 0],
      [true, 400, 0],
      [false, 0, 1],
    ]);
    off();
    q.start(['B']);
    expect(seen).toHaveLength(3);
  });
});
