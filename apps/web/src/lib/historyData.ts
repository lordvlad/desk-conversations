import { getDb } from '@dc/store';

/** Number of stored segments per session id (index count: no segment text is loaded). */
export async function countSegments(sessionIds: readonly string[]): Promise<Record<string, number>> {
  const db = getDb();
  const counts = await Promise.all(sessionIds.map((id) => db.segments.where('sessionId').equals(id).count()));
  return Object.fromEntries(sessionIds.map((id, i) => [id, counts[i] ?? 0]));
}
