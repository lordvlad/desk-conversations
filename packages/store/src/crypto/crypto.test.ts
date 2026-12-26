import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Credential, VoiceProfile } from '@dc/core';
import { closeDb, deleteDb, getDb } from '../db';
import {
  deleteAllCredentials,
  deleteCredential,
  getCredential,
  listCredentialEngines,
  saveCredential,
} from './credentials';
import { open, openJson, seal, sealJson, setKeyProvider, createLocalKeyProvider, VaultError, type KeyProvider } from './vault';
import {
  decodeVoiceProfile,
  deleteAllVoiceProfiles,
  deleteVoiceProfile,
  encodeVoiceProfile,
  getVoiceProfile,
  listVoiceProfiles,
  saveVoiceProfile,
} from './voiceProfiles';

const bytes = (s: string) => new TextEncoder().encode(s);

/** true when `needle` occurs as a contiguous byte run in `haystack` */
function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

beforeEach(async () => {
  setKeyProvider(createLocalKeyProvider());
  await deleteDb();
});
afterEach(() => setKeyProvider(createLocalKeyProvider()));
afterAll(() => closeDb());

describe('vault', () => {
  test('seal/open round trip with fresh IVs and optional AAD', async () => {
    const a = await seal(bytes('secret'), 'ctx');
    const b = await seal(bytes('secret'), 'ctx');
    expect(a.iv.byteLength).toBe(12);
    expect(new Uint8Array(a.iv)).not.toEqual(new Uint8Array(b.iv));
    expect(new Uint8Array(a.ciphertext)).not.toEqual(new Uint8Array(b.ciphertext));
    expect(new TextDecoder().decode(await open(a.ciphertext, a.iv, 'ctx'))).toBe('secret');
    const plain = await seal(bytes('x'));
    expect(new TextDecoder().decode(await open(plain.ciphertext, plain.iv))).toBe('x');
  });

  test('wrong AAD, tampering and wrong IV throw VaultError', async () => {
    const s = await seal(bytes('secret'), 'ctx');
    await expect(open(s.ciphertext, s.iv, 'other')).rejects.toBeInstanceOf(VaultError);
    await expect(open(s.ciphertext, s.iv)).rejects.toBeInstanceOf(VaultError);
    const tampered = new Uint8Array(s.ciphertext.slice(0));
    tampered[0] = tampered[0]! ^ 1;
    await expect(open(tampered, s.iv, 'ctx')).rejects.toMatchObject({ name: 'VaultError', code: 'open-failed' });
    await expect(open(s.ciphertext, crypto.getRandomValues(new Uint8Array(12)), 'ctx')).rejects.toBeInstanceOf(VaultError);
  });

  test('json helpers', async () => {
    const s = await sealJson({ a: [1, 2], b: 'ü' }, 'j');
    expect(await openJson(s.ciphertext, s.iv, 'j')).toEqual({ a: [1, 2], b: 'ü' });
  });

  test('the default key is generated once, non-extractable, and persists across a database reopen', async () => {
    const sealed = await seal(bytes('persist me'), 'k');
    const stored = await getDb().keys.get('default');
    expect(stored!.key.extractable).toBe(false);
    expect(stored!.key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    await expect(crypto.subtle.exportKey('raw', stored!.key)).rejects.toThrow();

    closeDb();
    expect(new TextDecoder().decode(await open(sealed.ciphertext, sealed.iv, 'k'))).toBe('persist me');
    expect(await getDb().keys.count()).toBe(1);
  });

  test('concurrent first use creates a single key', async () => {
    const sealed = await Promise.all([seal(bytes('1')), seal(bytes('2')), seal(bytes('3'))]);
    expect(await getDb().keys.count()).toBe(1);
    for (const [i, s] of sealed.entries()) expect(new TextDecoder().decode(await open(s.ciphertext, s.iv))).toBe(String(i + 1));
  });

  test('a failing key provider surfaces as VaultError(no-key)', async () => {
    const broken: KeyProvider = {
      id: 'broken',
      getKey: () => Promise.reject(new Error('passkey cancelled')),
    };
    setKeyProvider(broken);
    await expect(seal(bytes('x'))).rejects.toMatchObject({ name: 'VaultError', code: 'no-key' });
  });
});

describe('credentials', () => {
  const apiKey: Credential = { kind: 'apiKey', apiKey: 'sk-test-0123456789-SECRET', extra: { region: 'eu' } };

  test('round trip, replace, delete', async () => {
    expect(await getCredential('deepgram')).toBeUndefined();
    await saveCredential('deepgram', apiKey);
    expect(await getCredential('deepgram')).toEqual(apiKey);
    const oauth: Credential = { kind: 'oauth', accessToken: 'tok', refreshToken: 'ref', expiresAt: 1234 };
    await saveCredential('deepgram', oauth);
    expect(await getCredential('deepgram')).toEqual(oauth);
    expect(await getDb().credentials.count()).toBe(1);
    await deleteCredential('deepgram');
    expect(await getCredential('deepgram')).toBeUndefined();
  });

  test("kind 'none' deletes", async () => {
    await saveCredential('azure', apiKey);
    await saveCredential('azure', { kind: 'none' });
    expect(await getCredential('azure')).toBeUndefined();
    expect(await getDb().credentials.count()).toBe(0);
  });

  test('stored ciphertext does not contain the plaintext secret', async () => {
    await saveCredential('deepgram', apiKey);
    const row = (await getDb().credentials.toArray())[0]!;
    expect(row).toMatchObject({ engineId: 'deepgram', kind: 'apiKey' });
    const blob = new Uint8Array(row.ciphertext);
    expect(containsBytes(blob, bytes('SECRET'))).toBe(false);
    expect(containsBytes(blob, bytes('sk-test'))).toBe(false);
    expect(JSON.stringify({ ...row, ciphertext: undefined, iv: undefined })).not.toContain('SECRET');
  });

  test('a row moved to another engine cannot be decrypted (AAD = engineId)', async () => {
    await saveCredential('deepgram', apiKey);
    const row = (await getDb().credentials.toArray())[0]!;
    await getDb().credentials.put({ ...row, id: 'azure', engineId: 'azure' });
    await expect(getCredential('azure')).rejects.toBeInstanceOf(VaultError);
    expect(await getCredential('deepgram')).toEqual(apiKey);
  });

  test('listCredentialEngines exposes metadata only; deleteAll wipes', async () => {
    await saveCredential('b-engine', { kind: 'oauth', accessToken: 'tok', expiresAt: 99 });
    await saveCredential('a-engine', apiKey);
    const list = await listCredentialEngines();
    expect(list.map((c) => c.engineId)).toEqual(['a-engine', 'b-engine']);
    expect(list[1]).toMatchObject({ kind: 'oauth', expiresAt: 99 });
    expect(list[0]!.expiresAt).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain('SECRET');
    await deleteAllCredentials();
    expect(await listCredentialEngines()).toEqual([]);
  });

  test('swapping the key provider makes old rows unreadable', async () => {
    await saveCredential('deepgram', apiKey);
    const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    setKeyProvider({ id: 'passkey-prf', getKey: async () => other });
    await expect(getCredential('deepgram')).rejects.toBeInstanceOf(VaultError);
    // new rows work under the new provider
    await saveCredential('azure', apiKey);
    expect(await getCredential('azure')).toEqual(apiKey);
  });
});

describe('voice profiles', () => {
  const vec = (n: number, seed: number) => Float32Array.from({ length: n }, (_, i) => Math.sin(seed + i) * 0.5);
  const profile = (id: string, createdAt: number, name = 'Anna Müller'): VoiceProfile => ({
    id,
    name,
    centroid: vec(192, 1),
    samples: [vec(192, 2), vec(192, 3), vec(7, 4)],
    tauAccept: 0.71,
    createdAt,
    updatedAt: createdAt + 5,
  });

  test('encode/decode layout round trip, including empty samples', () => {
    const p = profile('p', 10);
    const bytesOut = encodeVoiceProfile(p);
    const view = new DataView(bytesOut.buffer);
    const headerLength = view.getUint32(0, true);
    expect(JSON.parse(new TextDecoder().decode(bytesOut.subarray(4, 4 + headerLength)))).toMatchObject({
      v: 1,
      centroidLength: 192,
      sampleLengths: [192, 192, 7],
    });
    expect(bytesOut.length).toBe(4 + headerLength + (192 * 3 + 7) * 4);
    expect(decodeVoiceProfile(bytesOut)).toEqual(p);
    const bare = { ...p, samples: [] };
    expect(decodeVoiceProfile(encodeVoiceProfile(bare))).toEqual(bare);
  });

  test('truncated payloads are rejected as bad-payload', () => {
    const good = encodeVoiceProfile(profile('p', 1));
    expect(() => decodeVoiceProfile(good.subarray(0, good.length - 1))).toThrow(VaultError);
    expect(() => decodeVoiceProfile(new Uint8Array(2))).toThrow(VaultError);
  });

  test('save/get/list/delete keep Float32Arrays intact; the row holds no name or vectors in the clear', async () => {
    const a = profile('a', 100);
    const b = profile('b', 50, 'Ben');
    await saveVoiceProfile(a);
    await saveVoiceProfile(b);
    const got = await getVoiceProfile('a');
    expect(got).toEqual(a);
    expect(got!.centroid).toBeInstanceOf(Float32Array);
    expect(got!.samples[2]).toBeInstanceOf(Float32Array);
    expect((await listVoiceProfiles()).map((p) => p.id)).toEqual(['b', 'a']);

    const row = (await getDb().voiceProfiles.get('a'))!;
    expect(Object.keys(row).sort()).toEqual(['ciphertext', 'createdAt', 'id', 'iv', 'updatedAt']);
    expect(containsBytes(new Uint8Array(row.ciphertext), bytes('Müller'))).toBe(false);
    expect(containsBytes(new Uint8Array(row.ciphertext), new Uint8Array(a.centroid.buffer))).toBe(false);

    await saveVoiceProfile({ ...a, name: 'Renamed', updatedAt: 999 });
    expect((await getVoiceProfile('a'))!.name).toBe('Renamed');
    await deleteVoiceProfile('a');
    expect(await getVoiceProfile('a')).toBeUndefined();
    await deleteAllVoiceProfiles();
    expect(await listVoiceProfiles()).toEqual([]);
  });

  test('a profile row copied under another id is rejected, and a swapped key provider makes profiles unreadable', async () => {
    await saveVoiceProfile(profile('a', 1));
    const row = (await getDb().voiceProfiles.get('a'))!;
    await getDb().voiceProfiles.put({ ...row, id: 'evil' });
    await expect(getVoiceProfile('evil')).rejects.toBeInstanceOf(VaultError);

    const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    setKeyProvider({ id: 'other', getKey: async () => other });
    await expect(getVoiceProfile('a')).rejects.toBeInstanceOf(VaultError);
  });
});
