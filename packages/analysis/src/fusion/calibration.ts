import type { EnrolledSpeaker, Platt } from '../speakers/contracts';
import { cosine, dot, meanDirection, normalized } from '../vec';
import { DEFAULT_PLATT, FUSION_TUNING } from './defaults';
import { fitPlatt, tauFor } from './platt';

export type EnrolledCalibration = {
  platt: Platt;
  /** cosine at which calibrated P(same) = 0.8 */
  tauAccept: number;
  /** mean leave-one-out cosine of the person's own samples to the centroid of their other samples (1 when < 2 samples) */
  selfMean: number;
  /** highest cosine of any other enrolled person's sample to this person's centroid (0 when nobody else is enrolled) */
  crossMax: number;
};

/**
 * Turns the embeddings recorded for one person into a stored profile: the L2-normalised mean direction of all of them
 * plus a diverse, bounded subset (the most central one first, then farthest-point picks; with many windows the least
 * central 10 % are never picked so one noisy window cannot become a protected sample).
 */
export function buildProfileFromEmbeddings(
  embs: readonly Float32Array[],
  maxSamples = 24,
): { centroid: Float32Array; samples: Float32Array[] } {
  const centroid = meanDirection(embs);
  if (embs.length <= maxSamples) return { centroid, samples: embs.map((e) => normalized(e)) };

  const scored = embs.map((e, i) => ({ e: normalized(e), i, c: dot(normalized(e), centroid) }));
  scored.sort((x, y) => y.c - x.c || x.i - y.i);
  const pool = scored.slice(0, Math.max(maxSamples, Math.ceil(scored.length * 0.9)));
  const chosen = [pool[0]!];
  // maxSim[k] = highest cosine of pool[k] to any chosen sample
  const maxSim = pool.map((p) => dot(p.e, chosen[0]!.e));
  const taken = new Set<number>([0]);
  while (chosen.length < maxSamples) {
    let bi = -1;
    for (let k = 0; k < pool.length; k++) {
      if (!taken.has(k) && (bi < 0 || maxSim[k]! < maxSim[bi]!)) bi = k;
    }
    if (bi < 0) break;
    taken.add(bi);
    const pick = pool[bi]!;
    chosen.push(pick);
    for (let k = 0; k < pool.length; k++) maxSim[k] = Math.max(maxSim[k]!, dot(pool[k]!.e, pick.e));
  }
  return { centroid, samples: chosen.sort((x, y) => x.i - y.i).map((c) => c.e) };
}

/** leave-one-out cosines of each sample to the normalised mean of the others */
function leaveOneOut(samples: readonly Float32Array[]): number[] {
  if (samples.length < 2) return [];
  const dim = samples[0]!.length;
  const sum = new Float32Array(dim);
  for (const s of samples) for (let i = 0; i < dim; i++) sum[i]! += s[i]!;
  const out: number[] = [];
  const rest = new Float32Array(dim);
  for (const s of samples) {
    for (let i = 0; i < dim; i++) rest[i] = sum[i]! - s[i]!;
    out.push(cosine(s, rest));
  }
  return out;
}

/**
 * Per enrolled speaker: positives = leave-one-out self cosines, negatives = cosines of the other people's samples to
 * this person's centroid (their centroid when they have no samples); Platt regularised toward `defaultPlatt`, so a
 * single enrolled person (no negatives) simply gets the default. Keyed by `speakerId`.
 */
export function calibrateEnrolled(
  people: readonly EnrolledSpeaker[],
  defaultPlatt: Platt = DEFAULT_PLATT,
): Record<string, EnrolledCalibration> {
  const out: Record<string, EnrolledCalibration> = {};
  for (const me of people) {
    const positives = leaveOneOut(me.samples);
    const negatives: number[] = [];
    for (const other of people) {
      if (other === me || other.speakerId === me.speakerId) continue;
      const theirs = other.samples.length > 0 ? other.samples : [other.centroid];
      for (const s of theirs) negatives.push(cosine(s, me.centroid));
    }
    const platt = fitPlatt(positives, negatives, defaultPlatt, FUSION_TUNING.plattPriorWeight);
    out[me.speakerId] = {
      platt,
      tauAccept: tauFor(platt, FUSION_TUNING.tauAcceptP),
      selfMean: positives.length ? positives.reduce((a, b) => a + b, 0) / positives.length : 1,
      crossMax: negatives.length ? Math.max(...negatives) : 0,
    };
  }
  return out;
}

/** cosine between the centroids of every pair: `result[a][b]` (self = 1) */
export function pairwiseSimilarity(people: readonly EnrolledSpeaker[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const a of people) {
    const row: Record<string, number> = {};
    for (const b of people) row[b.speakerId] = a === b ? 1 : cosine(a.centroid, b.centroid);
    out[a.speakerId] = row;
  }
  return out;
}

/**
 * Unordered pairs whose centroid cosine reaches `threshold`, most similar first. The default threshold is the
 * cosine at which the default calibration gives P(same) = 0.2 ("these two sound alike" warning of §5.3).
 */
export function similarPairs(
  people: readonly EnrolledSpeaker[],
  threshold: number = tauFor(DEFAULT_PLATT, FUSION_TUNING.similarPairP),
): { a: string; b: string; cos: number }[] {
  const pairs: { a: string; b: string; cos: number }[] = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const c = cosine(people[i]!.centroid, people[j]!.centroid);
      if (c >= threshold) pairs.push({ a: people[i]!.speakerId, b: people[j]!.speakerId, cos: c });
    }
  }
  return pairs.sort((x, y) => y.cos - x.cos);
}
