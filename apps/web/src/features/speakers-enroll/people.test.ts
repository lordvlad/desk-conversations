import { describe, expect, test } from 'bun:test';
import type { Participant } from '@dc/core';
import { backTarget, defaultSelection, orderedPeople, parseIds } from './people';

const p = (id: string, extra: Partial<Participant> = {}): Participant => ({
  id,
  name: id,
  color: 'palette:0',
  side: 'left',
  isMe: false,
  aliases: [],
  ...extra,
});

const roster = [p('a'), p('b', { isMe: true }), p('c', { profileId: 'vp1' }), p('d')];

describe('people helpers', () => {
  test('Me comes first, the rest keeps roster order', () => {
    expect(orderedPeople(roster).map((x) => x.id)).toEqual(['b', 'a', 'c', 'd']);
  });

  test('default selection: people without a voice, Me first', () => {
    expect(defaultSelection(roster)).toEqual(['b', 'a', 'd']);
    expect(defaultSelection([p('x', { profileId: 'v' })])).toEqual([]);
  });

  test('a deep link wins and drops unknown ids', () => {
    expect(defaultSelection(roster, ['c', 'zzz'])).toEqual(['c']);
    expect(defaultSelection(roster, [])).toEqual(['b', 'a', 'd']);
  });

  test('parseIds and backTarget', () => {
    expect(parseIds('a, b,,c')).toEqual(['a', 'b', 'c']);
    expect(parseIds(null)).toEqual([]);
    expect(backTarget('participants')).toBe('/participants');
    expect(backTarget('//evil')).toBe('/');
    expect(backTarget(undefined)).toBe('/');
  });
});
