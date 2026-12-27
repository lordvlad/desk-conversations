/** Seeded PRNG helpers (deterministic dataset generation). */

export function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: returns a function producing floats in [0, 1). */
export function makeRng(seed: number | string): () => number {
  let a = (typeof seed === 'string' ? hashSeed(seed) : seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Rng = () => number;

export const rngBetween = (rng: Rng, lo: number, hi: number): number => lo + (hi - lo) * rng();
export const rngInt = (rng: Rng, lo: number, hiInclusive: number): number => lo + Math.floor(rng() * (hiInclusive - lo + 1));
export const rngPick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;

/** Standard-normal sample (Box–Muller). */
export function rngGauss(rng: Rng): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Endless shuffled deck: no repeat until every item was drawn once. */
export function makeDeck<T>(items: readonly T[], rng: Rng): () => T {
  let order: T[] = [];
  let last: T | undefined;
  return () => {
    if (order.length === 0) {
      order = [...items];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      if (order.length > 1 && order[order.length - 1] === last) [order[0], order[order.length - 1]] = [order[order.length - 1]!, order[0]!];
    }
    last = order.pop()!;
    return last;
  };
}
