import { platform } from '@dc/platform';
import { getDb, type DeskDB } from '../db';
import { createPasskeySetup, unlockPasskeyKey, type PasskeyDeps } from './passkey';
import {
  assertPassphraseStrength,
  createPassphraseSetup,
  defaultCrypto,
  PBKDF2_ITERATIONS,
  unlockPassphraseKey,
  type CryptoDeps,
} from './passphrase';
import { resealAll, type ResealOptions } from './reseal';
import { VaultManagerError } from './vaultErrors';
import { clearVaultMeta, defaultVaultMeta, loadVaultMeta, saveVaultMeta, type MetaStorage, type VaultMeta, type VaultMode } from './vaultMeta';
import { createLocalKeyProvider, type KeyProvider } from './vault';

/** Row id of the local key in the `keys` table (see `createLocalKeyProvider`). */
const LOCAL_KEY_ID = 'default';

export type VaultLockState = 'locked' | 'unlocked';

/** Immutable view for `useSyncExternalStore`; a new object on every change. */
export type VaultSnapshot = {
  /** `load()` finished (until then the vault reports the default local mode) */
  readonly loaded: boolean;
  readonly mode: VaultMode;
  readonly state: VaultLockState;
  /** epoch ms of the last unlock (local mode: of `load()`/the switch), `null` while locked */
  readonly unlockedAt: number | null;
  /** epoch ms of the user's "key lives in this browser profile" acknowledgement */
  readonly localAckAt: number | null;
};

/** Resolves `true` once the user unlocked the vault (via `unlockWith…`), `false` when they cancelled. */
export type UnlockHandler = () => Promise<boolean>;

/** Cross-tab change notification: another tab changed the vault mode/passphrase, so this tab's key is stale. */
export interface VaultBroadcast {
  post(): void;
  subscribe(listener: () => void): () => void;
}

export type VaultManagerDeps = {
  /** default `platform.secureStorage` */
  storage?: MetaStorage;
  now?: () => number;
  crypto?: CryptoDeps;
  passkey?: PasskeyDeps;
  /** default {@link PBKDF2_ITERATIONS}; only tests lower it */
  pbkdf2Iterations?: number;
  /** default `createLocalKeyProvider()` */
  localProvider?: KeyProvider;
  /** default `getDb()` */
  db?: DeskDB;
  requestUnlock?: UnlockHandler;
  broadcast?: VaultBroadcast;
  /** test seam forwarded to the re-seal transaction */
  afterResealPut?: ResealOptions['afterPut'];
};

const PROVIDER_IDS: Record<VaultMode, string> = { local: 'local-key', passphrase: 'passphrase-pbkdf2', passkey: 'passkey-prf' };

/**
 * Credential-vault state machine and the app's `KeyProvider` (§8, §11).
 *
 *  - `local`: the non-extractable key in IndexedDB; always unlocked, the user must acknowledge its limits.
 *  - `passphrase` / `passkey`: the key lives only in memory after an unlock and starts every app run LOCKED.
 *
 * `getKey()` while locked asks the registered unlock handler (the UI modal); concurrent callers share one prompt and
 * the call rejects when the user cancels. Switching mode re-seals every credential and voice profile atomically
 * ({@link resealAll}) before the metadata and the live key are swapped.
 */
export class VaultManager implements KeyProvider {
  private meta: VaultMeta = defaultVaultMeta();
  private key: CryptoKey | null = null;
  private unlockedAt: number | null;
  private loaded = false;
  private loading: Promise<void> | undefined;
  private prompt: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private handler: UnlockHandler | null;
  private stopBroadcast: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly local: KeyProvider;
  private readonly now: () => number;
  private readonly crypto: CryptoDeps;
  private snapshot: VaultSnapshot;

  constructor(private readonly deps: VaultManagerDeps = {}) {
    this.now = deps.now ?? Date.now;
    this.crypto = deps.crypto ?? defaultCrypto();
    this.local = deps.localProvider ?? createLocalKeyProvider();
    this.handler = deps.requestUnlock ?? null;
    this.unlockedAt = this.now();
    this.snapshot = this.buildSnapshot();
  }

  get id(): string {
    return PROVIDER_IDS[this.meta.mode];
  }

  // ───────────────────────── observable state ─────────────────────────

  readonly getSnapshot = (): VaultSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private buildSnapshot(): VaultSnapshot {
    const unlocked = this.meta.mode === 'local' || this.key !== null;
    return {
      loaded: this.loaded,
      mode: this.meta.mode,
      state: unlocked ? 'unlocked' : 'locked',
      unlockedAt: unlocked ? this.unlockedAt : null,
      localAckAt: this.meta.localAckAt ?? null,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const l of [...this.listeners]) l();
  }

