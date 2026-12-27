export type Heat = { background: string; color: string };

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Lightness (%) at which the text colour flips; both sides keep ≥ 4.4 : 1 contrast against the blue ramp. */
const TEXT_FLIP_LIGHTNESS = 52;

/**
 * Heat colour of a matrix cell: white-ish at `min`, saturated blue at `max`. The text colour is chosen for contrast.
 * Non-finite values give a transparent cell (no data).
 */
export function heatColor(value: number, min = 0, max = 1): Heat {
  if (!Number.isFinite(value) || max <= min) return { background: 'transparent', color: 'inherit' };
  const t = clamp01((value - min) / (max - min));
  const lightness = 96 - 60 * t;
  const saturation = 25 + 50 * t;
  return {
    background: `hsl(215 ${saturation.toFixed(0)}% ${lightness.toFixed(1)}%)`,
    color: lightness > TEXT_FLIP_LIGHTNESS ? '#111418' : '#ffffff',
  };
}

export type ConfusablePair = { a: string; b: string; cos: number };

/** Unordered speaker pairs whose centroid cosine reaches `threshold`, most similar first. */
export function confusablePairs(cos: Readonly<Record<string, Readonly<Record<string, number>>>>, ids: readonly string[], threshold: number): ConfusablePair[] {
  const out: ConfusablePair[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      const v = cos[a]?.[b] ?? cos[b]?.[a];
      if (v !== undefined && Number.isFinite(v) && v >= threshold) out.push({ a, b, cos: v });
    }
  }
  return out.sort((x, y) => y.cos - x.cos);
}

/** Speakers (other than `id`) that sound similar to `id`, most similar first. */
export function similarTo(
  id: string,
  cos: Readonly<Record<string, Readonly<Record<string, number>>>>,
  ids: readonly string[],
  threshold: number,
): { id: string; cos: number }[] {
  return confusablePairs(cos, ids, threshold)
    .filter((p) => p.a === id || p.b === id)
    .map((p) => ({ id: p.a === id ? p.b : p.a, cos: p.cos }));
}
