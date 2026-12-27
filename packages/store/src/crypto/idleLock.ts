import type { VaultMode } from './vaultMeta';

/** settings extra key: minutes of inactivity before the vault locks; `0` = never */
export const IDLE_LOCK_EXTRA_KEY = 'vault.idleLockMinutes';
export const IDLE_LOCK_OPTIONS: readonly number[] = [0, 1, 5, 15, 30, 60];
export const DEFAULT_IDLE_LOCK_MINUTES = 15;

export function normalizeIdleMinutes(value: unknown): number {
  return typeof value === 'number' && IDLE_LOCK_OPTIONS.includes(value) ? value : DEFAULT_IDLE_LOCK_MINUTES;
}

export type IdleClock = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const realClock: IdleClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as Parameters<typeof globalThis.clearTimeout>[0]),
};

/** The slice of `VaultManager` the idle lock drives. */
export interface IdleLockTarget {
  getSnapshot(): { mode: VaultMode; state: 'locked' | 'unlocked' };
  subscribe(listener: () => void): () => void;
  lock(): void;
}

export type IdleLockOptions = {
  vault: IdleLockTarget;
  /** re-read on every arm; see {@link normalizeIdleMinutes} */
  getMinutes(): number;
  clock?: IdleClock;
};

export type IdleLock = {
  /** call on pointerdown / keydown / touchstart */
  activity(): void;
  /** call on `visibilitychange`; hidden for longer than the idle time locks on return */
  visibility(hidden: boolean): void;
  /** call when the configured minutes changed */
  refresh(): void;
  dispose(): void;
};

/**
 * Locks the vault after `getMinutes()` of inactivity. Only an unlocked passphrase/passkey vault is armed (the local
 * key is not lockable). Frequent activity only stamps a timestamp; one timer re-checks the elapsed time when it fires,
 * so a sleeping laptop or throttled background timer still locks as soon as the code runs again.
 */
export function createIdleLock(options: IdleLockOptions): IdleLock {
  const { vault } = options;
  const clock = options.clock ?? realClock;
  let timer: unknown;
  let lastActivity = clock.now();
  let hiddenAt: number | null = null;
  let armed = false;

  const ms = () => normalizeIdleMinutes(options.getMinutes()) * 60_000;
  const shouldArm = () => {
    const snap = vault.getSnapshot();
    return snap.mode !== 'local' && snap.state === 'unlocked' && ms() > 0;
  };
  const disarm = () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    armed = false;
  };
  const fire = () => {
    timer = undefined;
    if (!shouldArm()) return disarm();
    const remaining = ms() - (clock.now() - lastActivity);
    if (remaining <= 0) {
      disarm();
      vault.lock();
    } else {
      timer = clock.setTimeout(fire, remaining);
    }
  };
  const arm = () => {
    disarm();
    if (!shouldArm()) return;
    armed = true;
    lastActivity = clock.now();
    timer = clock.setTimeout(fire, ms());
  };

  const unsubscribe = vault.subscribe(() => {
    if (shouldArm() !== armed) arm();
  });
  arm();

  const activity = () => {
    if (!armed) return;
    const now = clock.now();
    if (now - lastActivity >= ms()) {
      disarm();
      vault.lock();
      return;
    }
    lastActivity = now;
  };

  return {
    activity,
    visibility(hidden) {
      if (hidden) {
        hiddenAt = clock.now();
        return;
      }
      const since = hiddenAt;
      hiddenAt = null;
      if (armed && since !== null && clock.now() - since >= ms()) {
        disarm();
        vault.lock();
        return;
      }
      activity();
    },
    refresh: arm,
    dispose() {
      unsubscribe();
      disarm();
    },
  };
}
