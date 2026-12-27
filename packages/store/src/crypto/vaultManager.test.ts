import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { closeDb, deleteDb, getDb } from '../db';
import { getCredential, listCredentialEngines, saveCredential } from './credentials';
import { setKeyProvider, createLocalKeyProvider, seal, open, VaultError } from './vault';
import { VaultManager, type VaultBroadcast, type VaultManagerDeps } from './vaultManager';
import { VAULT_META_KEY } from './vaultMeta';
import { fakeAuthenticator, fakeClock, memoryStorage, sampleVoiceProfile, seedData, type FakeAuthenticator, type MemoryStorage } from './testkit';
import { getVoiceProfile, listVoiceProfiles } from './voiceProfiles';

const PASS = 'correct horse battery';
const ITER = 1000;

type Rig = { manager: VaultManager; storage: MemoryStorage; authenticator: FakeAuthenticator; clock: ReturnType<typeof fakeClock> };

/** A "browser session": new manager over the same persistent storage/IndexedDB/authenticator. */
function boot(shared?: Pick<Rig, 'storage' | 'authenticator' | 'clock'>, extra: VaultManagerDeps = {}): Rig {
  const storage = shared?.storage ?? memoryStorage();
  const authenticator = shared?.authenticator ?? fakeAuthenticator();
  const clock = shared?.clock ?? fakeClock();
  const manager = new VaultManager({
    storage,
    now: clock.now,
    pbkdf2Iterations: ITER,
    passkey: { container: authenticator, rpId: 'localhost' },
    ...extra,
  });
  setKeyProvider(manager);
  return { manager, storage, authenticator, clock };
}

async function readsEverything() {
  expect(await getCredential('deepgram')).toEqual({ kind: 'apiKey', apiKey: 'dg-secret-key' });
  expect(await getCredential('azure')).toMatchObject({ kind: 'oauth', accessToken: 'tok-secret' });
  expect(await getVoiceProfile('vp1')).toEqual(sampleVoiceProfile());
}

const storedMeta = (s: MemoryStorage) => JSON.parse(s.data.get(VAULT_META_KEY)!) as Record<string, any>;

beforeEach(async () => {
  setKeyProvider(createLocalKeyProvider());
  await deleteDb();
});
afterEach(() => setKeyProvider(createLocalKeyProvider()));
afterAll(() => closeDb());

describe('VaultManager: load and initial state', () => {
  test('no metadata: local mode, unlocked, key provider works like the default one', async () => {
    const { manager } = boot();
    expect(manager.getSnapshot()).toMatchObject({ loaded: false, mode: 'local', state: 'unlocked', localAckAt: null });
    await manager.load();
    expect(manager.getSnapshot()).toMatchObject({ loaded: true, mode: 'local', state: 'unlocked' });
    expect(manager.id).toBe('local-key');
    const sealed = await seal(new TextEncoder().encode('x'), 'ctx');
    expect(new TextDecoder().decode(await open(sealed.ciphertext, sealed.iv, 'ctx'))).toBe('x');
  });

  test('passphrase and passkey vaults start LOCKED after a restart, local starts unlocked', async () => {
    const first = boot();
    await first.manager.load();
    await first.manager.setupPassphrase(PASS);
    expect(first.manager.getSnapshot()).toMatchObject({ mode: 'passphrase', state: 'unlocked' });

    const restart = boot(first);
    await restart.manager.load();
    expect(restart.manager.getSnapshot()).toMatchObject({ mode: 'passphrase', state: 'locked', unlockedAt: null });
    await restart.manager.unlockWithPassphrase(PASS);
    await restart.manager.setupPasskey();

    const second = boot(first);
    await second.manager.load();
    expect(second.manager.getSnapshot()).toMatchObject({ mode: 'passkey', state: 'locked' });
    await second.manager.unlockWithPasskey();
    await second.manager.useLocalKey({ acknowledged: true });

    const third = boot(first);
    await third.manager.load();
    expect(third.manager.getSnapshot()).toMatchObject({ mode: 'local', state: 'unlocked' });
  });

  test('corrupt metadata makes load() fail with bad-meta (and can be retried)', async () => {
    const { manager, storage } = boot();
    storage.data.set(VAULT_META_KEY, '{"v":1,"mode":"passphrase"}');
    await expect(manager.load()).rejects.toMatchObject({ code: 'bad-meta' });
    storage.data.delete(VAULT_META_KEY);
    await manager.load();
    expect(manager.getSnapshot().loaded).toBe(true);
  });

  test('subscribe/getSnapshot: new snapshot object per change, unsubscribed listeners are not called', async () => {
    const { manager } = boot();
    await manager.load();
    let calls = 0;
    const off = manager.subscribe(() => calls++);
    const a = manager.getSnapshot();
    expect(manager.getSnapshot()).toBe(a);
    await manager.setupPassphrase(PASS);
    expect(calls).toBeGreaterThan(0);
    expect(manager.getSnapshot()).not.toBe(a);
    off();
    const seen = calls;
    manager.lock();
    expect(calls).toBe(seen);
  });
});

