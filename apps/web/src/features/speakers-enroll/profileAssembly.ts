import type { VoiceProfile } from '@dc/core';
import { buildProfileFromEmbeddings, calibrateEnrolled, similarPairs, type EnrolledSpeaker } from '@dc/analysis';

/** Fewer clean windows than this cannot describe a voice (6 s of clean speech is ≥ 7 windows). */
export const MIN_ENROLL_WINDOWS = 3;
/** Upper bound of the per-person embeddings that are kept in a stored profile (matches `buildProfileFromEmbeddings`). */
export const MAX_PROFILE_SAMPLES = 24;

export type PersonRecording = {
  participantId: string;
  name: string;
  /** clean-window embeddings recorded in this round */
  embeddings: readonly Float32Array[];
  /** the participant's current profile id (re-recording keeps it, and the profile's `createdAt`) */
  profileId?: string;
  /** `createdAt` of the profile that is being replaced */
  createdAt?: number;
};

/** An already stored voice that takes part in the cross-similarity (not rewritten). */
export type StoredVoice = { participantId: string; name: string; profile: VoiceProfile };

export type SimilarPair = { a: string; b: string; cos: number };

export type AssemblyResult = {
  /** one profile per recording, ready for `saveVoiceProfile` (`id` is the profile id; `tauAccept` is calibrated) */
  profiles: { participantId: string; profile: VoiceProfile }[];
  /** pairs of participant ids that sound alike; at least one of the two was recorded in this round */
  similar: SimilarPair[];
  /** participants that could not be enrolled (too few clean windows) */
  rejected: string[];
};

/**
 * Turns the recordings of one round into stored profiles (§5.3): the centroid + a bounded, diverse sample set per
 * person, `tauAccept` from the calibration against everybody else who is enrolled (the new people *and* the stored
 * voices of people who were not re-recorded), and the "sounds similar" pairs.
 */
export function assembleProfiles(input: {
  recordings: readonly PersonRecording[];
  stored: readonly StoredVoice[];
  now: number;
  newProfileId: () => string;
}): AssemblyResult {
  const rejected: string[] = [];
  const built: { rec: PersonRecording; centroid: Float32Array; samples: Float32Array[] }[] = [];
  for (const rec of input.recordings) {
    if (rec.embeddings.length < MIN_ENROLL_WINDOWS) {
      rejected.push(rec.participantId);
      continue;
    }
    built.push({ rec, ...buildProfileFromEmbeddings(rec.embeddings, MAX_PROFILE_SAMPLES) });
  }

  const fresh = new Set(built.map((b) => b.rec.participantId));
  const people: EnrolledSpeaker[] = [
    ...built.map((b) => ({ speakerId: b.rec.participantId, name: b.rec.name, centroid: b.centroid, samples: b.samples })),
    ...input.stored
      .filter((s) => !fresh.has(s.participantId))
      .map((s) => ({ speakerId: s.participantId, name: s.name, centroid: s.profile.centroid, samples: s.profile.samples })),
  ];

  const calibration = calibrateEnrolled(people);
  const profiles = built.map((b) => ({
    participantId: b.rec.participantId,
    profile: {
      id: b.rec.profileId ?? input.newProfileId(),
      name: b.rec.name,
      centroid: b.centroid,
      samples: b.samples,
      tauAccept: calibration[b.rec.participantId]!.tauAccept,
      createdAt: b.rec.createdAt ?? input.now,
      updatedAt: input.now,
    } satisfies VoiceProfile,
  }));

  const similar = similarPairs(people).filter((p) => fresh.has(p.a) || fresh.has(p.b));
  return { profiles, similar, rejected };
}
