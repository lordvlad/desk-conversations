import { VaultManagerError } from './vaultErrors';
import { fromBase64, toBase64, type PassphraseMeta, type VerifierMeta } from './vaultMeta';

/** OWASP (2023) minimum for PBKDF2-HMAC-SHA256. */
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSPHRASE_LENGTH = 8;
export const PASSPHRASE_SALT_BYTES = 16;

const VERIFIER_PLAINTEXT = 'dc-vault-verifier-v1';
const VERIFIER_AAD = 'dc-vault-verifier';
const IV_BYTES = 12;
const encoder = new TextEncoder();

/** What the vault needs from WebCrypto; injectable for tests. */
export type CryptoDeps = {
  subtle: SubtleCrypto;
  getRandomValues<T extends ArrayBufferView>(array: T): T;
};

export const defaultCrypto = (): CryptoDeps => ({
  subtle: globalThis.crypto.subtle,
  getRandomValues: (a) => globalThis.crypto.getRandomValues(a),
});

/** NFKC so the same passphrase typed on different keyboards/IMEs derives the same key. */
const normalize = (passphrase: string) => passphrase.normalize('NFKC');

/** Length in code points (an emoji counts once), after normalisation. */
export function passphraseLength(passphrase: string): number {
  return [...normalize(passphrase)].length;
}

/** Rejects a passphrase shorter than {@link MIN_PASSPHRASE_LENGTH} with `VaultManagerError('passphrase-too-short')`. */
export function assertPassphraseStrength(passphrase: string): void {
  if (passphraseLength(passphrase) < MIN_PASSPHRASE_LENGTH) {
    throw new VaultManagerError('passphrase-too-short', `Passphrase must have at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
}

/** Fresh random KDF parameters (without verifier). */
export function newPassphraseParams(deps: CryptoDeps, iterations = PBKDF2_ITERATIONS): { salt: Uint8Array<ArrayBuffer>; iterations: number } {
  return { salt: deps.getRandomValues(new Uint8Array(PASSPHRASE_SALT_BYTES)), iterations };
}

/** PBKDF2-HMAC-SHA256 straight to a **non-extractable** AES-GCM-256 key. */
export async function derivePassphraseKey(
  passphrase: string,
  params: { salt: BufferSource; iterations: number },
  deps: CryptoDeps = defaultCrypto(),
): Promise<CryptoKey> {
  const material = await deps.subtle.importKey('raw', encoder.encode(normalize(passphrase)), 'PBKDF2', false, ['deriveKey']);
  return deps.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: params.salt, iterations: params.iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// ───────────────────────── verifier (shared by passphrase and passkey) ─────────────────────────

/** A sealed constant: decrypting it proves the derived key is the right one before any data is touched. */
export async function createVerifier(key: CryptoKey, deps: CryptoDeps = defaultCrypto()): Promise<VerifierMeta> {
  const iv = deps.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await deps.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(VERIFIER_AAD) },
    key,
    encoder.encode(VERIFIER_PLAINTEXT),
  );
  return { iv: toBase64(iv), ciphertext: toBase64(ciphertext) };
}

export async function checkVerifier(key: CryptoKey, verifier: VerifierMeta, deps: CryptoDeps = defaultCrypto()): Promise<boolean> {
  try {
    const plain = await deps.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(verifier.iv), additionalData: encoder.encode(VERIFIER_AAD) },
      key,
      fromBase64(verifier.ciphertext),
    );
    return new TextDecoder().decode(plain) === VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}

/** Builds complete passphrase metadata for `passphrase` with a fresh salt; returns the key as well. */
export async function createPassphraseSetup(
  passphrase: string,
  deps: CryptoDeps = defaultCrypto(),
  iterations = PBKDF2_ITERATIONS,
): Promise<{ key: CryptoKey; meta: PassphraseMeta }> {
  assertPassphraseStrength(passphrase);
  const params = newPassphraseParams(deps, iterations);
  const key = await derivePassphraseKey(passphrase, params, deps);
  const verifier = await createVerifier(key, deps);
  return { key, meta: { kdf: 'PBKDF2-SHA256', iterations: params.iterations, salt: toBase64(params.salt), verifier } };
}

/** Derives the key for `passphrase` and checks it against the stored verifier; wrong → `VaultManagerError('wrong-passphrase')`. */
export async function unlockPassphraseKey(passphrase: string, meta: PassphraseMeta, deps: CryptoDeps = defaultCrypto()): Promise<CryptoKey> {
  const key = await derivePassphraseKey(passphrase, { salt: fromBase64(meta.salt), iterations: meta.iterations }, deps);
  if (!(await checkVerifier(key, meta.verifier, deps))) {
    throw new VaultManagerError('wrong-passphrase', 'The passphrase is wrong');
  }
  return key;
}
