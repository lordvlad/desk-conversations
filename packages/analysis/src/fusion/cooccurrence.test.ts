import { describe, expect, test } from 'bun:test';
import { Cooccurrence } from './cooccurrence';

describe('Cooccurrence', () => {
  test('Dirichlet-smoothed P(s|label) with a `new` slot; probabilities sum to 1', () => {
    const c = new Cooccurrence(3);
    c.add('0', 'a', 4);
    c.add('0', 'b', 1);
    const post = c.posterior('0', ['a', 'b']);
    // (4 + .5) / (5 + .5·3), (1 + .5) / 6.5, .5 / 6.5
    expect(post.p.get('a')).toBeCloseTo(4.5 / 6.5, 10);
    expect(post.p.get('b')).toBeCloseTo(1.5 / 6.5, 10);
    expect(post.pNew).toBeCloseTo(0.5 / 6.5, 10);
    expect(post.p.get('a')! + post.p.get('b')! + post.pNew).toBeCloseTo(1, 10);
    expect(post.total).toBe(5);
    expect(post.rho).toBe(1);
  });

  test('the label gains weight with its mass (rho = min(1, mass / labelFullWeightMass)); unseen labels have none', () => {
    const c = new Cooccurrence(3);
    expect(c.posterior('x', ['a']).rho).toBe(0);
    c.add('x', 'a', 1.5);
    expect(c.posterior('x', ['a']).rho).toBeCloseTo(0.5, 10);
  });

  test('mass of speakers that no longer exist does not count', () => {
    const c = new Cooccurrence(3);
    c.add('0', 'a', 5);
    c.add('0', 'gone', 5);
    expect(c.posterior('0', ['a']).total).toBe(5);
  });

  test('subtract clamps and drops empty cells; merge and removeSpeaker move/delete mass', () => {
    const c = new Cooccurrence(3);
    c.add('0', 'a', 2);
    c.subtract('0', 'a', 5);
    expect(c.mass('0', 'a')).toBe(0);
    expect(c.snapshot(['a']).labels).toEqual([]);
    c.add('1', 'a', 1);
    c.add('1', 'b', 2);
    c.merge('a', 'b');
    expect(c.mass('1', 'b')).toBe(3);
    expect(c.mass('1', 'a')).toBe(0);
    c.removeSpeaker('b');
    expect(c.snapshot(['b']).labels).toEqual([]);
  });

  test('snapshot exposes mass and the smoothed posterior', () => {
    const c = new Cooccurrence(3);
    c.add('0', 'a', 2);
    const s = c.snapshot(['a', 'b']);
    expect(s.labels).toEqual(['0']);
    expect(s.mass['0']).toEqual({ a: 2, b: 0 });
    expect(s.p['0']!.a).toBeCloseTo(2.5 / 3.5, 10);
  });
});
