import { DEFAULT_IDLE_LOCK_MINUTES, IDLE_LOCK_EXTRA_KEY, createIdleLock, normalizeIdleMinutes, settingsStore } from '@dc/store';
import { vaultManager } from './manager';

/** Minutes of inactivity before a passphrase/passkey vault locks (`0` = never). */
export function readIdleLockMinutes(): number {
  return normalizeIdleMinutes(settingsStore.getState().getExtra<unknown>(IDLE_LOCK_EXTRA_KEY, DEFAULT_IDLE_LOCK_MINUTES));
}

export function writeIdleLockMinutes(minutes: number): void {
  settingsStore.getState().setExtra(IDLE_LOCK_EXTRA_KEY, normalizeIdleMinutes(minutes));
}

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;

/** Wires the idle lock to real user activity and tab visibility. Returns a stop function. */
export function startIdleLock(): () => void {
  const idle = createIdleLock({ vault: vaultManager, getMinutes: readIdleLockMinutes });
  const onActivity = () => idle.activity();
  const onVisibility = () => idle.visibility(document.visibilityState === 'hidden');
  for (const type of ACTIVITY_EVENTS) document.addEventListener(type, onActivity, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  const unsubscribe = settingsStore.subscribe((state, prev) => {
    if (state.extras[IDLE_LOCK_EXTRA_KEY] !== prev.extras[IDLE_LOCK_EXTRA_KEY]) idle.refresh();
  });
  return () => {
    for (const type of ACTIVITY_EVENTS) document.removeEventListener(type, onActivity, { capture: true });
    document.removeEventListener('visibilitychange', onVisibility);
    unsubscribe();
    idle.dispose();
  };
}
