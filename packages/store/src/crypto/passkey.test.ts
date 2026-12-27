import { describe, expect, test } from 'bun:test';
import { createPasskeySetup, derivePasskeyKey, detectPasskeySupport, registerPasskey, unlockPasskeyKey } from './passkey';
import { fakeAuthenticator } from './testkit';
import { toBase64 } from './vaultMeta';

const iv = new Uint8Array(12);
const seal = (key: CryptoKey, text: string) => crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
const opens = async (key: CryptoKey, sealed: ArrayBuffer) => {
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed));
  } catch {
    return undefined;
  }
};
const salt = (n: number) => toBase64(new Uint8Array(32).fill(n));

describe('passkey (WebAuthn PRF) key derivation', () => {
  test('registration asks for a resident-preferred, user-verifying credential with the PRF extension', async () => {
    const authenticator = fakeAuthenticator();
    const { credentialId, rpId } = await registerPasskey({ container: authenticator, rpId: 'example.test' });
    expect(credentialId.length).toBeGreaterThan(10);
    expect(rpId).toBe('example.test');
    const options = authenticator.creates[0]!;
    expect(options.authenticatorSelection).toEqual({ residentKey: 'preferred', userVerification: 'required' });
    expect(options.extensions).toEqual({ prf: {} });
    expect(options.rp.id).toBe('example.test');
    expect(options.challenge.byteLength).toBeGreaterThanOrEqual(32);
    expect(options.pubKeyCredParams.map((p) => p.alg)).toContain(-7);
  });

  test('the same credential and salt derive the same key; a different salt derives a different one', async () => {
    const authenticator = fakeAuthenticator();
    const { credentialId } = await registerPasskey({ container: authenticator, rpId: 'localhost' });
    const deps = { container: authenticator, rpId: 'localhost' };
    const k1 = await derivePasskeyKey({ credentialId, prfSalt: salt(1) }, deps);
    const k2 = await derivePasskeyKey({ credentialId, prfSalt: salt(1) }, deps);
    const k3 = await derivePasskeyKey({ credentialId, prfSalt: salt(2) }, deps);
    const sealed = await seal(k1, 'secret');
    expect(await opens(k2, sealed)).toBe('secret');
    expect(await opens(k3, sealed)).toBeUndefined();
    for (const k of [k1, k2, k3]) {
      expect(k.extractable).toBe(false);
      expect(k.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    }
    const get = authenticator.gets[0]!;
    expect(get.userVerification).toBe('required');
    expect(get.rpId).toBe('localhost');
    expect(new Uint8Array((get.extensions as { prf: { eval: { first: Uint8Array } } }).prf.eval.first)).toEqual(new Uint8Array(32).fill(1));
  });

  test('another credential (another authenticator secret) derives a different key for the same salt', async () => {
    const authenticator = fakeAuthenticator();
    const a = await registerPasskey({ container: authenticator, rpId: 'localhost' });
    const b = await registerPasskey({ container: authenticator, rpId: 'localhost' });
    const ka = await derivePasskeyKey({ credentialId: a.credentialId, prfSalt: salt(7) }, { container: authenticator });
    const kb = await derivePasskeyKey({ credentialId: b.credentialId, prfSalt: salt(7) }, { container: authenticator });
    expect(await opens(kb, await seal(ka, 'x'))).toBeUndefined();
  });

  test('setup yields metadata that unlocks to the same key later; the verifier rejects a mismatching key', async () => {
    const authenticator = fakeAuthenticator();
    const deps = { container: authenticator, rpId: 'localhost' };
    const { key, meta } = await createPasskeySetup(deps);
    expect(atob(meta.prfSalt).length).toBe(32);
    const again = await unlockPasskeyKey(meta, deps);
    expect(await opens(again, await seal(key, 'hello'))).toBe('hello');
    const tampered = { ...meta, prfSalt: salt(9) };
    await expect(unlockPasskeyKey(tampered, deps)).rejects.toMatchObject({ code: 'passkey-failed' });
  });

  test('an authenticator without PRF fails registration with a clear code', async () => {
    const authenticator = fakeAuthenticator({ prf: false });
    await expect(registerPasskey({ container: authenticator })).rejects.toMatchObject({ code: 'passkey-unsupported' });
    await expect(createPasskeySetup({ container: authenticator })).rejects.toMatchObject({ code: 'passkey-unsupported' });
  });

  test('a dismissed prompt is reported as cancelled; a missing PRF result as unsupported', async () => {
    const authenticator = fakeAuthenticator();
    authenticator.dismissNext = true;
    await expect(registerPasskey({ container: authenticator })).rejects.toMatchObject({ code: 'passkey-cancelled' });
    const { credentialId } = await registerPasskey({ container: authenticator });
    authenticator.dismissNext = true;
    await expect(derivePasskeyKey({ credentialId, prfSalt: salt(1) }, { container: authenticator })).rejects.toMatchObject({ code: 'passkey-cancelled' });
    const noPrf = {
      create: authenticator.create,
      get: async () => ({ rawId: new ArrayBuffer(1), getClientExtensionResults: () => ({}) }),
    };
    await expect(derivePasskeyKey({ credentialId, prfSalt: salt(1) }, { container: noPrf })).rejects.toMatchObject({ code: 'passkey-unsupported' });
  });

  test('without any WebAuthn container the error is passkey-unsupported', async () => {
    await expect(registerPasskey({ container: undefined })).rejects.toMatchObject({ code: expect.stringMatching(/^passkey-/) });
  });

  test('support detection: capabilities decide, otherwise "unknown, try it"', async () => {
    expect(await detectPasskeySupport(undefined, true)).toBe('unsupported');
    expect(await detectPasskeySupport(class {}, false)).toBe('unsupported');
    expect(await detectPasskeySupport(class {}, true)).toBe('unknown');
    expect(await detectPasskeySupport({ getClientCapabilities: async () => ({ 'extension:prf': true }) }, true)).toBe('supported');
    expect(await detectPasskeySupport({ getClientCapabilities: async () => ({ 'extension:prf': false }) }, true)).toBe('unsupported');
    expect(await detectPasskeySupport({ getClientCapabilities: async () => ({}) }, true)).toBe('unknown');
    expect(await detectPasskeySupport({ getClientCapabilities: async () => Promise.reject(new Error('x')) }, true)).toBe('unknown');
  });
});
