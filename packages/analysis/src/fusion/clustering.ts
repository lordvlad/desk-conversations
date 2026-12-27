import { dot } from '../vec';

/**
 * Average-linkage agglomerative clustering of unit vectors by cosine similarity: repeatedly merges the two groups
 * with the highest mean pairwise cosine while that mean is ≥ `minMeanCos`. Returns groups of input indices
 * (each ascending; groups ordered by their smallest index). O(n³) worst case — fine for the ≤ 200-window pool.
 */
export function agglomerate(embs: readonly Float32Array[], minMeanCos: number): number[][] {
  const n = embs.length;
  const sim: Float64Array[] = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = dot(embs[i]!, embs[j]!);
      sim[i]![j] = s;
      sim[j]![i] = s;
    }
  }
  const groups: (number[] | undefined)[] = Array.from({ length: n }, (_, i) => [i]);
  for (;;) {
    let bi = -1;
    let bj = -1;
    let best = minMeanCos;
    for (let i = 0; i < n; i++) {
      if (!groups[i]) continue;
      for (let j = i + 1; j < n; j++) {
        if (!groups[j]) continue;
        const s = sim[i]![j]!;
        if (s >= best && (bi < 0 || s > best)) {
          best = s;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0) break;
    const gi = groups[bi]!;
    const gj = groups[bj]!;
    const ni = gi.length;
    const nj = gj.length;
    // Lance–Williams update for average linkage
    for (let k = 0; k < n; k++) {
      if (k === bi || k === bj || !groups[k]) continue;
      const s = (ni * sim[bi]![k]! + nj * sim[bj]![k]!) / (ni + nj);
      sim[bi]![k] = s;
      sim[k]![bi] = s;
    }
    groups[bi] = [...gi, ...gj].sort((x, y) => x - y);
    groups[bj] = undefined;
  }
  return groups.filter((g): g is number[] => g !== undefined);
}