describe('VaultManager: passphrase', () => {
  test('local → passphrase re-seals credentials and the voice profile; the metadata is non-secret', async () => {
    const { manager, storage } = boot();
    await manager.load();
    await seedData();
    const localKeyRow = await getDb().keys.get('default');
    expect(localKeyRow).toBeDefined();

    await manager.setupPassphrase(PASS);
    expect(manager.getSnapshot()).toMatchObject({ mode: 'passphrase', state: 'unlocked' });
    expect(manager.id).toBe('passphrase-pbkdf2');
    await readsEverything();
    expect(await getDb().keys.get('default')).toBeUndefined();

    const meta = storedMeta(storage);
    expect(meta).toMatchObject({ v: 1, mode: 'passphrase', passphrase: { kdf: 'PBKDF2-SHA256', iterations: ITER } });
    expect(atob(meta.passphrase.salt).length).toBe(16);
    const raw = storage.data.get(VAULT_META_KEY)!;
    for (const secret of [PASS, 'dg-secret-key', 'tok-secret']) expect(raw).not.toContain(secret);
  });

  test('production iterations default to ≥ 600 000', async () => {
    const { manager, storage } = boot(undefined, { pbkdf2Iterations: undefined });
    await manager.load();
    await manager.setupPassphrase(PASS);
    expect(storedMeta(storage).passphrase.iterations).toBeGreaterThanOrEqual(600_000);
  });

  test('weak passphrases are rejected and nothing changes', async () => {
    const { manager, storage } = boot();
    await manager.load();
    await seedData();
    await expect(manager.setupPassphrase('short')).rejects.toMatchObject({ code: 'passphrase-too-short' });
    expect(manager.getSnapshot().mode).toBe('local');
    expect(storage.data.has(VAULT_META_KEY)).toBe(false);
    await readsEverything();
  });

  test('wrong passphrase is detected by the verifier and leaves the vault locked; the right one unlocks', async () => {
    const first = boot();
    await first.manager.load();
    await seedData();
    await first.manager.setupPassphrase(PASS);

    const { manager } = boot(first);
    await manager.load();
    await expect(manager.unlockWithPassphrase('wrong passphrase')).rejects.toMatchObject({ code: 'wrong-passphrase' });
    expect(manager.getSnapshot().state).toBe('locked');
    await expect(manager.unlockWithPasskey()).rejects.toMatchObject({ code: 'wrong-mode' });

    await manager.unlockWithPassphrase(PASS);
    expect(manager.getSnapshot()).toMatchObject({ state: 'unlocked', unlockedAt: first.clock.now() });
    await readsEverything();
    expect((await listVoiceProfiles()).map((p) => p.id)).toEqual(['vp1']);
  });

  test('changePassphrase verifies the old one, re-keys with a new salt, and the old passphrase stops working', async () => {
    const first = boot();
    await first.manager.load();
    await seedData();
    await first.manager.setupPassphrase(PASS);
    const saltBefore = storedMeta(first.storage).passphrase.salt;

    await expect(first.manager.changePassphrase('not the passphrase', 'another long one')).rejects.toMatchObject({ code: 'wrong-passphrase' });
    await expect(first.manager.changePassphrase(PASS, 'tiny')).rejects.toMatchObject({ code: 'passphrase-too-short' });
    await readsEverything();

    await first.manager.changePassphrase(PASS, 'another long one');
    expect(storedMeta(first.storage).passphrase.salt).not.toBe(saltBefore);
    await readsEverything();

    const { manager } = boot(first);
    await manager.load();
    await expect(manager.unlockWithPassphrase(PASS)).rejects.toMatchObject({ code: 'wrong-passphrase' });
    await manager.unlockWithPassphrase('another long one');
    await readsEverything();
  });

  test('changePassphrase on a non-passphrase vault is wrong-mode', async () => {
    const { manager } = boot();
    await manager.load();
    await expect(manager.changePassphrase(PASS, 'another long one')).rejects.toMatchObject({ code: 'wrong-mode' });
  });
});

