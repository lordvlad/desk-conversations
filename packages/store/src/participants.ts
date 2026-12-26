import type { Participant } from '@dc/core';
import { getDb } from './db';

/**
 * "Regulars": participants that persist across sessions (also the rows `getSessionBundle` resolves names from).
 * Note: deleting a participant here removes the name from past sessions that reference it.
 */
export async function upsertParticipant(participant: Participant): Promise<void> {
  await getDb().participants.put(participant);
}

export async function listParticipants(): Promise<Participant[]> {
  const rows = await getDb().participants.toArray();
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function deleteParticipant(id: string): Promise<void> {
  await getDb().participants.delete(id);
}
