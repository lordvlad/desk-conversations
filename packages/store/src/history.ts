import type { Participant, Segment, Session, Source, SoundEvent } from '@dc/core';
import { getDb } from './db';

export type SessionBundle = {
  session: Session;
  participants: Participant[];
  sources: Source[];
  /** sorted by `t0` */
  segments: Segment[];
  /** sorted by `t0` */
  soundEvents: SoundEvent[];
};

export type SessionListItem = {
  session: Session;
  /** number of segments whose text matches the query (only set when a query was given) */
  matchCount?: number;
};

export type ListSessionsOptions = {
  query?: string;
  limit?: number;
  /** upper bound of segments inspected by the text search across all sessions; default 100 000 */
  maxScannedSegments?: number;
};

export const DEFAULT_MAX_SCANNED_SEGMENTS = 100_000;

/** Case- and diacritic-insensitive comparison form. */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase();
}

/**
 * Sessions, newest first. With a `query`, a session is returned when its title matches or at least one of its
 * segments does (`matchCount` = matching segments). Segment text is scanned with a cursor, newest sessions first,
 * until `maxScannedSegments` have been inspected; older sessions beyond that budget are matched by title only.
 */
export async function listSessions(opts: ListSessionsOptions = {}): Promise<SessionListItem[]> {
  const db = getDb();
  const limit = opts.limit ?? Infinity;
  const needle = opts.query ? fold(opts.query.trim()) : '';
  if (!needle) {
    const sessions = await db.sessions.orderBy('startedAt').reverse().limit(limit).toArray();
    return sessions.map((session) => ({ session }));
  }

  const budget = opts.maxScannedSegments ?? DEFAULT_MAX_SCANNED_SEGMENTS;
  let scanned = 0;
  const out: SessionListItem[] = [];
  const sessions = await db.sessions.orderBy('startedAt').reverse().toArray();
  for (const session of sessions) {
    if (out.length >= limit) break;
    const titleMatch = fold(session.title).includes(needle);
    let matchCount = 0;
    if (scanned < budget) {
      await db.segments
        .where('sessionId')
        .equals(session.id)
        .until(() => scanned >= budget)
        .each((seg) => {
          scanned++;
          if (fold(seg.text).includes(needle)) matchCount++;
        });
    }
    if (titleMatch || matchCount > 0) out.push({ session, matchCount });
  }
  return out;
}

export async function getSessionBundle(id: string): Promise<SessionBundle | undefined> {
  const db = getDb();
  const session = await db.sessions.get(id);
  if (!session) return undefined;
  const [participants, sources, segments, soundEvents] = await Promise.all([
    db.participants.bulkGet(session.participantIds),
    db.sources.where('sessionId').equals(id).toArray(),
    db.segments.where('[sessionId+t0]').between([id, -Infinity], [id, Infinity]).toArray(),
    db.soundEvents.where('sessionId').equals(id).toArray(),
  ]);
  soundEvents.sort((a, b) => a.t0 - b.t0);
  return {
    session,
    participants: participants.filter((p): p is Participant => p !== undefined),
    sources,
    segments,
    soundEvents,
  };
}

export async function renameSession(id: string, title: string): Promise<void> {
  await getDb().sessions.update(id, { title });
}

/** Removes the session and all of its child rows (sources, segments, sound events, retrain events, recovery rows). */
export async function deleteSession(id: string): Promise<void> {
  const db = getDb();
  await db.transaction(
    'rw',
    [db.sessions, db.sources, db.segments, db.soundEvents, db.retrainEvents, db.recovery],
    async () => {
      await db.sources.where('sessionId').equals(id).delete();
      await db.segments.where('sessionId').equals(id).delete();
      await db.soundEvents.where('sessionId').equals(id).delete();
      await db.retrainEvents.where('sessionId').equals(id).delete();
      await db.recovery.where('sessionId').equals(id).delete();
      await db.sessions.delete(id);
    },
  );
}

/** Clears every session and its child rows. Regulars, voice profiles, credentials and presets are kept. */
export async function deleteAllHistory(): Promise<void> {
  const db = getDb();
  await db.transaction('rw', [db.sessions, db.sources, db.segments, db.soundEvents, db.retrainEvents], async () => {
    await Promise.all([
      db.sessions.clear(),
      db.sources.clear(),
      db.segments.clear(),
      db.soundEvents.clear(),
      db.retrainEvents.clear(),
    ]);
  });
}