describe('VaultManager: mode transitions', () => {
  test('local → passphrase → passkey → local keeps credentials and the voice profile readable throughout', async () => {
    const rig = boot();
    const { manager } = rig;
    await manager.load();
    await seedData();
    await readsEverything();

    await manager.setupPassphrase(PASS);
    await readsEverything();

    await manager.setupPasskey();
    expect(manager.getSnapshot()).toMatchObject({ mode: 'passkey', state: 'unlocked' });
    expect(manager.id).toBe('passkey-prf');
    await readsEverything();
    expect(storedMeta(rig.storage)).toMatchObject({ mode: 'passkey', passkey: { rpId: 'localhost' } });
    expect(storedMeta(rig.storage).passphrase).toBeUndefined();

    await manager.useLocalKey({ acknowledged: true });
    expect(manager.getSnapshot()).toMatchObject({ mode: 'local', state: 'unlocked', localAckAt: rig.clock.now() });
    expect(manager.id).toBe('local-key');
    await readsEverything();
    expect(await getDb().keys.get('default')).toBeDefined();
    expect(storedMeta(rig.storage)).toEqual({ v: 1, mode: 'local', localAckAt: rig.clock.now() });
  });

  test('a passkey vault is unreadable without the authenticator, readable after unlocking with it', async () => {
    const rig = boot();
    await rig.manager.load();
    await seedData();
    await rig.manager.setupPasskey();

    const restart = boot(rig);
    await restart.manager.load();
    await expect(getCredential('deepgram')).rejects.toMatchObject({ code: 'no-key' });
    rig.authenticator.dismissNext = true;
    await expect(restart.manager.unlockWithPasskey()).rejects.toMatchObject({ code: 'passkey-cancelled' });
    expect(restart.manager.getSnapshot().state).toBe('locked');
    await restart.manager.unlockWithPasskey();
    await readsEverything();
  });

  test('a PRF-less authenticator fails setupPasskey clearly and leaves mode, metadata and data untouched', async () => {
    const rig = boot(undefined, { passkey: { container: fakeAuthenticator({ prf: false }), rpId: 'localhost' } });
    await rig.manager.load();
    await seedData();
    await expect(rig.manager.setupPasskey()).rejects.toMatchObject({ code: 'passkey-unsupported' });
    expect(rig.manager.getSnapshot()).toMatchObject({ mode: 'local', state: 'unlocked' });
    expect(rig.storage.data.has(VAULT_META_KEY)).toBe(false);
    await readsEverything();
  });

  test('device-only protection needs the explicit acknowledgement', async () => {
    const rig = boot();
    await rig.manager.load();
    await seedData();
    await rig.manager.setupPassphrase(PASS);
    await expect(rig.manager.useLocalKey({ acknowledged: false })).rejects.toMatchObject({ code: 'ack-required' });
    expect(rig.manager.getSnapshot().mode).toBe('passphrase');
    await readsEverything();
  });

  test('acknowledging while already in local mode only records localAckAt', async () => {
    const rig = boot();
    await rig.manager.load();
    await seedData();
    expect(rig.manager.getSnapshot().localAckAt).toBeNull();
    rig.clock.set(5_000_000);
    await rig.manager.useLocalKey({ acknowledged: true });
    expect(rig.manager.getSnapshot()).toMatchObject({ mode: 'local', localAckAt: 5_000_000 });
    expect(storedMeta(rig.storage).localAckAt).toBe(5_000_000);
    await readsEverything();
  });

  test('if the metadata cannot be saved the data is sealed back and nothing changed', async () => {
    const rig = boot();
    await rig.manager.load();
    await seedData();
    rig.storage.failSets = true;
    await expect(rig.manager.setupPassphrase(PASS)).rejects.toMatchObject({ code: 'storage-failed' });
    expect(rig.manager.getSnapshot().mode).toBe('local');
    await readsEverything();
    rig.storage.failSets = false;
    await rig.manager.setupPassphrase(PASS);
    await readsEverything();
  });

  test('a failure halfway through the re-seal leaves the previous mode fully working', async () => {
    let writes = 0;
    const rig = boot(undefined, {
      afterResealPut: () => {
        if (++writes === 2) throw new Error('injected');
      },
    });
    await rig.manager.load();
    await seedData();
    await expect(rig.manager.setupPassphrase(PASS)).rejects.toMatchObject({ code: 'reseal-failed' });
    expect(rig.manager.getSnapshot()).toMatchObject({ mode: 'local', state: 'unlocked' });
    expect(rig.storage.data.has(VAULT_META_KEY)).toBe(false);
    await readsEverything();
  });

  test('a mode change while locked first asks for the unlock, and is abandoned when that is cancelled', async () => {
    const first = boot();
    await first.manager.load();
    await seedData();
    await first.manager.setupPassphrase(PASS);

    const { manager } = boot(first);
    await manager.load();
    let prompts = 0;
    manager.setUnlockHandler(async () => (++prompts, false));
    await expect(manager.setupPasskey()).rejects.toMatchObject({ code: 'locked' });
    expect(prompts).toBe(1);
    expect(first.authenticator.creates).toHaveLength(0);

    manager.setUnlockHandler(async () => {
      await manager.unlockWithPassphrase(PASS);
      return true;
    });
    await manager.setupPasskey();
    expect(manager.getSnapshot().mode).toBe('passkey');
    await readsEverything();
  });
});

