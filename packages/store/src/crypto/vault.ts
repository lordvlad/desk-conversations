import { getDb } from '../db';

/**
 * At-rest encryption for credentials and voice profiles (§8, §11): AES-GCM-256 with a random 96-bit IV per message.
 *
 * Where the key comes from is a `KeyProvider`. The default provider keeps a **non-extractable** CryptoKey in the
 * `keys` table (protects against exfiltration of the raw key and casual disk reads, not against code running in
 * the origin). P2 swaps in stronger providers (passkey WebAuthn-PRF, PBKDF2 passphrase, Android Keystore wrapping)
 * with `setKeyProvider(...)` behind this same API; rows sealed by one provider are unreadable by another
 * (`VaultError`), so a provider switch must re-seal existing rows.
 */
export interface KeyProvider {
  /** stable identifier of the scheme, e.g. `'local-key'`, `'passkey-prf'` */
  readonly id: string;
  getKey(): Promise<CryptoKey>;
}

export type VaultErrorCode = 'no-key' | 'seal-failed' | 'open-failed' | 'bad-payload';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultError';
    this.code = code;
  }
}

const DEFAULT_KEY_ID = 'default';
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Provider backed by a generated non-extractable key persisted in the `keys` table. */
export function createLocalKeyProvider(): KeyProvider {
  let inflight: Promise<CryptoKey> | undefined;
  const load = async (): Promise<CryptoKey> => {
    const db = getDb();
    const existing = await db.keys.get(DEFAULT_KEY_ID);
    if (existing) return existing.key;
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // another tab may have created the key meanwhile: the first writer wins
    return db.transaction('rw', db.keys, async () => {
      const raced = await db.keys.get(DEFAULT_KEY_ID);
      if (raced) return raced.key;
      await db.keys.put({ id: DEFAULT_KEY_ID, key: fresh });
      return fresh;
    });
  };
  return {
    id: 'local-key',
    getKey() {
      // No cache beyond de-duplicating concurrent first calls: the key must always match what is in the database
      // (closeDb/deleteDb would otherwise leave a stale in-memory key behind).
      inflight ??= load().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}

let provider: KeyProvider = createLocalKeyProvider();

export function getKeyProvider(): KeyProvider {
  return provider;
}

export function setKeyProvider(next: KeyProvider): void {
  provider = next;
}

async function currentKey(): Promise<CryptoKey> {
  try {
    return await provider.getKey();
  } catch (e) {
    throw new VaultError('no-key', `Key provider "${provider.id}" could not supply a key`, { cause: e });
  }
}

function params(iv: BufferSource, aad: string | undefined): AesGcmParams {
  return aad === undefined
    ? { name: 'AES-GCM', iv }
    : { name: 'AES-GCM', iv, additionalData: encoder.encode(aad) as BufferSource };
}

export type Sealed = { ciphertext: ArrayBuffer; iv: ArrayBuffer };

/** Encrypts `plain`; `aad` is authenticated but not stored (pass the same value to `open`). */
export async function seal(plain: Uint8Array, aad?: string): Promise<Sealed> {
  const key = await currentKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  try {
    const ciphertext = await crypto.subtle.encrypt(params(iv, aad), key, plain as BufferSource);
    return { ciphertext, iv: iv.buffer as ArrayBuffer };
  } catch (e) {
    throw new VaultError('seal-failed', 'Encryption failed', { cause: e });
  }
}

/** Decrypts; throws `VaultError` for a wrong key, wrong `aad` or tampered data. */
export async function open(ciphertext: BufferSource, iv: BufferSource, aad?: string): Promise<Uint8Array> {
  const key = await currentKey();
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params(iv, aad), key, ciphertext));
  } catch (e) {
    throw new VaultError('open-failed', 'Decryption failed (wrong key, wrong context or corrupted data)', { cause: e });
  }
}

export function sealJson(value: unknown, aad?: string): Promise<Sealed> {
  return seal(encoder.encode(JSON.stringify(value)), aad);
}

export async function openJson<T>(ciphertext: BufferSource, iv: BufferSource, aad?: string): Promise<T> {
  const bytes = await open(ciphertext, iv, aad);
  try {
    return JSON.parse(decoder.decode(bytes)) as T;
  } catch (e) {
    throw new VaultError('bad-payload', 'Decrypted payload is not valid JSON', { cause: e });
  }
}
