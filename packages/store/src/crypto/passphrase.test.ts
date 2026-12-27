import { describe, expect, test } from 'bun:test';
import {
  assertPassphraseStrength,
  checkVerifier,
  createPassphraseSetup,
  createVerifier,
  derivePassphraseKey,
  MIN_PASSPHRASE_LENGTH,
  PBKDF2_ITERATIONS,
  passphraseLength,
  unlockPassphraseKey,
} from './passphrase';
import { VaultManagerError } from './vaultErrors';

const ITER = 1000;
const iv = new Uint8Array(12);
const seal = (key: CryptoKey, text: string) => crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
const opens = async (key: CryptoKey, sealed: ArrayBuffer) => {
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed));
  } catch {
    return undefined;
  }
};
const salt = (n: number) => new Uint8Array(16).fill(n);

describe('passphrase key derivation', () => {
  test('the production work factor is at least 600 000 PBKDF2 iterations', () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
    expect(MIN_PASSPHRASE_LENGTH).toBe(8);
  });

  test('same passphrase + salt derives the same key (round trip); wrong passphrase or salt does not', async () => {
    const a = await derivePassphraseKey('correct horse battery', { salt: salt(1), iterations: ITER });
    const b = await derivePassphraseKey('correct horse battery', { salt: salt(1), iterations: ITER });
    const sealed = await seal(a, 'secret');
    expect(await opens(b, sealed)).toBe('secret');
    expect(await opens(await derivePassphraseKey('correct horse batterY', { salt: salt(1), iterations: ITER }), sealed)).toBeUndefined();
    expect(await opens(await derivePassphraseKey('correct horse battery', { salt: salt(2), iterations: ITER }), sealed)).toBeUndefined();
    expect(await opens(await derivePassphraseKey('correct horse battery', { salt: salt(1), iterations: ITER + 1 }), sealed)).toBeUndefined();
  });

  test('the derived key is a non-extractable AES-GCM-256 key', async () => {
    const key = await derivePassphraseKey('correct horse battery', { salt: salt(1), iterations: ITER });
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect([...key.usages].sort()).toEqual(['decrypt', 'encrypt']);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  test('Unicode-equivalent passphrases (NFC vs NFD) derive the same key', async () => {
    const nfc = 'Ärger-mit-Üben'.normalize('NFC');
    const nfd = nfc.normalize('NFD');
    expect(nfc).not.toBe(nfd);
    const sealed = await seal(await derivePassphraseKey(nfc, { salt: salt(3), iterations: ITER }), 'x');
    expect(await opens(await derivePassphraseKey(nfd, { salt: salt(3), iterations: ITER }), sealed)).toBe('x');
  });

  test('weak passphrases are rejected with a stable code', () => {
    for (const weak of ['', 'short', '1234567', '😀😀😀😀😀😀😀']) {
      expect(() => assertPassphraseStrength(weak)).toThrow(VaultManagerError);
      try {
        assertPassphraseStrength(weak);
      } catch (e) {
        expect((e as VaultManagerError).code).toBe('passphrase-too-short');
      }
    }
    expect(() => assertPassphraseStrength('12345678')).not.toThrow();
    expect(() => assertPassphraseStrength('😀😀😀😀😀😀😀😀')).not.toThrow();
    expect(passphraseLength('😀a')).toBe(2);
  });

  test('setup produces fresh salts, 16 random bytes, and a verifier that detects a wrong passphrase before data is touched', async () => {
    const one = await createPassphraseSetup('correct horse battery', undefined, ITER);
    const two = await createPassphraseSetup('correct horse battery', undefined, ITER);
    expect(one.meta.salt).not.toBe(two.meta.salt);
    expect(atob(one.meta.salt).length).toBe(16);
    expect(one.meta).toMatchObject({ kdf: 'PBKDF2-SHA256', iterations: ITER });

    const key = await unlockPassphraseKey('correct horse battery', one.meta);
    expect(await checkVerifier(key, one.meta.verifier)).toBe(true);
    await expect(unlockPassphraseKey('wrong horse battery', one.meta)).rejects.toMatchObject({ code: 'wrong-passphrase' });
    await expect(createPassphraseSetup('weak', undefined, ITER)).rejects.toMatchObject({ code: 'passphrase-too-short' });
  });

  test('a verifier is bound to its key and uses a fresh IV each time', async () => {
    const k1 = await derivePassphraseKey('aaaaaaaa', { salt: salt(1), iterations: ITER });
    const k2 = await derivePassphraseKey('bbbbbbbb', { salt: salt(1), iterations: ITER });
    const v1 = await createVerifier(k1);
    const v1b = await createVerifier(k1);
    expect(v1.iv).not.toBe(v1b.iv);
    expect(await checkVerifier(k1, v1)).toBe(true);
    expect(await checkVerifier(k2, v1)).toBe(false);
    expect(await checkVerifier(k1, { ...v1, ciphertext: btoa('garbage-garbage-garbage') })).toBe(false);
  });
});