describe('VaultManager: lock, unlock prompt', () => {
  async function lockedRig() {
    const first = boot();
    await first.manager.load();
    await seedData();
    await first.manager.setupPassphrase(PASS);
    const rig = boot(first);
    await rig.manager.load();
    return rig;
  }

  test('lock() drops the key; reads reject with VaultError no-key unless an unlock prompt succeeds', async () => {
    const { manager } = await lockedRig();
    await manager.unlockWithPassphrase(PASS);
    manager.lock();
    expect(manager.getSnapshot()).toMatchObject({ state: 'locked', unlockedAt: null });
    const err = await getCredential('deepgram').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(err).toMatchObject({ code: 'no-key' });
    expect((err as VaultError).cause).toMatchObject({ code: 'locked' });
  });

  test('concurrent getKey() callers share ONE prompt and all succeed after the unlock', async () => {
    const { manager } = await lockedRig();
    let prompts = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    manager.setUnlockHandler(async () => {
      prompts++;
      await gate;
      await manager.unlockWithPassphrase(PASS);
      return true;
    });
    const reads = [getCredential('deepgram'), getCredential('azure'), getVoiceProfile('vp1'), manager.getKey()];
    await new Promise((r) => setTimeout(r, 20));
    expect(prompts).toBe(1);
    release();
    const [dg, az, vp] = await Promise.all(reads);
    expect(dg).toMatchObject({ apiKey: 'dg-secret-key' });
    expect(az).toMatchObject({ accessToken: 'tok-secret' });
    expect(vp).toMatchObject({ id: 'vp1' });
    expect(prompts).toBe(1);
    await getCredential('deepgram'); // unlocked now: no further prompt
    expect(prompts).toBe(1);
  });

  test('cancelling rejects every waiter with no-key; the next call prompts again', async () => {
    const { manager } = await lockedRig();
    let prompts = 0;
    manager.setUnlockHandler(async () => {
      prompts++;
      await new Promise((r) => setTimeout(r, 10));
      return false;
    });
    const results = await Promise.allSettled([getCredential('deepgram'), getCredential('azure'), getCredential('deepgram')]);
    expect(prompts).toBe(1);
    for (const r of results) expect(r).toMatchObject({ status: 'rejected', reason: { code: 'no-key' } });
    await getCredential('deepgram').catch(() => undefined);
    expect(prompts).toBe(2);
    expect(manager.getSnapshot().state).toBe('locked');
  });

  test('without any unlock handler a locked vault rejects instead of hanging', async () => {
    const { manager } = await lockedRig();
    await expect(manager.getKey()).rejects.toMatchObject({ code: 'locked' });
  });

  test('the unregister function of setUnlockHandler removes only its own handler', async () => {
    const { manager } = await lockedRig();
    const off = manager.setUnlockHandler(async () => false);
    manager.setUnlockHandler(async () => false);
    off();
    let prompts = 0;
    manager.setUnlockHandler(async () => (++prompts, false));
    await manager.getKey().catch(() => undefined);
    expect(prompts).toBe(1);
  });

  test('lock() in local mode is a no-op', async () => {
    const { manager } = boot();
    await manager.load();
    manager.lock();
    expect(manager.getSnapshot().state).toBe('unlocked');
  });

  test('a session that already holds decrypted credentials is unaffected by lock()', async () => {
    const { manager } = await lockedRig();
    await manager.unlockWithPassphrase(PASS);
    const held = await getCredential('deepgram');
    manager.lock();
    expect(held).toMatchObject({ apiKey: 'dg-secret-key' });
  });
});

