import type { VoiceProfile } from '@dc/core';
import { saveCredential } from './credentials';
import type { IdleClock } from './idleLock';
import type { PasskeyContainer } from './passkey';
import type { MetaStorage } from './vaultMeta';
import { saveVoiceProfile } from './voiceProfiles';

/** Shared fixtures for the vault tests (not exported from the package). */

export type MemoryStorage = MetaStorage & { data: Map<string, string>; failSets: boolean };

export function memoryStorage(): MemoryStorage {
  const data = new Map<string, string>();
  const storage: MemoryStorage = {
    data,
    failSets: false,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      if (storage.failSets) throw new Error('storage is read-only');
      data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
  return storage;
}

export function fakeClock(start = 1_000_000): IdleClock & { advance(ms: number): void; set(ms: number): void; pending(): number } {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const runDue = () => {
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) return;
      timers.delete(due[0]);
      due[1].fn();
    }
  };
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    /** moves time forward, firing timers in order (each sees the time it was due) */
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const next = [...timers.values()].map((t) => t.at).filter((at) => at <= target).sort((a, b) => a - b)[0];
        if (next === undefined) break;
        now = next;
        runDue();
      }
      now = target;
    },
    /** jumps the clock without running timers (a sleeping laptop) */
    set(ms) {
      now = ms;
    },
    pending: () => timers.size,
  };
}

type AuthenticatorOptions = { prf?: boolean };

export type FakeAuthenticator = PasskeyContainer & {
  creates: PublicKeyCredentialCreationOptions[];
  gets: PublicKeyCredentialRequestOptions[];
  /** make the next create/get reject like a dismissed prompt */
  dismissNext: boolean;
};

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * A software authenticator: each registered credential has a random secret; the PRF output is
 * HMAC-SHA256(secret, salt), so the same credential + salt is deterministic and a different salt differs.
 */
export function fakeAuthenticator(options: AuthenticatorOptions = {}): FakeAuthenticator {
  const supportsPrf = options.prf ?? true;
  const secrets = new Map<string, CryptoKey>();
  const auth: FakeAuthenticator = {
    creates: [],
    gets: [],
    dismissNext: false,
    async create({ publicKey }) {
      auth.creates.push(publicKey);
      if (auth.dismissNext) {
        auth.dismissNext = false;
        throw new DOMException('dismissed', 'NotAllowedError');
      }
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      secrets.set(hex(rawId), await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
      return { rawId: rawId.buffer, getClientExtensionResults: () => ({ prf: { enabled: supportsPrf } }) };
    },
    async get({ publicKey }) {
      auth.gets.push(publicKey);
      if (auth.dismissNext) {
        auth.dismissNext = false;
        throw new DOMException('dismissed', 'NotAllowedError');
      }
      const allowed = publicKey.allowCredentials?.[0];
      const id = allowed ? new Uint8Array(allowed.id as ArrayBuffer) : undefined;
      const secret = id ? secrets.get(hex(id)) : undefined;
      if (!id || !secret) throw new DOMException('no such credential', 'NotAllowedError');
      const prf = (publicKey.extensions as { prf?: { eval?: { first?: Uint8Array } } } | undefined)?.prf;
      if (!supportsPrf || !prf?.eval?.first) return { rawId: id.buffer, getClientExtensionResults: () => ({}) };
      const first = await crypto.subtle.sign('HMAC', secret, prf.eval.first as BufferSource);
      return { rawId: id.buffer, getClientExtensionResults: () => ({ prf: { results: { first } } }) };
    },
  };
  return auth;
}

export const sampleVoiceProfile = (id = 'vp1'): VoiceProfile => ({
  id,
  name: 'Ada',
  centroid: Float32Array.from([0.25, -0.5, 0.75]),
  samples: [Float32Array.from([1, 2, 3, 4])],
  tauAccept: 0.6,
  createdAt: 10,
  updatedAt: 20,
});

/** Stores two credentials and a voice profile with whatever key provider is active. */
export async function seedData(): Promise<void> {
  await saveCredential('deepgram', { kind: 'apiKey', apiKey: 'dg-secret-key' });
  await saveCredential('azure', { kind: 'oauth', accessToken: 'tok-secret', refreshToken: 'ref-secret', expiresAt: 4_000_000_000_000 });
  await saveVoiceProfile(sampleVoiceProfile());
}
