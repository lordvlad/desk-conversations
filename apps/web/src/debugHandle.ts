import { registerEngine } from '@dc/engines';
import { settingsStore, transcriptStore } from '@dc/store';
import { vaultManager } from './vault';
import { getActiveSession, sessionStatusStore } from './session';
import { rosterStore } from './state/roster';

/**
 * Opt-in developer handle: `localStorage.setItem('dc.debug', '1')` exposes `window.__dc` (stores + active session)
 * for manual debugging and browser smoke tests. Nothing is sent anywhere.
 */
export function installDebugHandle(): void {
  try {
    if (localStorage.getItem('dc.debug') !== '1') return;
  } catch {
    return;
  }
  Object.assign(window, { __dc: { transcriptStore, settingsStore, sessionStatusStore, rosterStore, getActiveSession, registerEngine, vault: vaultManager } });
}
