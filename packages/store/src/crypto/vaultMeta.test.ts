import { describe, expect, test } from 'bun:test';
import { memoryStorage } from './testkit';
import { fromBase64, fromBase64Url, loadVaultMeta, parseVaultMeta, saveVaultMeta, toBase64, toBase64Url, VAULT_META_KEY, type VaultMeta } from './vaultMeta';

const verifier = { iv: 'aXY=', ciphertext: 'Y3Q=' };

describe('vault metadata', () => {
  test('round trips every mode through storage; missing metadata means local mode', async () => {
    const storage = memoryStorage();
    expect(await loadVaultMeta(storage)).toEqual({ v: 1, mode: 'local' });
    const metas: VaultMeta[] = [
      { v: 1, mode: 'local', localAckAt: 123 },
      { v: 1, mode: 'passphrase', passphrase: { kdf: 'PBKDF2-SHA256', iterations: 600_000, salt: 'c2FsdA==', verifier } },
      { v: 1, mode: 'passkey', passkey: { credentialId: 'abc_-', prfSalt: 'c2FsdA==', rpId: 'example.test', verifier } },
    ];
    for (const meta of metas) {
      await saveVaultMeta(storage, meta);
      expect(await loadVaultMeta(storage)).toEqual(meta);
    }
    expect(storage.data.has(VAULT_META_KEY)).toBe(true);
  });

  test('invalid metadata is rejected with bad-meta', () => {
    const bad = [
      'nope',
      'null',
      '{"v":2,"mode":"local"}',
      '{"v":1,"mode":"cloud"}',
      '{"v":1,"mode":"passphrase"}',
      '{"v":1,"mode":"passkey","passkey":{"credentialId":"x"}}',
      '{"v":1,"mode":"passphrase","passphrase":{"kdf":"PBKDF2-SHA256","iterations":0,"salt":"x","verifier":{"iv":"a","ciphertext":"b"}}}',
      '{"v":1,"mode":"passphrase","passphrase":{"kdf":"scrypt","iterations":5,"salt":"x","verifier":{"iv":"a","ciphertext":"b"}}}',
      '{"v":1,"mode":"local","localAckAt":"yesterday"}',
    ];
    for (const json of bad) expect(() => parseVaultMeta(json)).toThrow(expect.objectContaining({ code: 'bad-meta' }));
  });

  test('base64 helpers round trip arbitrary bytes, url-safe variant has no padding', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    const url = toBase64Url(bytes);
    expect(url).not.toMatch(/[+/=]/);
    expect(fromBase64Url(url)).toEqual(bytes);
  });
});