  /** The UI modal registers here. Returns an unregister function. */
  setUnlockHandler(handler: UnlockHandler | null): () => void {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  }

  // ───────────────────────── loading ─────────────────────────

  /** Reads the metadata and sets the initial lock state: passphrase/passkey start LOCKED, local starts unlocked. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      this.adopt(await loadVaultMeta(this.storage));
      this.loaded = true;
      this.emit();
      this.stopBroadcast ??= this.deps.broadcast?.subscribe(() => void this.reloadFromStorage());
    })().catch((e: unknown) => {
      this.loading = undefined;
      throw e;
    });
    return this.loading;
  }

  private get storage(): MetaStorage {
    return this.deps.storage ?? platform.secureStorage;
  }

  private get db(): DeskDB {
    return this.deps.db ?? getDb();
  }

  /** Replaces the metadata; the in-memory key is dropped (a passphrase/passkey vault is locked again). */
  private adopt(meta: VaultMeta): void {
    this.meta = meta;
    this.key = null;
    this.unlockedAt = meta.mode === 'local' ? this.now() : null;
  }

  private async reloadFromStorage(): Promise<void> {
    try {
      const next = await loadVaultMeta(this.storage);
      if (JSON.stringify(next) === JSON.stringify(this.meta)) return;
      this.adopt(next);
      this.emit();
    } catch {
      // unreadable metadata: keep the current state; the next explicit operation reports the error
    }
  }

  dispose(): void {
    this.stopBroadcast?.();
    this.stopBroadcast = undefined;
  }

  // ───────────────────────── KeyProvider ─────────────────────────

  async getKey(): Promise<CryptoKey> {
    await this.loading;
    if (this.meta.mode === 'local') return this.local.getKey();
    if (this.key) return this.key;
    await this.promptUnlock();
    const after: VaultMeta = this.meta; // re-read: the mode may have changed while the prompt was open
    if (after.mode === 'local') return this.local.getKey();
    if (!this.key) throw new VaultManagerError('locked', 'The vault is locked');
    return this.key;
  }

  /** One shared prompt for all concurrent callers. */
  private promptUnlock(): Promise<void> {
    this.prompt ??= (async () => {
      const handler = this.handler;
      if (!handler) throw new VaultManagerError('locked', 'The vault is locked and no unlock prompt is available');
      if (!(await handler())) throw new VaultManagerError('locked', 'Unlocking the vault was cancelled');
    })().finally(() => {
      this.prompt = undefined;
    });
    return this.prompt;
  }

  // ───────────────────────── lock / unlock ─────────────────────────

  /** Drops the in-memory key. No-op for the local key, which cannot be locked. */
  lock(): void {
    if (this.meta.mode === 'local' || this.key === null) return;
    this.key = null;
    this.unlockedAt = null;
    this.emit();
  }

  async unlockWithPassphrase(passphrase: string): Promise<void> {
    await this.loading;
    const meta = this.meta;
    if (meta.mode !== 'passphrase' || !meta.passphrase) throw new VaultManagerError('wrong-mode', 'The vault is not protected by a passphrase');
    const key = await unlockPassphraseKey(passphrase, meta.passphrase, this.crypto);
    this.finishUnlock(meta, key);
  }

  /** Must run inside a user gesture (WebAuthn requires one). */
  async unlockWithPasskey(): Promise<void> {
    await this.loading;
    const meta = this.meta;
    if (meta.mode !== 'passkey' || !meta.passkey) throw new VaultManagerError('wrong-mode', 'The vault is not protected by a passkey');
    const key = await unlockPasskeyKey(meta.passkey, { ...this.deps.passkey, crypto: this.crypto });
    this.finishUnlock(meta, key);
  }

  private finishUnlock(metaAtStart: VaultMeta, key: CryptoKey): void {
    if (this.meta !== metaAtStart) throw new VaultManagerError('wrong-mode', 'The vault protection changed while unlocking');
    this.key = key;
    this.unlockedAt = this.now();
    this.emit();
  }

  // ───────────────────────── mode changes ─────────────────────────

  /** Serialises operations that touch stored data. Never call `getKey()` (a prompt) from inside. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The key of the current mode; throws `locked` instead of prompting. */
  private async activeKey(): Promise<CryptoKey> {
    if (this.meta.mode === 'local') return this.local.getKey();
    if (!this.key) throw new VaultManagerError('locked', 'The vault was locked during the operation');
    return this.key;
  }

