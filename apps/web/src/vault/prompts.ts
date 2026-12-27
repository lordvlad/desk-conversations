import { createStore } from 'zustand/vanilla';

/**
 * Which vault dialogs are open. The dialogs themselves live in `features/vault` (rendered through `registerAppHost`);
 * non-UI code asks for them through the promise-returning functions below, so any screen can be interrupted.
 */
export type VaultPromptState = { unlock: boolean; acknowledge: boolean };

export const vaultPromptStore = createStore<VaultPromptState>(() => ({ unlock: false, acknowledge: false }));

type Waiters = ((ok: boolean) => void)[];
const waiters: Record<keyof VaultPromptState, Waiters> = { unlock: [], acknowledge: [] };

function open(kind: keyof VaultPromptState): Promise<boolean> {
  return new Promise((resolve) => {
    waiters[kind].push(resolve);
    vaultPromptStore.setState({ [kind]: true });
  });
}

/** Closes the dialog and resolves everyone who asked while it was open. */
export function settleVaultPrompt(kind: keyof VaultPromptState, ok: boolean): void {
  const pending = waiters[kind].splice(0);
  vaultPromptStore.setState({ [kind]: false });
  for (const resolve of pending) resolve(ok);
}

/** Opens the unlock modal; resolves `true` once unlocked, `false` when cancelled. */
export const requestUnlockPrompt = (): Promise<boolean> => open('unlock');

/** Opens the "key lives in this browser profile" acknowledgement; resolves `true` on Acknowledge. */
export const requestAcknowledgePrompt = (): Promise<boolean> => open('acknowledge');
