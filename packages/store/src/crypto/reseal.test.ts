import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { closeDb, deleteDb, getDb } from '../db';
import { getCredential, saveCredential } from './credentials';
import { resealAll } from './reseal';
import { sampleVoiceProfile, seedData } from './testkit';
import { createLocalKeyProvider, setKeyProvider, type KeyProvider } from './vault';
import { getVoiceProfile } from './voiceProfiles';

const randomKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const providerOf = (key: CryptoKey): KeyProvider => ({ id: 'test', getKey: async () => key });

beforeEach(async () => {
  setKeyProvider(createLocalKeyProvider());
  await deleteDb();
});
afterEach(() => setKeyProvider(createLocalKeyProvider()));
afterAll(() => closeDb());

/** raw bytes of every sealed row, to prove "nothing changed" byte for byte */
async function dump() {
  const db = getDb();
  const rows = [...(await db.credentials.toArray()), ...(await db.voiceProfiles.toArray())];
  return rows.map((r) => `${r.id}:${Buffer.from(r.iv).toString('hex')}:${Buffer.from(r.ciphertext).toString('hex')}`).sort();
}

describe('resealAll', () => {
  test('moves credentials and voice profiles to the new key; the old key can no longer read them', async () => {
    const oldKey = await randomKey();
    const newKey = await randomKey();
    setKeyProvider(providerOf(oldKey));
    await seedData();
    const before = await dump();

    expect(await resealAll(oldKey, newKey)).toEqual({ credentials: 2, voiceProfiles: 1 });
    expect(await dump()).not.toEqual(before);

    setKeyProvider(providerOf(newKey));
    expect(await getCredential('deepgram')).toEqual({ kind: 'apiKey', apiKey: 'dg-secret-key' });
    expect(await getCredential('azure')).toMatchObject({ kind: 'oauth', accessToken: 'tok-secret', refreshToken: 'ref-secret' });
    expect(await getVoiceProfile('vp1')).toEqual(sampleVoiceProfile());
    setKeyProvider(providerOf(oldKey));
    await expect(getCredential('deepgram')).rejects.toMatchObject({ code: 'open-failed' });

    // non-secret columns survive
    const row = await getDb().credentials.get('azure');
    expect(row).toMatchObject({ engineId: 'azure', kind: 'oauth', expiresAt: 4_000_000_000_000 });
  });

  test('a failure halfway through the writes aborts the transaction: nothing changed, the old key reads everything', async () => {
    const oldKey = await randomKey();
    const newKey = await randomKey();
    setKeyProvider(providerOf(oldKey));
    await seedData();
    const before = await dump();

    const failure = new Error('disk full');
    await expect(
      resealAll(oldKey, newKey, {
        afterPut: (written) => {
          if (written === 2) throw failure; // two of three rows already put inside the transaction
        },
      }),
    ).rejects.toMatchObject({ code: 'reseal-failed', cause: failure });

    expect(await dump()).toEqual(before);
    expect(await getCredential('deepgram')).toMatchObject({ apiKey: 'dg-secret-key' });
    expect(await getCredential('azure')).toMatchObject({ accessToken: 'tok-secret' });
    expect(await getVoiceProfile('vp1')).toEqual(sampleVoiceProfile());
  });

  test('a row that cannot be decrypted with the old key aborts before anything is written', async () => {
    const oldKey = await randomKey();
    const newKey = await randomKey();
    setKeyProvider(providerOf(oldKey));
    await seedData();
    setKeyProvider(providerOf(await randomKey()));
    await saveCredential('openai', { kind: 'apiKey', apiKey: 'sealed-by-someone-else' });
    const before = await dump();

    await expect(resealAll(oldKey, newKey)).rejects.toMatchObject({ code: 'reseal-failed' });
    expect(await dump()).toEqual(before);
  });

  test('rows changed by another tab while re-encrypting are detected: retried, and reported after the last attempt', async () => {
    const oldKey = await randomKey();
    const newKey = await randomKey();
    setKeyProvider(providerOf(oldKey));
    await seedData();

    const racingSubtle = (): SubtleCrypto => {
      let raced = false;
      return {
        decrypt: (...a: Parameters<SubtleCrypto['decrypt']>) => crypto.subtle.decrypt(...a),
        encrypt: async (...a: Parameters<SubtleCrypto['encrypt']>) => {
          if (!raced) {
            raced = true;
            await saveCredential('openai', { kind: 'apiKey', apiKey: 'added-concurrently' }); // under the old key
          }
          return crypto.subtle.encrypt(...a);
        },
      } as SubtleCrypto;
    };

    // attempts: 1 → conflict reported, nothing written
    const before = await dump();
    await expect(resealAll(oldKey, newKey, { subtle: racingSubtle(), attempts: 1 })).rejects.toMatchObject({ code: 'reseal-conflict' });
    expect((await dump()).filter((r) => r.startsWith('openai'))).toHaveLength(1);
    expect(await dump()).toContain(before.find((r) => r.startsWith('deepgram'))!);

    // the second attempt sees the new row and re-seals it too
    await getDb().credentials.delete('openai');
    expect(await resealAll(oldKey, newKey, { subtle: racingSubtle(), attempts: 2 })).toEqual({ credentials: 3, voiceProfiles: 1 });
    setKeyProvider(providerOf(newKey));
    expect(await getCredential('openai')).toMatchObject({ apiKey: 'added-concurrently' });
  });

  test('nothing stored is fine', async () => {
    expect(await resealAll(await randomKey(), await randomKey())).toEqual({ credentials: 0, voiceProfiles: 0 });
  });
});

