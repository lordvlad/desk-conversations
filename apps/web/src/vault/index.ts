import { useSyncExternalStore } from 'react';
import type { VaultSnapshot } from '@dc/store';
import { vaultManager } from './manager';
import { requestAcknowledgePrompt } from './prompts';

export { vaultManager } from './manager';
export { vaultErrorKey } from './errors';
export { readIdleLockMinutes, startIdleLock, writeIdleLockMinutes } from './idle';
export { requestAcknowledgePrompt, requestUnlockPrompt, settleVaultPrompt, vaultPromptStore } from './prompts';

/** Reactive vault state: `{ mode, state, unlockedAt, localAckAt, loaded }`. */
export function useVault(): VaultSnapshot {
  return useSyncExternalStore(vaultManager.subscribe, vaultManager.getSnapshot, vaultManager.getSnapshot);
}

/**
 * Call before saving a secret. Resolves `true` when the vault is unlocked (asking the user to unlock if needed) AND
 * either a passphrase/passkey protects it or the user acknowledged that the local key lives in this browser profile
 * (asking once, recording `localAckAt`). Resolves `false` when the user cancels either dialog.
 */
export async function ensureVaultReady(): Promise<boolean> {
  try {
    await vaultManager.load();
    await vaultManager.getKey();
  } catch {
    return false;
  }
  const { mode, localAckAt } = vaultManager.getSnapshot();
  if (mode !== 'local' || localAckAt !== null) return true;
  if (!(await requestAcknowledgePrompt())) return false;
  try {
    await vaultManager.useLocalKey({ acknowledged: true });
    return true;
  } catch {
    return false;
  }
}
