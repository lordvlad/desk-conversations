import { describe, expect, test } from 'bun:test';
import { createIdleLock, DEFAULT_IDLE_LOCK_MINUTES, IDLE_LOCK_OPTIONS, normalizeIdleMinutes, type IdleLockTarget } from './idleLock';
import { fakeClock } from './testkit';
import type { VaultMode } from './vaultMeta';

const MIN = 60_000;

function fakeVault(mode: VaultMode = 'passphrase') {
  let state: 'locked' | 'unlocked' = 'unlocked';
  let currentMode = mode;
  const listeners = new Set<() => void>();
  let snap: { mode: VaultMode; state: 'locked' | 'unlocked' } = { mode: currentMode, state };
  const emit = () => {
    snap = { mode: currentMode, state };
    for (const l of listeners) l();
  };
  const vault: IdleLockTarget & { locks: number; unlock(): void; setMode(m: VaultMode): void } = {
    locks: 0,
    getSnapshot: () => snap,
    subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)),
    lock() {
      vault.locks++;
      state = 'locked';
      emit();
    },
    unlock() {
      state = 'unlocked';
      emit();
    },
    setMode(m) {
      currentMode = m;
      emit();
    },
  };
  return vault;
}

describe('idle lock (injected clock)', () => {
  test('locks after the configured idle time, not before', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    createIdleLock({ vault, getMinutes: () => 5, clock });
    clock.advance(4.9 * MIN);
    expect(vault.locks).toBe(0);
    clock.advance(0.2 * MIN);
    expect(vault.locks).toBe(1);
    expect(vault.getSnapshot().state).toBe('locked');
  });

  test('pointer/keyboard activity resets the countdown', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    const idle = createIdleLock({ vault, getMinutes: () => 5, clock });
    clock.advance(4 * MIN);
    idle.activity();
    clock.advance(4 * MIN);
    expect(vault.locks).toBe(0);
    idle.activity();
    clock.advance(4.9 * MIN);
    expect(vault.locks).toBe(0);
    clock.advance(0.2 * MIN);
    expect(vault.locks).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  test('0 minutes = never; local mode and a locked vault are never armed', () => {
    const clock = fakeClock();
    const never = fakeVault();
    createIdleLock({ vault: never, getMinutes: () => 0, clock });
    const local = fakeVault('local');
    createIdleLock({ vault: local, getMinutes: () => 1, clock });
    expect(clock.pending()).toBe(0);
    clock.advance(10 * 60 * MIN);
    expect(never.locks + local.locks).toBe(0);
  });

  test('arms when the vault is unlocked later and disarms when it is locked manually', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    createIdleLock({ vault, getMinutes: () => 1, clock });
    vault.lock();
    expect(vault.locks).toBe(1);
    expect(clock.pending()).toBe(0);
    clock.advance(5 * MIN);
    vault.unlock();
    expect(clock.pending()).toBe(1);
    clock.advance(0.9 * MIN);
    expect(vault.locks).toBe(1);
    clock.advance(0.2 * MIN);
    expect(vault.locks).toBe(2);
  });

  test('switching to local mode disarms the lock', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    createIdleLock({ vault, getMinutes: () => 1, clock });
    vault.setMode('local');
    expect(clock.pending()).toBe(0);
    clock.advance(5 * MIN);
    expect(vault.locks).toBe(0);
  });

  test('a tab hidden for longer than the idle time locks on return, even if its timer was frozen', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    const idle = createIdleLock({ vault, getMinutes: () => 5, clock });
    clock.advance(MIN);
    idle.visibility(true);
    clock.set(clock.now() + 6 * MIN); // laptop asleep: timers did not run
    idle.visibility(false);
    expect(vault.locks).toBe(1);
  });

  test('a short absence does not lock and counts as activity', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    const idle = createIdleLock({ vault, getMinutes: () => 5, clock });
    idle.visibility(true);
    clock.advance(2 * MIN);
    idle.visibility(false);
    clock.advance(4 * MIN);
    expect(vault.locks).toBe(0);
    clock.advance(1.5 * MIN);
    expect(vault.locks).toBe(1);
  });

  test('activity after a long gap (frozen timers) locks instead of resetting', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    const idle = createIdleLock({ vault, getMinutes: () => 5, clock });
    clock.set(clock.now() + 30 * MIN);
    idle.activity();
    expect(vault.locks).toBe(1);
  });

  test('refresh() applies a changed setting', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    let minutes = 15;
    const idle = createIdleLock({ vault, getMinutes: () => minutes, clock });
    minutes = 1;
    idle.refresh();
    clock.advance(1.1 * MIN);
    expect(vault.locks).toBe(1);
  });

  test('dispose() stops everything', () => {
    const clock = fakeClock();
    const vault = fakeVault();
    const idle = createIdleLock({ vault, getMinutes: () => 1, clock });
    idle.dispose();
    clock.advance(10 * MIN);
    expect(vault.locks).toBe(0);
  });

  test('normalizeIdleMinutes accepts the offered values and defaults to 15', () => {
    expect(IDLE_LOCK_OPTIONS).toEqual([0, 1, 5, 15, 30, 60]);
    for (const v of IDLE_LOCK_OPTIONS) expect(normalizeIdleMinutes(v)).toBe(v);
    for (const bad of [undefined, null, 7, -1, '5', NaN]) expect(normalizeIdleMinutes(bad)).toBe(DEFAULT_IDLE_LOCK_MINUTES);
    expect(DEFAULT_IDLE_LOCK_MINUTES).toBe(15);
  });
});
