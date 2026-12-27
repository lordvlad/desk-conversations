import { describe, expect, test } from 'bun:test';
import type { SpeechRegion } from '../speakers/contracts';
import { RegionTracker, SpeechGate } from './regions';

/** feeds `pattern` (one probability per 32 ms frame) and collects events with the frame index that caused them */
function run(pattern: number[], tracker = new RegionTracker('s')) {
  const events: { at: number; region: SpeechRegion }[] = [];
  const speech: boolean[] = [];
  pattern.forEach((p, i) => {
    const out = tracker.push(i * 32, p);
    speech.push(out.speech);
    for (const region of out.events) events.push({ at: i, region });
  });
  return { events, speech, tracker };
}

const rep = (p: number, n: number): number[] => new Array<number>(n).fill(p);

describe('SpeechGate hysteresis', () => {
  test('on at ≥ 0.5, stays on above 0.35, off at ≤ 0.35', () => {
    const g = new SpeechGate();
    expect([0.49, 0.5, 0.4, 0.36, 0.35, 0.45, 0.5].map((p) => g.update(p))).toEqual([false, true, true, true, false, false, true]);
  });
});

describe('RegionTracker', () => {
  test('reports a region after 250 ms of speech; t0 = first speech frame, closes 150 ms after the last speech frame', () => {
    // 5 silent frames, 20 speech frames (640 ms), then silence
    const { events } = run([...rep(0.05, 5), ...rep(0.9, 20), ...rep(0.05, 30)]);
    expect(events.map((e) => [e.region.open, e.at])).toEqual([
      [true, 5 + 7], // 8 speech frames = 256 ms ≥ 250 ms → reported on the 8th
      [false, 25 + 4], // 5 silent frames = 160 ms ≥ 150 ms
    ]);
    const [opened, closed] = events.map((e) => e.region);
    expect(opened).toMatchObject({ id: 1, sourceId: 's', t0: 5 * 32, open: true });
    expect(closed).toMatchObject({ id: 1, t0: 5 * 32, t1: 25 * 32, open: false });
  });

  test('speech shorter than 250 ms never becomes a region', () => {
    const { events } = run([...rep(0.9, 7), ...rep(0.05, 40), ...rep(0.9, 5), ...rep(0.05, 40)]);
    expect(events).toEqual([]);
  });

  test('gaps shorter than 150 ms are merged, longer ones split (ids increase)', () => {
    const { events } = run([...rep(0.9, 10), ...rep(0.1, 4), ...rep(0.9, 10), ...rep(0.1, 6), ...rep(0.9, 10), ...rep(0.1, 20)]);
    const closed = events.filter((e) => !e.region.open).map((e) => e.region);
    expect(closed).toHaveLength(2);
    // 10+4+10 frames merged (128 ms gap): 0 … 24 frames, last speech frame ends at 24·32; the 192 ms gap splits
    expect(closed[0]).toMatchObject({ id: 1, t0: 0, t1: 24 * 32 });
    expect(closed[1]).toMatchObject({ id: 2, t0: 30 * 32, t1: 40 * 32 });
    expect(events.filter((e) => e.region.open).map((e) => e.region.id)).toEqual([1, 2]);
  });

  test('a typical 0.3 s turn gap between two people splits the region (the default must not bridge a speaker change)', () => {
    const { events } = run([...rep(0.9, 30), ...rep(0.05, 10), ...rep(0.9, 12), ...rep(0.05, 20)]);
    const closed = events.filter((e) => !e.region.open).map((e) => e.region);
    expect(closed.map((r) => [r.t0, r.t1])).toEqual([
      [0, 30 * 32],
      [40 * 32, 52 * 32],
    ]);
  });

  test('hysteresis: probabilities between 0.35 and 0.5 do not interrupt a region', () => {
    const { events, speech } = run([...rep(0.9, 8), ...rep(0.4, 30), ...rep(0.9, 5), ...rep(0.0, 20)]);
    expect(speech.slice(8, 38).every(Boolean)).toBe(true);
    const closed = events.filter((e) => !e.region.open);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.region.t1).toBe(43 * 32);
  });

  test('a dip below the off threshold only closes after the full silence time', () => {
    const { events } = run([...rep(0.9, 12), ...rep(0.2, 4), ...rep(0.9, 12), ...rep(0.0, 20)]);
    expect(events.filter((e) => !e.region.open)).toHaveLength(1); // 4 frames = 128 ms < 150 ms → merged
  });

  test('current() grows while open; flush closes at the last speech frame; an unconfirmed candidate is dropped', () => {
    const t = new RegionTracker('s');
    for (let i = 0; i < 10; i++) t.push(i * 32, 0.9);
    expect(t.current()).toMatchObject({ open: true, t0: 0, t1: 320 });
    t.push(10 * 32, 0.9);
    expect(t.current()).toMatchObject({ t1: 352 });
    expect(t.flush()).toEqual([expect.objectContaining({ open: false, t0: 0, t1: 352 })]);
    expect(t.current()).toBeUndefined();
    const t2 = new RegionTracker('s');
    run(rep(0.9, 5), t2);
    expect(t2.flush()).toEqual([]);
  });

  test('custom config', () => {
    const { events } = run(rep(0.9, 5), new RegionTracker('s', { minSpeechMs: 96, frameMs: 32 }));
    expect(events).toHaveLength(1);
  });
});
