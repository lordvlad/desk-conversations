import { newId } from '@dc/core';
import { getDb, type AssetKind, type AssetRecord } from './db';

/** Stores a user-provided font/image blob (not encrypted: it is the user's own appearance data). Returns the id. */
export async function putAsset(input: { kind: AssetKind; name: string; blob: Blob; mime?: string }): Promise<string> {
  const id = newId('asset-');
  await getDb().assets.put({
    id,
    kind: input.kind,
    name: input.name,
    mime: input.mime ?? input.blob.type,
    blob: input.blob,
    createdAt: Date.now(),
  });
  return id;
}

export function getAsset(id: string): Promise<AssetRecord | undefined> {
  return getDb().assets.get(id);
}

export async function deleteAsset(id: string): Promise<void> {
  await getDb().assets.delete(id);
}

/** Newest first. */
export async function listAssets(kind?: AssetKind): Promise<AssetRecord[]> {
  const all = await getDb().assets.toArray();
  return all.filter((a) => kind === undefined || a.kind === kind).sort((a, b) => b.createdAt - a.createdAt);
}
