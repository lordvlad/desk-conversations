import { describe, expect, test } from 'bun:test';
import type { Participant } from '@dc/core';
import {
  applyMe,
  canDeleteParticipant,
  initialsOf,
  lastSegments,
  mergeTargets,
  nextPaletteColor,
  normalizeAliases,
  recentSpeakerCounts,
  resolveParticipantColor,
} from './rules';

const p = (id: string, over: Partial<Participant> = {}): Participant => ({
  id,
  name: id,
  color: 'palette:0',
  side: 'left',
  isMe: false,
  aliases: [],
  ...over,
});

describe('canDeleteParticipant', () => {
  test('never the last participant', () => {
    expect(canDeleteParticipant([p('a')], 'a')).toBe(false);
    expect(canDeleteParticipant([p('a'), p('b')], 'a')).toBe(true);
  });
  test('unknown ids are not deletable', () => {
    expect(canDeleteParticipant([p('a'), p('b')], 'zzz')).toBe(false);
  });
});

describe('mergeTargets', () => {
  test('everyone but the source', () => {
    expect(mergeTargets([p('a'), p('b'), p('c')], 'b').map((x) => x.id)).toEqual(['a', 'c']);
    expect(mergeTargets([p('a')], 'a')).toEqual([]);
    expect(mergeTargets([p('a'), p('b')], 'nope')).toEqual([]);
  });
});

describe('applyMe', () => {
  test('only one Me: the previous one is demoted', () => {
    const list = [p('a', { isMe: true, side: 'right' }), p('b')];
    const changed = applyMe(list, 'b', true);
    expect(changed.map((x) => [x.id, x.isMe, x.side])).toEqual([
      ['a', false, 'right'],
      ['b', true, 'right'],
    ]);
  });

  test('marking Me moves the participant to the right', () => {
    const [b] = applyMe([p('a'), p('b', { side: 'center' })], 'b', true);
    expect(b).toMatchObject({ id: 'b', isMe: true, side: 'right' });
  });

  test('no change when already Me on the right', () => {
    expect(applyMe([p('a', { isMe: true, side: 'right' })], 'a', true)).toEqual([]);
  });

  test('unmarking keeps the side and allows zero Me', () => {
    const changed = applyMe([p('a', { isMe: true, side: 'right' }), p('b')], 'a', false);
    expect(changed).toEqual([p('a', { isMe: false, side: 'right' })]);
    expect(applyMe([p('a'), p('b')], 'a', false)).toEqual([]);
  });

  test('unknown id changes nothing', () => {
    expect(applyMe([p('a', { isMe: true })], 'x', true)).toEqual([]);
  });
});

describe('nextPaletteColor', () => {
  test('first unused slot', () => {
    expect(nextPaletteColor([])).toBe('palette:0');
    expect(nextPaletteColor([p('a', { color: 'palette:0' }), p('b', { color: 'palette:2' })])).toBe('palette:1');
  });
  test('custom colours do not occupy slots', () => {
    expect(nextPaletteColor([p('a', { color: '#ff0000' })])).toBe('palette:0');
  });
  test('cycles when all slots are used', () => {
    const all = Array.from({ length: 8 }, (_, i) => p(`p${i}`, { color: `palette:${i}` }));
    expect(nextPaletteColor(all)).toBe('palette:0');
    expect(nextPaletteColor([...all, p('x', { color: '#000000' })])).toBe('palette:1');
  });
});

describe('resolveParticipantColor', () => {
  test('palette references follow the active palette', () => {
    expect(resolveParticipantColor('palette:1', 'okabe-ito')).toBe('#56B4E9');
    expect(resolveParticipantColor('palette:1', 'bright')).toBe('#3CB44B');
    expect(resolveParticipantColor('palette:9', 'okabe-ito')).toBe('#56B4E9');
  });
  test('hex passes through, junk becomes grey', () => {
    expect(resolveParticipantColor('#AbCdEf', 'pastel')).toBe('#AbCdEf');
    expect(resolveParticipantColor('red', 'pastel')).toBe('#999999');
  });
});

describe('normalizeAliases', () => {
  test('trims, dedupes case-insensitively and drops the name itself', () => {
    expect(normalizeAliases([' Basti ', 'basti', 'Sebastian', '', 'Bastian'], 'sebastian')).toEqual(['Basti', 'Bastian']);
  });
});

describe('recentSpeakerCounts', () => {
  test('counts the last N segments per speaker, ignoring unattributed ones', () => {
    const segs = [{ speakerId: 'a' }, { speakerId: 'b' }, {}, { speakerId: 'a' }, { speakerId: 'a' }];
    expect(recentSpeakerCounts(segs, 4)).toEqual({ b: 1, a: 2 });
    expect(recentSpeakerCounts(segs)).toEqual({ a: 3, b: 1 });
    expect(recentSpeakerCounts([])).toEqual({});
  });
});

describe('initialsOf', () => {
  test('first and last word initials', () => {
    expect(initialsOf('anna berger')).toBe('AB');
    expect(initialsOf('Ben')).toBe('B');
    expect(initialsOf('  ')).toBe('?');
    expect(initialsOf('Mary Jane Watson')).toBe('MW');
  });
});

describe('lastSegments', () => {
  const state = {
    timeline: [
      { kind: 'segment', id: 's1' },
      { kind: 'sound', id: 'e1' },
      { kind: 'segment', id: 's2' },
      { kind: 'segment', id: 'gone' },
      { kind: 'segment', id: 's3' },
    ],
    segments: { s1: { n: 1 }, s2: { n: 2 }, s3: { n: 3 } } as Record<string, { n: number } | undefined>,
  };
  test('newest segments in timeline order, skipping sound events and missing ids', () => {
    expect(lastSegments(state, 2)).toEqual([{ n: 2 }, { n: 3 }]);
    expect(lastSegments(state)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(lastSegments({ timeline: [], segments: {} })).toEqual([]);
  });
});
