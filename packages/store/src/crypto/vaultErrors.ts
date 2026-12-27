/**
 * Errors of the credential-vault upgrade (VaultManager, passphrase/passkey providers, re-seal).
 * `code` is stable and maps to `vault:errors.<code>` in the web app.
 */
export type VaultManagerErrorCode =
  /** the vault is locked and the user did not (or could not) unlock it */
  | 'locked'
  | 'passphrase-too-short'
  | 'wrong-passphrase'
  /** the operation does not apply to the current mode (e.g. unlocking a passphrase vault with a passkey) */
  | 'wrong-mode'
  /** switching to this-device-only protection without the explicit acknowledgement */
  | 'ack-required'
  /** WebAuthn is missing, or the authenticator cannot evaluate the PRF extension */
  | 'passkey-unsupported'
  | 'passkey-cancelled'
  | 'passkey-failed'
  /** a stored credential / voice profile could not be re-encrypted (the vault is left untouched) */
  | 'reseal-failed'
  /** the rows changed while re-sealing; nothing was written */
  | 'reseal-conflict'
  /** persisted vault metadata is unreadable */
  | 'bad-meta'
  | 'storage-failed';

export class VaultManagerError extends Error {
  readonly code: VaultManagerErrorCode;
  constructor(code: VaultManagerErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultManagerError';
    this.code = code;
  }
}
