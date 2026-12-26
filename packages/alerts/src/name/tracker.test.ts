import { describe, expect, test } from 'bun:test';
import { MentionTracker } from './tracker';

describe('MentionTracker', () => {
  test('a mention that is re-seen in later interims and the final alerts once', () => {
    const t = new MentionTracker({ cooldownMs: 4000 });
    expect(t.update('s1', 1, 0)).toBe(true);
    expect(t.update('s1', 1, 300)).toBe(false);
    expect(t.update('s1', 1, 900)).toBe(false); // final text
  });

  test('a flickering interim (match, gone, match) does not re-alert', () => {
    const t = new MentionTracker({ cooldownMs: 0 });
    expect(t.update('s1', 1, 0)).toBe(true);
    expect(t.update('s1', 0, 100)).toBe(false);
    expect(t.update('s1', 1, 200)).toBe(false);
  });

  test('a second mention in the same segment alerts again only after the cooldown', () => {
    const t = new MentionTracker({ cooldownMs: 4000 });
    expect(t.update('s1', 1, 0)).toBe(true);
    expect(t.update('s1', 2, 1000)).toBe(false); // "Anna, Anna!" is one call
    const t2 = new MentionTracker({ cooldownMs: 4000 });
    expect(t2.update('s1', 1, 0)).toBe(true);
    expect(t2.update('s1', 2, 5000)).toBe(true);
  });

  test('the cooldown spans segments and sources, and suppressed mentions are not re-fired later', () => {
    const t = new MentionTracker({ cooldownMs: 4000 });
    expect(t.update('mic:1', 1, 0)).toBe(true);
    expect(t.update('guest:1', 1, 500)).toBe(false); // another phone heard the same call
    expect(t.update('guest:1', 1, 6000)).toBe(false);
    expect(t.update('mic:2', 1, 6500)).toBe(true); // a genuinely new call
  });

  test('forgets the oldest segments beyond maxSegments', () => {
    const t = new MentionTracker({ cooldownMs: 0, maxSegments: 2 });
    t.update('a', 1, 0);
    t.update('b', 1, 1);
    t.update('c', 1, 2);
    expect(t.update('a', 1, 3)).toBe(true); // evicted, so seen as new again
  });
});
