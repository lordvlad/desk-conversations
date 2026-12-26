import Dexie, { type Table } from 'dexie';
import type {
  CredentialRecord,
  Participant,
  Preset,
  RetrainEvent,
  Segment,
  Session,
  Source,
  SoundEvent,
} from '@dc/core';

export const DB_NAME = 'desk-conversations';

/** Encrypted voice profile at rest (§8). Only ids and timestamps are in the clear; see `crypto/voiceProfiles.ts`. */
export type VoiceProfileRecord = {
  id: string;
  ciphertext: ArrayBuffer;
  iv: ArrayBuffer;
  createdAt: number;
  updatedAt: number;
};

/** Key material row. `key` is a non-extractable CryptoKey persisted by structured clone. */
export type KeyRecord = { id: string; key: CryptoKey };

export type RecoveryKind = 'session' | 'participant' | 'source' | 'segment' | 'sound';

/**
 * Ephemeral crash buffer row. `id` is `<sessionId>:<kind>:<entityId>` so rows of different sessions never collide.
 * `data` is the structured-cloneable domain object of the given kind.
 */
export type RecoveryRow = {
  id: string;
  sessionId: string;
  kind: RecoveryKind;
  data: Session | Participant | Source | Segment | SoundEvent;
  updatedAt: number;
};

export type AssetKind = 'font' | 'image';
export type AssetRecord = {
  id: string;
  kind: AssetKind;
  name: string;
  mime: string;
  blob: Blob;
  createdAt: number;
};

/**
 * Single schema version for the whole project: every table that any phase needs exists from v1 on, so later
 * phases add code, never a Dexie version bump.
 */
export class DeskDB extends Dexie {
  sessions!: Table<Session, string>;
  participants!: Table<Participant, string>;
  voiceProfiles!: Table<VoiceProfileRecord, string>;
  sources!: Table<Source, string>;
  segments!: Table<Segment, string>;
  retrainEvents!: Table<RetrainEvent, string>;
  soundEvents!: Table<SoundEvent, string>;
  credentials!: Table<CredentialRecord, string>;
  presets!: Table<Preset, string>;
  keys!: Table<KeyRecord, string>;
  recovery!: Table<RecoveryRow, string>;
  assets!: Table<AssetRecord, string>;

  constructor(name = DB_NAME) {
    // Resolve the IndexedDB globals at construction time (not module load) so test environments that install
    // `fake-indexeddb/auto` in any import order work.
    const g = globalThis as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
    super(name, g.indexedDB && g.IDBKeyRange ? { indexedDB: g.indexedDB, IDBKeyRange: g.IDBKeyRange } : undefined);
    this.version(1).stores({
      sessions: 'id, startedAt',
      participants: 'id',
      voiceProfiles: 'id',
      sources: 'id, sessionId',
      segments: 'id, sessionId, [sessionId+t0], sourceId, speakerId',
      retrainEvents: 'id, sessionId',
      soundEvents: 'id, sessionId',
      credentials: 'id, &engineId',
      presets: 'id',
      keys: 'id',
      recovery: 'id, sessionId',
      assets: 'id',
    });
  }
}

let instance: DeskDB | undefined;

export function getDb(): DeskDB {
  instance ??= new DeskDB();
  return instance;
}

/** Closes the connection; the next `getDb()` reopens lazily. Data is kept. */
export function closeDb(): void {
  instance?.close();
  instance = undefined;
}

/** Deletes the whole database (the "delete all data" button and tests). */
export async function deleteDb(): Promise<void> {
  const db = getDb();
  instance = undefined;
  await db.delete();
}
