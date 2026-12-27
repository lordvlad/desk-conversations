import { createVerifier, checkVerifier, defaultCrypto, type CryptoDeps } from './passphrase';
import { VaultManagerError } from './vaultErrors';
import { fromBase64, fromBase64Url, toBase64, toBase64Url, type PasskeyMeta } from './vaultMeta';

/**
 * Passkey protection via the WebAuthn **PRF extension** (§8): the authenticator evaluates a per-vault salt to a
 * 32-byte secret that only it can produce after user verification; HKDF-SHA256 (info `dc-vault-v1`) turns that
 * secret into the non-extractable AES-GCM-256 vault key. Nothing secret is ever stored.
 */
export const HKDF_INFO = 'dc-vault-v1';
export const PRF_SALT_BYTES = 32;
export const PRF_SECRET_BYTES = 32;
const RP_NAME = 'Desk Conversations';
const encoder = new TextEncoder();
/** Browser globals, all optional: absent in Bun/Node (unit tests) and in old browsers. */
const browser = globalThis as Partial<typeof globalThis>;

/** The slice of `navigator.credentials` used here; injectable so unit tests need no authenticator. */
export interface PasskeyContainer {
  create(options: { publicKey: PublicKeyCredentialCreationOptions }): Promise<unknown>;
  get(options: { publicKey: PublicKeyCredentialRequestOptions }): Promise<unknown>;
}

export type PasskeyDeps = {
  container?: PasskeyContainer;
  /** relying-party id; default: the page's hostname */
  rpId?: string;
  crypto?: CryptoDeps;
};

/** `PublicKeyCredential` as far as the vault reads it. */
type PublicKeyCredentialLike = {
  rawId?: ArrayBuffer | ArrayBufferView;
  getClientExtensionResults?: () => {
    prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } };
  };
};

export type PasskeySupport = 'supported' | 'unsupported' | 'unknown';

/**
 * Can this browser do passkeys with PRF? `getClientCapabilities()` (`extension:prf`) answers precisely where it
 * exists; elsewhere WebAuthn being present means "unknown, try it" — only a real `create()` reveals PRF support.
 */
