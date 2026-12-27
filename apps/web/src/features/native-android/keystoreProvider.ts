import type { KeyProvider } from '@dc/store';
import { base64ToBytes } from './pcm';
import { SecureStore, type SecureStorePlugin } from './plugins/secureStore';

export const KEYSTORE_PROVIDER_ID = 'android-keystore';

export type KeystoreProviderDeps = {
  plugin?: Pick<SecureStorePlugin, 'getVaultKey'>;
  subtle?: SubtleCrypto;
};

/**
 * Vault key supplied by the Android Keystore (`SecureStore.getVaultKey()` returns 32 random bytes that the
 * native side keeps wrapped by a hardware-backed Keystore key). The bytes are imported as a **non-extractable**
 * AES-GCM key once per process and zeroed right after; a failed attempt is not memoized so it can be retried.
 */
export function createKeystoreKeyProvider(deps: KeystoreProviderDeps = {}): KeyProvider {
  const plugin = deps.plugin ?? SecureStore;
  let key: Promise<CryptoKey> | undefined;

  const load = async (): Promise<CryptoKey> => {
    const { key: b64 } = await plugin.getVaultKey();
    const bytes = base64ToBytes(b64);
    try {
      if (bytes.byteLength !== 32) throw new Error(`Keystore vault key has ${bytes.byteLength} bytes, expected 32`);
      return await (deps.subtle ?? crypto.subtle).importKey('raw', bytes as Uint8Array<ArrayBuffer>, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    } finally {
      bytes.fill(0);
    }
  };

  return {
    id: KEYSTORE_PROVIDER_ID,
    getKey() {
      key ??= load().catch((e: unknown) => {
        key = undefined;
        throw e;
      });
      return key;
    },
  };
}
