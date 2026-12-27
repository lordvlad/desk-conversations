import type { Participant } from '@dc/core';
import { deleteAllVoiceProfiles, deleteVoiceProfile, settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';
import { rosterStore } from '../../state/roster';
import { ATTRIBUTION_SETTINGS } from '../speakers/api';

/** `true` once the user agreed to storing voiceprints (the flag lives in the settings extras). */
export const hasVoiceConsent = (): boolean => settingsStore.getState().getExtra<boolean>(ATTRIBUTION_SETTINGS.consent, false) === true;

export const useVoiceConsent = (): boolean => useSettings((s) => s.extras[ATTRIBUTION_SETTINGS.consent] === true);

export const grantVoiceConsent = (): void => settingsStore.getState().setExtra(ATTRIBUTION_SETTINGS.consent, true);

const withoutProfile = (p: Participant): Participant => {
  const { profileId: _removed, ...rest } = p;
  return rest;
};

/** Deletes the stored voiceprint of one participant and clears the link. */
export async function deleteParticipantVoice(participant: Participant): Promise<void> {
  if (participant.profileId) await deleteVoiceProfile(participant.profileId);
  // read the latest roster entry: the passed object may be stale
  const current = rosterStore.getState().participants.find((p) => p.id === participant.id) ?? participant;
  await rosterStore.getState().upsert(withoutProfile(current));
}

/** Deletes a stored profile by id (also profiles whose participant no longer exists) and unlinks every participant using it. */
export async function deleteStoredProfile(profileId: string): Promise<void> {
  await deleteVoiceProfile(profileId);
  for (const p of rosterStore.getState().participants) {
    if (p.profileId === profileId) await rosterStore.getState().upsert(withoutProfile(p));
  }
}

/** Biometric data: deletes every voiceprint, unlinks all participants and withdraws the consent. */
export async function deleteAllVoices(): Promise<void> {
  await deleteAllVoiceProfiles();
  for (const p of rosterStore.getState().participants) {
    if (p.profileId) await rosterStore.getState().upsert(withoutProfile(p));
  }
  settingsStore.getState().setExtra(ATTRIBUTION_SETTINGS.consent, false);
}
