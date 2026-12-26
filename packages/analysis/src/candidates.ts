import type { Attribution, Candidate } from '@dc/core';

/**
 * Turns raw candidate scores into an `Attribution` (§5.5): sorted by p descending (ties keep input order), the
 * top `keep` candidates, renormalised so that Σp = 1 (uniform when every score is zero), plus
 * `top` / `p1` / `margin = p1 − p2` (p2 = 0 for a single candidate). Negative or non-finite scores count as 0.
 * The input is not modified.
 */
export function buildAttribution(raw: Candidate[], keep = 4): Attribution {
  if (raw.length === 0) throw new Error('buildAttribution needs at least one candidate');
  const score = (c: Candidate): number => (Number.isFinite(c.p) && c.p > 0 ? c.p : 0);
  const kept = raw
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, Math.max(1, keep));
  const sum = kept.reduce((acc, k) => acc + k.s, 0);
  const candidates: Candidate[] = kept.map((k) => ({ ...k.c, p: sum > 0 ? k.s / sum : 1 / kept.length }));
  const first = candidates[0]!;
  return {
    candidates,
    top: first.speakerId,
    p1: first.p,
    margin: first.p - (candidates[1]?.p ?? 0),
  };
}
