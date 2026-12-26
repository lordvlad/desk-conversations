import type { Credential, CredentialRecord } from '@dc/core';
import { getDb } from '../db';
import { openJson, sealJson } from './vault';

/** Engine id is the AAD: a row copied under another engine's id fails to decrypt. */
const aad = (engineId: string) => engineId;

/** Stores (or replaces) the encrypted credential of an engine; `kind: 'none'` deletes it. */
export async function saveCredential(engineId: string, cred: Credential): Promise<void> {
  if (cred.kind === 'none') {
    await deleteCredential(engineId);
    return;
  }
  const { ciphertext, iv } = await sealJson(cred, aad(engineId));
  const record: CredentialRecord = {
    id: engineId,
    engineId,
    kind: cred.kind,
    ciphertext,
    iv,
    createdAt: Date.now(),
    ...(cred.kind === 'oauth' && cred.expiresAt !== undefined ? { expiresAt: cred.expiresAt } : {}),
  };
  const db = getDb();
  await db.transaction('rw', db.credentials, async () => {
    // `engineId` is a unique index: drop any row stored under a different primary key first
    await db.credentials.where('engineId').equals(engineId).delete();
    await db.credentials.put(record);
  });
}

/** Decrypts the credential; `undefined` when none is stored; throws `VaultError` when it cannot be decrypted. */
export async function getCredential(engineId: string): Promise<Credential | undefined> {
  const row = await getDb().credentials.where('engineId').equals(engineId).first();
  if (!row) return undefined;
  return openJson<Credential>(row.ciphertext, row.iv, aad(engineId));
}

export async function deleteCredential(engineId: string): Promise<void> {
  await getDb().credentials.where('engineId').equals(engineId).delete();
}

export type CredentialSummary = { engineId: string; kind: 'apiKey' | 'oauth'; createdAt: number; expiresAt?: number };

/** What is stored, without any secret. */
export async function listCredentialEngines(): Promise<CredentialSummary[]> {
  const rows = await getDb().credentials.toArray();
  return rows
    .map((r) => ({
      engineId: r.engineId,
      kind: r.kind,
      createdAt: r.createdAt,
      ...(r.expiresAt !== undefined ? { expiresAt: r.expiresAt } : {}),
    }))
    .sort((a, b) => a.engineId.localeCompare(b.engineId));
}

export async function deleteAllCredentials(): Promise<void> {
  await getDb().credentials.clear();
}
