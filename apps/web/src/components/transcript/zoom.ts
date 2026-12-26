/** Pinch / Ctrl+wheel text scaling for the live view (DESIGN §7.3: 14–120 px). */

export type Point = { x: number; y: number };

export const pinchDistance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export type SizeRange = { min: number; max: number };

/** `startSize × scale`, rounded to whole pixels and clamped into `range`. Non-finite scales keep the start size. */
export function scaleSize(startSize: number, scale: number, range: SizeRange): number {
  const next = Number.isFinite(scale) && scale > 0 ? startSize * scale : startSize;
  return Math.min(range.max, Math.max(range.min, Math.round(next)));
}

/** Scale factor for the current finger distance, or 1 when the gesture has no usable start distance. */
export function pinchScale(startDistance: number, distance: number): number {
  return startDistance > 4 ? distance / startDistance : 1;
}

/** Ctrl+wheel: scrolling up (negative `deltaY`) zooms in. `deltaMode` 1 = lines, 2 = pages. */
export function wheelScale(deltaY: number, deltaMode: number = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-Math.max(-200, Math.min(200, px)) * 0.0025);
}
