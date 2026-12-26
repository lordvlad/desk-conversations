import { describe, expect, test } from 'bun:test';
import { pinchDistance, pinchScale, scaleSize, wheelScale } from './zoom';

const RANGE = { min: 14, max: 120 };

describe('pinch math', () => {
  test('distance between two pointers', () => {
    expect(pinchDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
  test('scale is the ratio of finger distances; degenerate start distance means no change', () => {
    expect(pinchScale(100, 150)).toBe(1.5);
    expect(pinchScale(2, 300)).toBe(1);
  });
  test('size scales, rounds to whole pixels and clamps into the range', () => {
    expect(scaleSize(22, 1.5, RANGE)).toBe(33);
    expect(scaleSize(22, 1.03, RANGE)).toBe(23);
    expect(scaleSize(22, 0.1, RANGE)).toBe(14);
    expect(scaleSize(100, 5, RANGE)).toBe(120);
  });
  test('invalid scales keep the start size (clamped)', () => {
    expect(scaleSize(22, Number.NaN, RANGE)).toBe(22);
    expect(scaleSize(22, -2, RANGE)).toBe(22);
    expect(scaleSize(300, 1, RANGE)).toBe(120);
  });
});

describe('wheelScale', () => {
  test('wheel up zooms in, wheel down zooms out, no delta is neutral', () => {
    expect(wheelScale(-100)).toBeGreaterThan(1);
    expect(wheelScale(100)).toBeLessThan(1);
    expect(wheelScale(0)).toBe(1);
  });
  test('opposite deltas cancel out', () => {
    expect(wheelScale(40) * wheelScale(-40)).toBeCloseTo(1, 10);
  });
  test('line mode is stronger than pixel mode and huge deltas are bounded', () => {
    expect(wheelScale(-3, 1)).toBeGreaterThan(wheelScale(-3, 0));
    expect(wheelScale(-100000)).toBe(wheelScale(-200));
  });
});
