import { describe, expect, test } from 'bun:test';
import {
  MAX_TURN_SEGMENTS,
  TURN_GAP_MS,
  TurnLayoutBuilder,
  buildLayoutEntries,
  continuesTurn,
  type LayoutEntry,
  type SegmentLike,
  type TimelineRefLike,
  type TurnEntry,
} from './turns';

const seg = (speakerId: string | undefined, t0: number, t1: number, text = 'hi'): SegmentLike => ({ speakerId, t0, t1, text });
const seg$ = (id: string) => ({ kind: 'segment', id }) as const;
const sound$ = (id: string) => ({ kind: 'sound', id }) as const;
const turns = (entries: readonly LayoutEntry[]) => entries.filter((e): e is TurnEntry => e.kind === 'turn');

describe('continuesTurn', () => {
  test('same speaker within the gap continues, a longer silence does not', () => {
    expect(continuesTurn(seg('a', 0, 1000), seg('a', 1000 + TURN_GAP_MS, 8000))).toBe(true);
    expect(continuesTurn(seg('a', 0, 1000), seg('a', 1001 + TURN_GAP_MS, 8000))).toBe(false);
  });
  test('a different speaker never continues', () => {
    expect(continuesTurn(seg('a', 0, 1000), seg('b', 1000, 2000))).toBe(false);
  });
  test('unknown speakers group with each other, not with known ones', () => {
    expect(continuesTurn(seg(undefined, 0, 1000), seg(undefined, 1200, 2000))).toBe(true);
    expect(continuesTurn(seg(undefined, 0, 1000), seg('a', 1200, 2000))).toBe(false);
  });
  test('an unfinished segment (t1 < t0) measures the gap from t0', () => {
    expect(continuesTurn(seg('a', 4000, 0), seg('a', 4500, 5000))).toBe(true);
  });
});

describe('buildLayoutEntries', () => {
  const timeline: TimelineRefLike[] = [seg$('1'), seg$('2'), seg$('3'), seg$('4')];

  test('groups consecutive same-speaker segments into one turn and splits on speaker change', () => {
    const entries = buildLayoutEntries(timeline, {
      '1': seg('a', 0, 1000),
      '2': seg('a', 2000, 3000),
      '3': seg('b', 3500, 4000),
      '4': seg('a', 4500, 5000),
    });
    expect(turns(entries).map((t) => [t.speakerId, t.ids])).toEqual([
      ['a', ['1', '2']],
      ['b', ['3']],
      ['a', ['4']],
    ]);
    expect(turns(entries).map((t) => t.key)).toEqual(['1', '3', '4']);
    expect(turns(entries).every((t) => !t.continued)).toBe(true);
  });

  test('a long silence starts a new turn for the same speaker', () => {
    const entries = buildLayoutEntries([seg$('1'), seg$('2')], { '1': seg('a', 0, 1000), '2': seg('a', 20_000, 21_000) });
    expect(turns(entries).map((t) => t.ids)).toEqual([['1'], ['2']]);
  });

  test('a sound event ends the turn and sits between the bubbles in timeline order', () => {
    const entries = buildLayoutEntries([seg$('1'), sound$('s'), seg$('2')], {
      '1': seg('a', 0, 1000),
      '2': seg('a', 1500, 2000),
    });
    expect(entries.map((e) => e.kind)).toEqual(['turn', 'sound', 'turn']);
    expect(entries[1]).toEqual({ kind: 'sound', key: 'sound:s', id: 's' });
  });

  test('unknown speakers form their own turns', () => {
    const entries = buildLayoutEntries(timeline, {
      '1': seg(undefined, 0, 1000),
      '2': seg(undefined, 1200, 2000),
      '3': seg('a', 2500, 3000),
      '4': seg(undefined, 3500, 4000),
    });
    expect(turns(entries).map((t) => [t.speakerId, t.ids.length])).toEqual([
      [undefined, 2],
      ['a', 1],
      [undefined, 1],
    ]);
  });

  test('segments without text and missing segments are skipped', () => {
    const entries = buildLayoutEntries(timeline, {
      '1': seg('a', 0, 1000, '  '),
      '2': seg('a', 1000, 2000),
      '4': seg('a', 2100, 2500),
    });
    expect(turns(entries).map((t) => t.ids)).toEqual([['2', '4']]);
  });

  test('a very long monologue is chunked; later chunks are marked as continued', () => {
    const n = MAX_TURN_SEGMENTS + 3;
    const tl: TimelineRefLike[] = [];
    const segs: Record<string, SegmentLike> = {};
    for (let i = 0; i < n; i++) {
      tl.push(seg$(`m${i}`));
      segs[`m${i}`] = seg('a', i * 1000, i * 1000 + 800);
    }
    const t = turns(buildLayoutEntries(tl, segs));
    expect(t.map((x) => x.ids.length)).toEqual([MAX_TURN_SEGMENTS, 3]);
    expect(t.map((x) => x.continued)).toEqual([false, true]);
  });
});

