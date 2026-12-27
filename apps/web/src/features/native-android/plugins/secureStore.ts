import { registerPlugin } from '@capacitor/core';

/** Android Keystore (AES-256-GCM, StrongBox/TEE when available) — Kotlin: plugins/SecureStorePlugin. */
export interface SecureStorePlugin {
  /** 32 random bytes generated once and stored wrapped by the Keystore key; base64 for WebCrypto `importKey` */
  getVaultKey(): Promise<{ key: string; hardwareBacked: boolean }>;
  get(o: { key: string }): Promise<{ value: string | null }>;
  set(o: { key: string; value: string }): Promise<void>;
  remove(o: { key: string }): Promise<void>;
  isHardwareBacked(): Promise<{ hardwareBacked: boolean }>;
}

export const SecureStore = registerPlugin<SecureStorePlugin>('SecureStore');
