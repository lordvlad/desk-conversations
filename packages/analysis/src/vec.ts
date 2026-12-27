/** Small dense-vector helpers shared by the P3 slices (embeddings are plain `Float32Array`s). */

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export function norm(a: ArrayLike<number>): number {
  return Math.sqrt(dot(a, a));
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const d = norm(a) * norm(b);
  return d > 0 ? dot(a, b) / d : 0;
}

/** New L2-normalised copy (zero vector stays zero). */
export function normalized(a: ArrayLike<number>): Float32Array {
  const out = new Float32Array(a.length);
  const n = norm(a);
  if (n > 0) for (let i = 0; i < a.length; i++) out[i] = a[i]! / n;
  return out;
}

/** `Σ w_i · v_i` (weights default to 1), not normalised. */
export function weightedSum(vectors: readonly ArrayLike<number>[], weights?: readonly number[]): Float32Array {
  const dim = vectors[0]?.length ?? 0;
  const out = new Float32Array(dim);
  vectors.forEach((v, k) => {
    const w = weights?.[k] ?? 1;
    for (let i = 0; i < dim; i++) out[i]! += w * v[i]!;
  });
  return out;
}

/** L2-normalised weighted mean direction of unit vectors. */
export function meanDirection(vectors: readonly ArrayLike<number>[], weights?: readonly number[]): Float32Array {
  return normalized(weightedSum(vectors, weights));
}