describe('VaultManager: destructive operations', () => {
  test('resetEverything erases credentials, voice profiles, metadata and the local key and returns to a fresh local vault', async () => {
    const first = boot();
    await first.manager.load();
    await seedData();
    await first.manager.setupPassphrase(PASS);

    const { manager, storage } = boot(first);
    await manager.load();
    expect(manager.getSnapshot().state).toBe('locked');
    await manager.resetEverything();

    expect(manager.getSnapshot()).toMatchObject({ mode: 'local', state: 'unlocked', localAckAt: null });
    expect(storage.data.has(VAULT_META_KEY)).toBe(false);
    const db = getDb();
    expect(await db.credentials.count()).toBe(0);
    expect(await db.voiceProfiles.count()).toBe(0);
    expect(await db.keys.count()).toBe(0);
    // usable again
    await saveCredential('deepgram', { kind: 'apiKey', apiKey: 'new' });
    expect(await getCredential('deepgram')).toMatchObject({ apiKey: 'new' });
  });

  test('deleteAllKeys removes credentials only', async () => {
    const { manager } = boot();
    await manager.load();
    await seedData();
    await manager.deleteAllKeys();
    expect(await listCredentialEngines()).toEqual([]);
    expect(await getVoiceProfile('vp1')).toEqual(sampleVoiceProfile());
    expect(manager.getSnapshot().mode).toBe('local');
  });
});

describe('VaultManager: other tabs', () => {
  test('a change announced by another tab re-reads the metadata and drops the stale key', async () => {
    let notify: () => void = () => undefined;
    const broadcast: VaultBroadcast = {
      post: () => undefined,
      subscribe: (l) => ((notify = l), () => undefined),
    };
    const tabA = boot(undefined, { broadcast });
    await tabA.manager.load();
    expect(tabA.manager.getSnapshot().mode).toBe('local');

    // tab B switches to a passphrase (same storage + database)
    const tabB = boot(tabA);
    await tabB.manager.load();
    await seedData();
    await tabB.manager.setupPassphrase(PASS);

    notify();
    await new Promise((r) => setTimeout(r, 20));
    expect(tabA.manager.getSnapshot()).toMatchObject({ mode: 'passphrase', state: 'locked' });
  });
});
