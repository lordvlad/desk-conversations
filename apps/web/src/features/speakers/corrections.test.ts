import { describe, expect, test } from 'bun:test';
import { followingRun } from './corrections';

const tl = (...ids: string[]) => ids.map((id) => ({ kind: (id.startsWith('s:') ? 'sound' : 'segment') as 'sound' | 'segment', id }));

describe('followingRun', () => {
  const segments = { a: { speakerId: 'x' }, b: { speakerId: 'x' }, c: { speakerId: 'y' }, d: { speakerId: 'x' }, u1: { speakerId: undefined }, u2: { speakerId: undefined } };

  test('runs to the first different speaker', () => {
    expect(followingRun(tl('a', 'b', 'c', 'd'), segments, 'a')).toEqual(['a', 'b']);
  });
  test('starts at the clicked segment, not before', () => {
    expect(followingRun(tl('a', 'b', 'c', 'd'), segments, 'b')).toEqual(['b']);
  });
  test('sound events do not end the run', () => {
    expect(followingRun(tl('a', 's:1', 'b', 'c'), segments, 'a')).toEqual(['a', 'b']);
  });
  test('unknown speaker is a value of its own', () => {
    expect(followingRun(tl('u1', 'u2', 'a'), segments, 'u1')).toEqual(['u1', 'u2']);
  });
  test('unknown id yields nothing; segment missing from the timeline yields itself', () => {
    expect(followingRun(tl('a'), segments, 'zzz')).toEqual([]);
    expect(followingRun(tl('b'), segments, 'a')).toEqual(['a']);
  });
});