describe('TurnLayoutBuilder', () => {
  test('returns the same layout object for text/confidence updates and keeps unchanged entries stable', () => {
    const tl: TimelineRefLike[] = [seg$('1'), seg$('2')];
    const b = new TurnLayoutBuilder();
    const s1 = seg('a', 0, 1000);
    const first = b.update(tl, { '1': s1, '2': seg('b', 1100, 1200, 'hel') });
    const again = b.update(tl, { '1': s1, '2': seg('b', 1100, 1500, 'hello') });
    expect(again).toBe(first);
  });

  test('appending keeps the entry objects of earlier turns', () => {
    const b = new TurnLayoutBuilder();
    const s1 = seg('a', 0, 1000);
    const s2 = seg('b', 1100, 1200);
    const first = b.update([seg$('1'), seg$('2')], { '1': s1, '2': s2 });
    const next = b.update([seg$('1'), seg$('2'), seg$('3')], { '1': s1, '2': s2, '3': seg('a', 1300, 1400) });
    expect(next).not.toBe(first);
    expect(next.entries[0]).toBe(first.entries[0]);
    expect(next.entries[1]).toBe(first.entries[1]);
    expect(next.entries).toHaveLength(3);
  });

  test('reattributing a segment regroups', () => {
    const tl: TimelineRefLike[] = [seg$('1'), seg$('2')];
    const b = new TurnLayoutBuilder();
    const s1 = seg('a', 0, 1000);
    const first = b.update(tl, { '1': s1, '2': seg('a', 1100, 1200) });
    expect(turns(first.entries)).toHaveLength(1);
    const next = b.update(tl, { '1': s1, '2': seg('b', 1100, 1200) });
    expect(next).not.toBe(first);
    expect(turns(next.entries).map((t) => t.speakerId)).toEqual(['a', 'b']);
  });

  test('an interim segment that gains text appears, and its t1 growth alone does not rebuild', () => {
    const tl: TimelineRefLike[] = [seg$('1')];
    const b = new TurnLayoutBuilder();
    const empty = b.update(tl, { '1': seg('a', 0, 0, '') });
    expect(empty.entries).toHaveLength(0);
    const filled = b.update(tl, { '1': seg('a', 0, 400, 'he') });
    expect(filled.entries).toHaveLength(1);
    expect(b.update(tl, { '1': seg('a', 0, 800, 'hello') })).toBe(filled);
  });

  test('changing t1 of an earlier segment can change grouping of the next one', () => {
    const tl: TimelineRefLike[] = [seg$('1'), seg$('2')];
    const b = new TurnLayoutBuilder();
    const first = b.update(tl, { '1': seg('a', 0, 100), '2': seg('a', 10_000, 11_000) });
    expect(turns(first.entries)).toHaveLength(2);
    const next = b.update(tl, { '1': seg('a', 0, 9_000), '2': seg('a', 10_000, 11_000) });
    expect(turns(next.entries)).toHaveLength(1);
  });
});
