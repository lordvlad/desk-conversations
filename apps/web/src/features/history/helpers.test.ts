import { describe, expect, test } from 'bun:test';
import type { Session } from '@dc/core';
import { createLatestGuard, normalizeQuery, renamedTitle, toHistoryRows } from './helpers';

const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  title: `Title ${id}`,
  startedAt: 1_000,
  endedAt: 61_000,
  language: 'de-DE',
  engineId: 'webspeech',
  engineConfigRef: 'webspeech',
  presetId: 'default',
  participantIds: ['a', 'b'],
  ...over,
});

describe('normalizeQuery', () => {
  test('trims and collapses whitespace', () => {
    expect(normalizeQuery('  hello \n  world ')).toBe('hello world');
    expect(normalizeQuery('   ')).toBe('');
  });
});

describe('toHistoryRows', () => {
  test('maps duration, counts and the search match count', () => {
    const rows = toHistoryRows(
      [{ session: session('s1'), matchCount: 3 }, { session: session('s2', { endedAt: undefined, participantIds: [] }) }],
      { s1: 42 },
    );
    expect(rows[0]).toMatchObject({ id: 's1', durationMs: 60_000, participantCount: 2, segmentCount: 42, matchCount: 3 });
    expect(rows[1]).toMatchObject({ id: 's2', durationMs: undefined, participantCount: 0, segmentCount: undefined });
    expect(rows[1]!.matchCount).toBeUndefined();
  });
});

describe('createLatestGuard', () => {
  test('only the newest token is current', () => {
    const guard = createLatestGuard();
    const first = guard.next();
    const second = guard.next();
    expect(guard.isLatest(first)).toBe(false);
    expect(guard.isLatest(second)).toBe(true);
  });

  test('cancel invalidates in-flight work', () => {
    const guard = createLatestGuard();
    const token = guard.next();
    guard.cancel();
    expect(guard.isLatest(token)).toBe(false);
  });
});

describe('renamedTitle', () => {
  test('returns the cleaned title only for real changes', () => {
    expect(renamedTitle('  New   name ', 'Old')).toBe('New name');
    expect(renamedTitle('Old', 'Old')).toBeUndefined();
    expect(renamedTitle('  Old ', 'Old')).toBeUndefined();
    expect(renamedTitle('   ', 'Old')).toBeUndefined();
  });
});
