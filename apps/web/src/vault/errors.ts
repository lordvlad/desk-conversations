import { VaultManagerError } from '@dc/store';

/** `vault:errors.<code>` key for any failure of a vault operation. */
export function vaultErrorKey(e: unknown): string {
  return e instanceof VaultManagerError ? `vault:errors.${e.code}` : 'vault:errors.unknown';
}
