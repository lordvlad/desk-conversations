import { describe, expect, test } from 'bun:test';
import { cosine, normalized } from '@dc/analysis';
import { assembleProfiles, MIN_ENROLL_WINDOWS, type PersonRecording } from './profileAssembly';

/** deterministic pseudo-noise in [−1, 1) */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/** `n` unit vectors of dimension 16 scattered around `base` (noise amplitude `spread`). */
function around(base: number[], n: number, spread: number, seed: number): Float32Array[] {
  const rnd = lcg(seed);
  return Array.from({ length: n }, () => normalized(base.map((v) => v + spread * rnd())));
}

const axis = (i: number): number[] => Array.from({ length: 16 }, (_, k) => (k === i ? 1 : 0));
const mix = (i: number, j: number, wj: number): number[] => axis(i).map((v, k) => v + wj * axis(j)[k]!);

const rec = (id: string, embeddings: Float32Array[], extra: Partial<PersonRecording> = {}): PersonRecording => ({
  participantId: id,
  name: id.toUpperCase(),
  embeddings,
  ...extra,
});

let counter = 0;
const newProfileId = () => `vp_${++counter}`;

describe('assembleProfiles', () => {
  test('builds one calibrated profile per person; distinct voices raise no warning', () => {
    const out = assembleProfiles({
      recordings: [rec('a', around(axis(0), 12, 0.2, 1)), rec('b', around(axis(5), 12, 0.2, 2))],
      stored: [],
      now: 1000,
      newProfileId,
    });
    expect(out.rejected).toEqual([]);
    expect(out.similar).toEqual([]);
    expect(out.profiles.map((p) => p.participantId)).toEqual(['a', 'b']);
    for (const { profile } of out.profiles) {
      expect(profile.createdAt).toBe(1000);
      expect(profile.updatedAt).toBe(1000);
      expect(profile.samples.length).toBeGreaterThan(0);
      expect(profile.samples.length).toBeLessThanOrEqual(24);
      expect(Number.isFinite(profile.tauAccept)).toBe(true);
      expect(profile.tauAccept).toBeLessThan(1);
      expect(Math.hypot(...profile.centroid)).toBeCloseTo(1, 4);
    }
    expect(out.profiles[0]!.profile.id).not.toBe(out.profiles[1]!.profile.id);
  });

  test('near-identical voices are reported as a similar pair (most similar first)', () => {
    const out = assembleProfiles({
      recordings: [
        rec('a', around(axis(0), 10, 0.05, 3)),
        rec('b', around(mix(0, 1, 0.05), 10, 0.05, 4)),
        rec('c', around(axis(9), 10, 0.05, 5)),
      ],
      stored: [],
      now: 1,
      newProfileId,
    });
    expect(out.similar).toHaveLength(1);
    expect(new Set([out.similar[0]!.a, out.similar[0]!.b])).toEqual(new Set(['a', 'b']));
    expect(out.similar[0]!.cos).toBeGreaterThan(0.9);
  });

  test('re-recording keeps the profile id and creation date; a stored voice joins the comparison only', () => {
    const storedA = assembleProfiles({
      recordings: [rec('a', around(axis(0), 10, 0.05, 6))],
      stored: [],
      now: 10,
      newProfileId,
    }).profiles[0]!.profile;

    const out = assembleProfiles({
      recordings: [rec('b', around(mix(0, 1, 0.05), 10, 0.05, 7), { profileId: 'vp_keep', createdAt: 5 })],
      stored: [{ participantId: 'a', name: 'A', profile: storedA }],
      now: 99,
      newProfileId,
    });
    expect(out.profiles).toHaveLength(1);
    expect(out.profiles[0]!.profile).toMatchObject({ id: 'vp_keep', createdAt: 5, updatedAt: 99, name: 'B' });
    expect(out.similar).toHaveLength(1);
    expect(cosine(out.profiles[0]!.profile.centroid, storedA.centroid)).toBeGreaterThan(0.9);
  });

  test('a stored voice that is re-recorded is not counted twice', () => {
    const old = assembleProfiles({ recordings: [rec('a', around(axis(0), 10, 0.1, 8))], stored: [], now: 1, newProfileId }).profiles[0]!
      .profile;
    const out = assembleProfiles({
      recordings: [rec('a', around(axis(0), 10, 0.1, 9), { profileId: old.id, createdAt: old.createdAt })],
      stored: [{ participantId: 'a', name: 'A', profile: old }],
      now: 2,
      newProfileId,
    });
    expect(out.similar).toEqual([]);
    expect(out.profiles[0]!.profile.id).toBe(old.id);
  });

  test('too few windows are rejected instead of enrolled', () => {
    const out = assembleProfiles({
      recordings: [rec('a', around(axis(0), MIN_ENROLL_WINDOWS - 1, 0.1, 10)), rec('b', around(axis(2), 8, 0.1, 11))],
      stored: [],
      now: 1,
      newProfileId,
    });
    expect(out.rejected).toEqual(['a']);
    expect(out.profiles.map((p) => p.participantId)).toEqual(['b']);
  });
});
