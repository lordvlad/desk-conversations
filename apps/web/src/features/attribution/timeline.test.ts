import { describe, expect, test } from 'bun:test';
import { DEFAULT_THRESHOLDS } from '@dc/analysis';
import type { TimelinePoint } from '../speakers/api';
import { stateCounts, timelineGeometry, type TimelineBox } from './timeline';

const box: TimelineBox = { width: 120, height: 120, padLeft: 10, padRight: 10, padTop: 10, padBottom: 10 };
const pt = (segmentId: string, p1: number, margin: number, state: TimelinePoint['state'], final = true): TimelinePoint => ({
  segmentId,
  at: 0,
  p1,
  margin,
  state,
  final,
});

describe('timelineGeometry', () => {
  test('maps values to pixels (1 → top, 0 → bottom) and spreads points evenly', () => {
    const g = timelineGeometry([pt('a', 1, 0, 'confident'), pt('b', 0, 1, 'low'), pt('c', 0.5, 0.5, 'uncertain')], DEFAULT_THRESHOLDS, box);
    expect(g.axis).toEqual({ top: 10, bottom: 110 });
    expect(g.dots.map((d) => d.x)).toEqual([10, 60, 110]);
    expect(g.dots.map((d) => d.y)).toEqual([10, 110, 60]);
    expect(g.lines.confidentP1).toBeCloseTo(10 + 0.2 * 100, 6);
    expect(g.lines.lowP1).toBeCloseTo(10 + 0.45 * 100, 6);
    expect(g.lines.confidentMargin).toBeCloseTo(10 + 0.7 * 100, 6);
  });

  test('shapes follow the state, lines only connect finals', () => {
    const g = timelineGeometry([pt('a', 0.9, 0.8, 'confident'), pt('b', 0.6, 0.1, 'uncertain', false), pt('c', 0.3, 0.1, 'low')], DEFAULT_THRESHOLDS, box);
    expect(g.dots.map((d) => d.shape)).toEqual(['circle', 'diamond', 'cross']);
    expect(g.dots[1]!.final).toBe(false);
    expect(g.p1Path.match(/[ML]/g)).toEqual(['M', 'L']);
    expect(g.marginPath.startsWith('M')).toBe(true);
  });

  test('empty and single-point input', () => {
    const empty = timelineGeometry([], DEFAULT_THRESHOLDS, box);
    expect(empty.dots).toEqual([]);
    expect(empty.p1Path).toBe('');
    const one = timelineGeometry([pt('a', 0.5, 0.5, 'uncertain')], DEFAULT_THRESHOLDS, box);
    expect(one.dots[0]!.x).toBe(60);
  });

  test('out-of-range and NaN values are clamped', () => {
    const g = timelineGeometry([pt('a', 2, -1, 'confident'), pt('b', Number.NaN, 0, 'low')], DEFAULT_THRESHOLDS, box);
    expect(g.dots[0]!.y).toBe(10);
    expect(g.dots[1]!.y).toBe(110);
  });
});

describe('stateCounts', () => {
  test('counts finals only', () => {
    expect(stateCounts([pt('a', 1, 1, 'confident'), pt('b', 1, 1, 'confident', false), pt('c', 0.2, 0, 'low')])).toEqual({ confident: 1, uncertain: 0, low: 1 });
  });
});
