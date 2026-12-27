export * from './ops';
export * from './db';
export * from './appearance';
export * from './presets';
export * from './settings';
export * from './transcript';
export * from './persistence';
export * from './history';
export * from './participants';
export * from './crypto/vault';
export * from './crypto/credentials';
export * from './crypto/voiceProfiles';
export * from './assets';
export * from './export';
// credential-vault upgrade (passkey / passphrase / local key, re-seal, idle lock)
export { VaultManager } from './crypto/vaultManager';
export type { UnlockHandler, VaultBroadcast, VaultLockState, VaultManagerDeps, VaultSnapshot } from './crypto/vaultManager';
export { VaultManagerError, type VaultManagerErrorCode } from './crypto/vaultErrors';
export { VAULT_META_KEY, VAULT_MODES, type VaultMeta, type VaultMode } from './crypto/vaultMeta';
export { MIN_PASSPHRASE_LENGTH, PBKDF2_ITERATIONS, passphraseLength } from './crypto/passphrase';
export { detectPasskeySupport, type PasskeyContainer, type PasskeySupport } from './crypto/passkey';
export { resealAll, type ResealOptions, type ResealResult } from './crypto/reseal';
export {
  createIdleLock,
  DEFAULT_IDLE_LOCK_MINUTES,
  IDLE_LOCK_EXTRA_KEY,
  IDLE_LOCK_OPTIONS,
  normalizeIdleMinutes,
  type IdleClock,
  type IdleLock,
  type IdleLockOptions,
  type IdleLockTarget,
} from './crypto/idleLock';
