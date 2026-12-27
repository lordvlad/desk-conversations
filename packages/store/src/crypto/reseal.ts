import type { CredentialRecord } from '@dc/core';
import { getDb, type DeskDB, type VoiceProfileRecord } from '../db';
import { VaultManagerError } from './vaultErrors';

/**
 * Re-encrypts every sealed row (credentials: aad = engineId; voice profiles: aad = `voiceProfile:<id>`, exactly the
 * contexts of `credentials.ts` / `voiceProfiles.ts`) from `oldKey` to `newKey`.
 *
 * All-or-nothing: WebCrypto is async and an IndexedDB transaction auto-commits when it idles, so the work is
 * split in three steps — (1) snapshot the rows, (2) decrypt + re-encrypt in memory, (3) ONE read-write
 * transaction that first verifies the rows are still the snapshot (else `reseal-conflict`, retried) and then writes
 * every row. Any throw in (3) aborts the transaction, leaving all rows under `oldKey`.
 */
export type ResealOptions = {
  db?: DeskDB;
  subtle?: SubtleCrypto;
  /** how often to retry when another tab changed rows between snapshot and write (default 3) */
  attempts?: number;
  /** test seam: called inside the write transaction after each row was put; throwing aborts everything */
  afterPut?: (written: number) => void | Promise<void>;
};

export type ResealResult = { credentials: number; voiceProfiles: number };

const encoder = new TextEncoder();
const IV_BYTES = 12;

const credentialAad = (row: CredentialRecord) => row.engineId;
const voiceAad = (row: VoiceProfileRecord) => `voiceProfile:${row.id}`;

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

type Sealable = { id: string; ciphertext: ArrayBuffer; iv: ArrayBuffer };

async function reencrypt<T extends Sealable>(
  rows: readonly T[],
  aad: (row: T) => string,
  oldKey: CryptoKey,
  newKey: CryptoKey,
  subtle: SubtleCrypto,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (const row of rows) {
    try {
      const additionalData = encoder.encode(aad(row));
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: row.iv, additionalData }, oldKey, row.ciphertext);
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, newKey, plain);
      out.push({ ...row, ciphertext, iv: iv.buffer });
    } catch (e) {
      throw new VaultManagerError('reseal-failed', `Could not re-encrypt ${what} "${row.id}"`, { cause: e });
    }
  }
  return out;
}

function unchanged<T extends Sealable>(before: readonly T[], now: readonly T[]): boolean {
  if (before.length !== now.length) return false;
  const byId = new Map(now.map((r) => [r.id, r]));
  return before.every((r) => {
    const cur = byId.get(r.id);
    return cur !== undefined && sameBytes(cur.iv, r.iv) && sameBytes(cur.ciphertext, r.ciphertext);
  });
}

export async function resealAll(oldKey: CryptoKey, newKey: CryptoKey, options: ResealOptions = {}): Promise<ResealResult> {
  const db = options.db ?? getDb();
  const subtle = options.subtle ?? crypto.subtle;
  const attempts = options.attempts ?? 3;
  for (let attempt = 1; ; attempt++) {
    try {
      const [credBefore, voiceBefore] = await db.transaction('r', db.credentials, db.voiceProfiles, () =>
        Promise.all([db.credentials.toArray(), db.voiceProfiles.toArray()]),
      );
      const credAfter = await reencrypt(credBefore, credentialAad, oldKey, newKey, subtle, 'credential');
      const voiceAfter = await reencrypt(voiceBefore, voiceAad, oldKey, newKey, subtle, 'voice profile');

      await db.transaction('rw', db.credentials, db.voiceProfiles, async () => {
        const [credNow, voiceNow] = await Promise.all([db.credentials.toArray(), db.voiceProfiles.toArray()]);
        if (!unchanged(credBefore, credNow) || !unchanged(voiceBefore, voiceNow)) {
          throw new VaultManagerError('reseal-conflict', 'Stored keys changed while they were being re-encrypted');
        }
        let written = 0;
        for (const row of credAfter) {
          await db.credentials.put(row);
          await options.afterPut?.(++written);
        }
        for (const row of voiceAfter) {
          await db.voiceProfiles.put(row);
          await options.afterPut?.(++written);
        }
      });
      return { credentials: credAfter.length, voiceProfiles: voiceAfter.length };
    } catch (e) {
      if (e instanceof VaultManagerError && e.code === 'reseal-conflict' && attempt < attempts) continue;
      throw e instanceof VaultManagerError ? e : new VaultManagerError('reseal-failed', 'Re-encrypting the stored data failed; nothing was changed', { cause: e });
    }
  }
}
