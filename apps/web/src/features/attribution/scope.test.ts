import { describe, expect, test } from 'bun:test';
import type { Segment } from '@dc/core';
import { followingIds } from './scope';

const seg = (id: string, sourceId: string, speakerId: string | undefined, final = true): Segment => ({
  id,
  sessionId: 's',
  sourceId,
  speakerId,
  attribution: 'profile',
  candidates: [],
  p1: 1,
  margin: 1,
  text: id,
  t0: 0,
  t1: 1,
  final,
  edited: false,
});

const build = (list: Segment[]) => ({
  timeline: list.map((s) => ({ kind: 'segment', id: s.id })),
  segments: Object.fromEntries(list.map((s) => [s.id, s])),
});

describe('followingIds', () => {
  test('runs until the first segment of the source with a different speaker', () => {
    const state = build([seg('1', 'mic', 'a'), seg('2', 'mic', 'a'), seg('3', 'mic', 'a'), seg('4', 'mic', 'b'), seg('5', 'mic', 'a')]);
    expect(followingIds(state, '2')).toEqual(['2', '3']);
    expect(followingIds(state, '1')).toEqual(['1', '2', '3']);
    expect(followingIds(state, '4')).toEqual(['4']);
  });

  test('other sources interleave without breaking or joining the run', () => {
    const state = build([seg('1', 'mic', 'a'), seg('x', 'tab', 'z'), seg('2', 'mic', 'a'), seg('y', 'tab', 'a'), seg('3', 'mic', 'b')]);
    expect(followingIds(state, '1')).toEqual(['1', '2']);
  });

  test('interim segments are not reassigned; unknown speakers form one run', () => {
    const state = build([seg('1', 'mic', undefined), seg('2', 'mic', undefined), seg('3', 'mic', undefined, false), seg('4', 'mic', 'a')]);
    expect(followingIds(state, '1')).toEqual(['1', '2']);
  });

  test('unknown ids give nothing; sound events are skipped', () => {
    const state = { ...build([seg('1', 'mic', 'a'), seg('2', 'mic', 'a')]) };
    state.timeline.splice(1, 0, { kind: 'sound', id: 'snd' });
    expect(followingIds(state, '1')).toEqual(['1', '2']);
    expect(followingIds(state, 'nope')).toEqual([]);
  });
});
