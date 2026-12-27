import type { CertaintyState, CertaintyThresholds } from '@dc/analysis';
import type { TimelinePoint } from '../speakers/api';

export type TimelineBox = { width: number; height: number; padLeft: number; padRight: number; padTop: number; padBottom: number };

export const DEFAULT_BOX: TimelineBox = { width: 640, height: 220, padLeft: 36, padRight: 12, padTop: 12, padBottom: 22 };

/** Marker shapes make the state readable without colour. */
export type DotShape = 'circle' | 'diamond' | 'cross';
export const SHAPE_OF_STATE: Record<CertaintyState, DotShape> = { confident: 'circle', uncertain: 'diamond', low: 'cross' };

export type TimelineDot = {
  id: string;
  x: number;
  y: number;
  state: CertaintyState;
  shape: DotShape;
  final: boolean;
  p1: number;
  margin: number;
};

export type TimelineGeometry = {
  box: TimelineBox;
  dots: TimelineDot[];
  /** SVG path data of the p1 and margin series (finals only; empty string when fewer than one final) */
  p1Path: string;
  marginPath: string;
  /** y of the threshold lines (values 0..1 → pixels) */
  lines: { confidentP1: number; lowP1: number; confidentMargin: number };
  /** y of the 0 and 1 axis lines */
  axis: { top: number; bottom: number };
};

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Plot geometry: points are spaced evenly in arrival order (one slot per attributed segment), values map 0..1 → bottom..top. */
export function timelineGeometry(points: readonly TimelinePoint[], thresholds: CertaintyThresholds, box: TimelineBox = DEFAULT_BOX): TimelineGeometry {
  const plotW = box.width - box.padLeft - box.padRight;
  const plotH = box.height - box.padTop - box.padBottom;
  const y = (v: number): number => box.padTop + (1 - clamp01(v)) * plotH;
  const x = (i: number): number => (points.length <= 1 ? box.padLeft + plotW / 2 : box.padLeft + (i / (points.length - 1)) * plotW);

  const dots: TimelineDot[] = [];
  const p1Pts: string[] = [];
  const marginPts: string[] = [];
  points.forEach((p, i) => {
    const px = x(i);
    dots.push({ id: p.segmentId, x: px, y: y(p.p1), state: p.state, shape: SHAPE_OF_STATE[p.state], final: p.final, p1: p.p1, margin: p.margin });
    if (p.final) {
      p1Pts.push(`${p1Pts.length === 0 ? 'M' : 'L'}${px.toFixed(1)} ${y(p.p1).toFixed(1)}`);
      marginPts.push(`${marginPts.length === 0 ? 'M' : 'L'}${px.toFixed(1)} ${y(p.margin).toFixed(1)}`);
    }
  });
  return {
    box,
    dots,
    p1Path: p1Pts.join(' '),
    marginPath: marginPts.join(' '),
    lines: { confidentP1: y(thresholds.confidentP1), lowP1: y(thresholds.lowP1), confidentMargin: y(thresholds.confidentMargin) },
    axis: { top: y(1), bottom: y(0) },
  };
}

/** Counts of each state among the final points (text alternative of the chart). */
export function stateCounts(points: readonly TimelinePoint[]): Record<CertaintyState, number> {
  const out: Record<CertaintyState, number> = { confident: 0, uncertain: 0, low: 0 };
  for (const p of points) if (p.final) out[p.state]++;
  return out;
}