export async function detectPasskeySupport(
  ctor: unknown = browser.PublicKeyCredential,
  secureContext: boolean = browser.isSecureContext ?? true,
): Promise<PasskeySupport> {
  if (!ctor || !secureContext) return 'unsupported';
  // `getClientCapabilities` is missing from older lib.dom typings and from older browsers: probed at runtime below
  const withCaps = ctor as { getClientCapabilities?: () => Promise<Record<string, boolean | undefined>> };
  if (typeof withCaps.getClientCapabilities !== 'function') return 'unknown';
  try {
    const prf = (await withCaps.getClientCapabilities())['extension:prf'];
    return prf === true ? 'supported' : prf === false ? 'unsupported' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function resolveContainer(deps: PasskeyDeps): PasskeyContainer {
  const container = deps.container ?? browser.navigator?.credentials;
  if (!container) throw new VaultManagerError('passkey-unsupported', 'WebAuthn is not available in this browser');
  return container;
}

const resolveRpId = (deps: PasskeyDeps): string | undefined => deps.rpId ?? browser.location?.hostname ?? undefined;

/** User dismissed/timed out the prompt vs. everything else. */
function mapWebAuthnError(e: unknown): VaultManagerError {
  if (e instanceof VaultManagerError) return e;
  const name = e instanceof Error ? e.name : undefined;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return new VaultManagerError('passkey-cancelled', 'The passkey prompt was dismissed or timed out', { cause: e });
  }
  if (name === 'NotSupportedError' || name === 'SecurityError') {
    return new VaultManagerError('passkey-unsupported', 'Passkeys are not available here', { cause: e });
  }
  return new VaultManagerError('passkey-failed', 'The passkey operation failed', { cause: e });
}

const bytesOf = (b: ArrayBuffer | ArrayBufferView): Uint8Array =>
  b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** Creates a resident-preferred, user-verifying passkey with the PRF extension enabled. */
export async function registerPasskey(deps: PasskeyDeps = {}): Promise<{ credentialId: string; rpId?: string }> {
  const container = resolveContainer(deps);
  const rng = deps.crypto ?? defaultCrypto();
  const rpId = resolveRpId(deps);
  let credential: PublicKeyCredentialLike | null;
  try {
    credential = (await container.create({
      publicKey: {
        rp: { name: RP_NAME, ...(rpId ? { id: rpId } : {}) },
        user: { id: rng.getRandomValues(new Uint8Array(16)), name: 'vault', displayName: `${RP_NAME} vault` },
        challenge: rng.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: 120_000,
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredentialLike | null;
  } catch (e) {
    throw mapWebAuthnError(e);
  }
  if (!credential?.rawId) throw new VaultManagerError('passkey-failed', 'The authenticator returned no credential');
  if (credential.getClientExtensionResults?.().prf?.enabled !== true) {
    throw new VaultManagerError('passkey-unsupported', 'This authenticator does not support the WebAuthn PRF extension');
  }
  return { credentialId: toBase64Url(bytesOf(credential.rawId)), ...(rpId ? { rpId } : {}) };
}

/** Asks the authenticator (user verification) for the PRF secret of `prfSalt` and HKDFs it into the vault key. */
export async function derivePasskeyKey(meta: Pick<PasskeyMeta, 'credentialId' | 'prfSalt' | 'rpId'>, deps: PasskeyDeps = {}): Promise<CryptoKey> {
  const container = resolveContainer(deps);
  const crypto = deps.crypto ?? defaultCrypto();
  const rpId = meta.rpId ?? resolveRpId(deps);
  let credential: PublicKeyCredentialLike | null;
  try {
    credential = (await container.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        ...(rpId ? { rpId } : {}),
        allowCredentials: [{ type: 'public-key', id: fromBase64Url(meta.credentialId) }],
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf: { eval: { first: fromBase64(meta.prfSalt) } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredentialLike | null;
  } catch (e) {
    throw mapWebAuthnError(e);
  }
  const first = credential?.getClientExtensionResults?.().prf?.results?.first;
  if (!first) throw new VaultManagerError('passkey-unsupported', 'The authenticator returned no PRF result');
  const secret = bytesOf(first);
  if (secret.length !== PRF_SECRET_BYTES) throw new VaultManagerError('passkey-failed', 'The PRF secret has an unexpected length');
  const material = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(HKDF_INFO) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Registers a new passkey, evaluates its PRF once and returns the key plus the persistable metadata. */
export async function createPasskeySetup(deps: PasskeyDeps = {}): Promise<{ key: CryptoKey; meta: PasskeyMeta }> {
  const crypto = deps.crypto ?? defaultCrypto();
  const registered = await registerPasskey(deps);
  const prfSalt = toBase64(crypto.getRandomValues(new Uint8Array(PRF_SALT_BYTES)));
  const key = await derivePasskeyKey({ credentialId: registered.credentialId, prfSalt, ...(registered.rpId ? { rpId: registered.rpId } : {}) }, deps);
  const verifier = await createVerifier(key, crypto);
  return { key, meta: { credentialId: registered.credentialId, prfSalt, ...(registered.rpId ? { rpId: registered.rpId } : {}), verifier } };
}

/** Evaluates the stored passkey and checks the key against the verifier. */
export async function unlockPasskeyKey(meta: PasskeyMeta, deps: PasskeyDeps = {}): Promise<CryptoKey> {
  const key = await derivePasskeyKey(meta, deps);
  if (!(await checkVerifier(key, meta.verifier, deps.crypto ?? defaultCrypto()))) {
    throw new VaultManagerError('passkey-failed', 'The passkey produced a different key than the one that protects the vault');
  }
  return key;
}