  /**
   * Re-seals everything old → new, persists `next`, then swaps the live state. If the metadata cannot be saved the
   * rows are sealed back to the old key, so data and metadata never disagree.
   */
  private async switchTo(oldKey: CryptoKey, newKey: CryptoKey | null, next: VaultMeta): Promise<void> {
    const previous = this.meta;
    const target = newKey ?? (await this.local.getKey());
    const reseal: ResealOptions = { db: this.db, ...(this.deps.afterResealPut ? { afterPut: this.deps.afterResealPut } : {}) };
    if (oldKey !== target) await resealAll(oldKey, target, reseal);
    try {
      await saveVaultMeta(this.storage, next);
    } catch (e) {
      if (oldKey !== target) {
        await resealAll(target, oldKey, { db: this.db }).catch((rollback: unknown) => {
          throw new VaultManagerError('storage-failed', 'Saving the vault settings failed and the stored data could not be restored', { cause: rollback });
        });
      }
      throw e;
    }
    this.meta = next;
    this.key = next.mode === 'local' ? null : target;
    this.unlockedAt = this.now();
    this.emit();
    this.deps.broadcast?.post();
    // the local key protects nothing any more: do not leave it lying around unprotected
    if (previous.mode === 'local' && next.mode !== 'local') await this.db.keys.delete(LOCAL_KEY_ID).catch(() => undefined);
  }

  /** Switch to passphrase protection (or re-key it). The vault must be unlocked first; prompts if needed. */
  async setupPassphrase(passphrase: string): Promise<void> {
    assertPassphraseStrength(passphrase);
    await this.load();
    await this.getKey();
    return this.exclusive(async () => {
      const oldKey = await this.activeKey();
      const { key, meta } = await createPassphraseSetup(passphrase, this.crypto, this.deps.pbkdf2Iterations ?? PBKDF2_ITERATIONS);
      await this.switchTo(oldKey, key, { v: 1, mode: 'passphrase', passphrase: meta });
    });
  }

  /** Registers a new passkey (WebAuthn PRF) and switches to it. Fails without touching anything if PRF is unsupported. */
  async setupPasskey(): Promise<void> {
    await this.load();
    await this.getKey();
    return this.exclusive(async () => {
      const oldKey = await this.activeKey();
      const { key, meta } = await createPasskeySetup({ ...this.deps.passkey, crypto: this.crypto });
      await this.switchTo(oldKey, key, { v: 1, mode: 'passkey', passkey: meta });
    });
  }

  /** Switch to (or just acknowledge) the browser-profile key. Requires `acknowledged: true`. */
  async useLocalKey(options: { acknowledged: boolean }): Promise<void> {
    if (!options.acknowledged) throw new VaultManagerError('ack-required', 'Using the device-only key requires an explicit acknowledgement');
    await this.load();
    await this.getKey();
    return this.exclusive(async () => {
      const oldKey = await this.activeKey();
      const next: VaultMeta = { v: 1, mode: 'local', localAckAt: this.now() };
      if (this.meta.mode === 'local') {
        await saveVaultMeta(this.storage, next);
        this.meta = next;
        this.emit();
        this.deps.broadcast?.post();
        return;
      }
      await this.switchTo(oldKey, null, next);
    });
  }

  /** Verifies `oldPassphrase` (no prior unlock needed), then re-keys everything under `newPassphrase` with a fresh salt. */
  async changePassphrase(oldPassphrase: string, newPassphrase: string): Promise<void> {
    assertPassphraseStrength(newPassphrase);
    await this.load();
    return this.exclusive(async () => {
      const current = this.meta;
      if (current.mode !== 'passphrase' || !current.passphrase) throw new VaultManagerError('wrong-mode', 'The vault is not protected by a passphrase');
      const oldKey = await unlockPassphraseKey(oldPassphrase, current.passphrase, this.crypto);
      const { key, meta } = await createPassphraseSetup(newPassphrase, this.crypto, this.deps.pbkdf2Iterations ?? PBKDF2_ITERATIONS);
      await this.switchTo(oldKey, key, { v: 1, mode: 'passphrase', passphrase: meta });
    });
  }

  // ───────────────────────── destructive operations ─────────────────────────

  /**
   * "Forgot my passphrase": deletes credentials, voice profiles, the local key and the vault metadata and returns to
   * local mode (not acknowledged). The caller MUST have obtained an explicit confirmation.
   */
  async resetEverything(): Promise<void> {
    await this.exclusive(async () => {
      const db = this.db;
      await db.transaction('rw', db.credentials, db.voiceProfiles, db.keys, async () => {
        await db.credentials.clear();
        await db.voiceProfiles.clear();
        await db.keys.delete(LOCAL_KEY_ID);
      });
      await clearVaultMeta(this.storage);
      this.adopt(defaultVaultMeta());
      this.loaded = true;
      this.emit();
      this.deps.broadcast?.post();
    });
  }

  /** Deletes every stored credential (API keys, tokens). Voice profiles and the vault mode are kept. */
  async deleteAllKeys(): Promise<void> {
    await this.exclusive(() => this.db.credentials.clear());
  }
}
