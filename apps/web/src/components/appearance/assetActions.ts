import { deleteAsset, getAsset, listPresets, putAsset, settingsStore } from '@dc/store';
import { referencedAssetIds } from './presets';

/** Stores a user file (font / image) in IndexedDB and returns its asset id. */
export function storeAsset(kind: 'font' | 'image', file: File, mime: string): Promise<string> {
  return putAsset({ kind, name: file.name, blob: file, mime });
}

/** Deletes `id` unless the current appearance or any saved preset still uses it. Never throws. */
export async function discardAssetIfUnused(id: string): Promise<void> {
  if (!id) return;
  try {
    const used = referencedAssetIds([{ appearance: settingsStore.getState().appearance }, ...(await listPresets())]);
    if (!used.has(id)) await deleteAsset(id);
  } catch {
    // leftover blobs are harmless; never block the UI on cleanup
  }
}

export async function assetName(id: string): Promise<string | undefined> {
  if (!id) return undefined;
  try {
    return (await getAsset(id))?.name;
  } catch {
    return undefined;
  }
}
