import { describe, expect, test } from 'bun:test';
import { followReducer, initialFollowState, isNearBottom, type FollowEvent, type FollowState } from './autoscroll';

describe('isNearBottom', () => {
  const el = (scrollTop: number) => ({ scrollTop, scrollHeight: 1000, clientHeight: 400 });
  test('exactly at the bottom and within the threshold', () => {
    expect(isNearBottom(el(600), 0)).toBe(true);
    expect(isNearBottom(el(560), 48)).toBe(true);
    expect(isNearBottom(el(551), 48)).toBe(false);
  });
  test('short content (no overflow) is always at the bottom', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 }, 0)).toBe(true);
  });
});

const run = (events: FollowEvent[], mode: 'always' | 'pause-on-scroll' = 'pause-on-scroll', from: FollowState = initialFollowState) =>
  events.reduce((s, e) => followReducer(s, e, mode), from);

describe('followReducer (pause-on-scroll)', () => {
  test('starts following', () => {
    expect(initialFollowState).toEqual({ following: true, unread: 0 });
  });
  test('scrolling up away from the bottom pauses', () => {
    expect(run([{ type: 'scroll', nearBottom: false, movedUp: true }])).toEqual({ following: false, unread: 0 });
  });
  test('content growth (not near bottom, not moved up) does not pause', () => {
    const s = run([{ type: 'scroll', nearBottom: false, movedUp: false }]);
    expect(s).toBe(initialFollowState);
  });
  test('a small upward nudge that stays near the bottom does not pause', () => {
    expect(run([{ type: 'scroll', nearBottom: true, movedUp: true }])).toBe(initialFollowState);
  });
  test('new items accumulate only while paused', () => {
    expect(run([{ type: 'items', count: 2 }])).toBe(initialFollowState);
    const paused = run([
      { type: 'scroll', nearBottom: false, movedUp: true },
      { type: 'items', count: 1 },
      { type: 'items', count: 2 },
    ]);
    expect(paused).toEqual({ following: false, unread: 3 });
  });
  test('reaching the bottom again resumes and clears the counter', () => {
    const s = run([
      { type: 'scroll', nearBottom: false, movedUp: true },
      { type: 'items', count: 4 },
      { type: 'scroll', nearBottom: true, movedUp: false },
    ]);
    expect(s).toBe(initialFollowState);
  });
  test('jump resumes; reset resumes', () => {
    const paused: FollowState = { following: false, unread: 5 };
    expect(run([{ type: 'jump' }], 'pause-on-scroll', paused)).toBe(initialFollowState);
    expect(run([{ type: 'reset' }], 'pause-on-scroll', paused)).toBe(initialFollowState);
  });
  test('scrolling further up while paused changes nothing (same object)', () => {
    const paused: FollowState = { following: false, unread: 1 };
    expect(followReducer(paused, { type: 'scroll', nearBottom: false, movedUp: true }, 'pause-on-scroll')).toBe(paused);
  });
});

describe('followReducer (always)', () => {
  test('never pauses', () => {
    expect(run([{ type: 'scroll', nearBottom: false, movedUp: true }, { type: 'items', count: 3 }], 'always')).toBe(
      initialFollowState,
    );
  });
  test('switching policy back to always resumes a paused view', () => {
    expect(run([{ type: 'reset' }], 'always', { following: false, unread: 3 })).toBe(initialFollowState);
  });
});
