import { VaultManagerError } from './vaultErrors';

/**
 * Non-secret vault metadata (§8): which protection is active and the public parameters needed to re-derive the
 * key (KDF salt/iterations, passkey credential id + PRF salt) plus a sealed verifier that detects a wrong
 * passphrase/passkey before any data is touched. Persisted as one JSON string via `platform.secureStorage`
 * (IndexedDB on the web, Android Keystore on native).
 */
export const VAULT_META_KEY = 'dc.vault.meta';

export type VaultMode = 'local' | 'passphrase' | 'passkey';
export const VAULT_MODES: readonly VaultMode[] = ['local', 'passphrase', 'passkey'];

/** base64 of the AES-GCM IV and ciphertext of the verifier constant */
export type VerifierMeta = { iv: string; ciphertext: string };

export type PassphraseMeta = {
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  /** base64, 16 random bytes */
  salt: string;
  verifier: VerifierMeta;
};

export type PasskeyMeta = {
  /** base64url WebAuthn credential id */
  credentialId: string;
  /** base64, 32 random bytes fed to the PRF extension */
  prfSalt: string;
  rpId?: string;
  verifier: VerifierMeta;
};

export type VaultMeta = {
  v: 1;
  mode: VaultMode;
  passphrase?: PassphraseMeta;
  passkey?: PasskeyMeta;
  /** epoch ms of the user's acknowledgement that the local key lives unprotected in this browser profile */
  localAckAt?: number;
};

/** The minimal slice of `platform.secureStorage` the vault needs. */
export interface MetaStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const defaultVaultMeta = (): VaultMeta => ({ v: 1, mode: 'local' });

// ───────────────────────── base64 helpers ─────────────────────────

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const std = text.replace(/-/g, '+').replace(/_/g, '/');
  return fromBase64(std + '='.repeat((4 - (std.length % 4)) % 4));
}

// ───────────────────────── (de)serialisation ─────────────────────────

/** Shape of the untrusted JSON before validation: every field is checked with `typeof` below. */
type RawVerifier = { iv?: unknown; ciphertext?: unknown } | null | undefined;
type RawMeta = {
  v?: unknown;
  mode?: unknown;
  localAckAt?: unknown;
  passphrase?: { kdf?: unknown; iterations?: unknown; salt?: unknown; verifier?: RawVerifier } | null;
  passkey?: { credentialId?: unknown; prfSalt?: unknown; rpId?: unknown; verifier?: RawVerifier } | null;
};

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const MAX_ITERATIONS = 10_000_000;

function bad(msg: string): never {
  throw new VaultManagerError('bad-meta', `Vault metadata is invalid: ${msg}`);
}

function parseVerifier(v: RawVerifier): VerifierMeta {
  if (typeof v !== 'object' || v === null || !isString(v.iv) || !isString(v.ciphertext)) bad('verifier');
  return { iv: v.iv, ciphertext: v.ciphertext };
}

/** Strictly validates untrusted JSON; throws `VaultManagerError('bad-meta')`. */
export function parseVaultMeta(json: string): VaultMeta {
  let raw: RawMeta | null;
  try {
    raw = JSON.parse(json) as RawMeta | null;
  } catch (e) {
    throw new VaultManagerError('bad-meta', 'Vault metadata is not JSON', { cause: e });
  }
  if (typeof raw !== 'object' || raw === null || raw.v !== 1) bad('unsupported version');
  const mode = raw.mode;
  if (mode !== 'local' && mode !== 'passphrase' && mode !== 'passkey') bad('mode');
  const meta: VaultMeta = { v: 1, mode };
  if (raw.localAckAt !== undefined) {
    if (typeof raw.localAckAt !== 'number' || !Number.isFinite(raw.localAckAt)) bad('localAckAt');
    meta.localAckAt = raw.localAckAt;
  }
  if (raw.passphrase !== undefined) {
    const p = raw.passphrase;
    if (typeof p !== 'object' || p === null || p.kdf !== 'PBKDF2-SHA256' || !isString(p.salt)) bad('passphrase');
    const iterations = p.iterations;
    if (typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) bad('iterations');
    meta.passphrase = { kdf: 'PBKDF2-SHA256', iterations, salt: p.salt, verifier: parseVerifier(p.verifier) };
  }
  if (raw.passkey !== undefined) {
    const p = raw.passkey;
    if (typeof p !== 'object' || p === null || !isString(p.credentialId) || !isString(p.prfSalt)) bad('passkey');
    meta.passkey = {
      credentialId: p.credentialId,
      prfSalt: p.prfSalt,
      ...(isString(p.rpId) ? { rpId: p.rpId } : {}),
      verifier: parseVerifier(p.verifier),
    };
  }
  if (meta.mode === 'passphrase' && !meta.passphrase) bad('passphrase parameters missing');
  if (meta.mode === 'passkey' && !meta.passkey) bad('passkey parameters missing');
  return meta;
}

/** No stored metadata = the default local-key mode (also every install from before the vault upgrade). */
export async function loadVaultMeta(storage: MetaStorage): Promise<VaultMeta> {
  let text: string | null;
  try {
    text = await storage.get(VAULT_META_KEY);
  } catch (e) {
    throw new VaultManagerError('storage-failed', 'Vault metadata could not be read', { cause: e });
  }
  return text === null ? defaultVaultMeta() : parseVaultMeta(text);
}

export async function saveVaultMeta(storage: MetaStorage, meta: VaultMeta): Promise<void> {
  try {
    await storage.set(VAULT_META_KEY, JSON.stringify(meta));
  } catch (e) {
    throw new VaultManagerError('storage-failed', 'Vault metadata could not be saved', { cause: e });
  }
}

export async function clearVaultMeta(storage: MetaStorage): Promise<void> {
  try {
    await storage.remove(VAULT_META_KEY);
  } catch (e) {
    throw new VaultManagerError('storage-failed', 'Vault metadata could not be removed', { cause: e });
  }
}
