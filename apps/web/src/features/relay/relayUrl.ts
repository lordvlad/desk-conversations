import { normalizeRelayUrl } from '@dc/engines';
import { settingsStore } from '@dc/store';

/** settings extra owned by P6 (DESIGN §3): base URL of the self-hosted relay, readable by every feature. */
export const RELAY_URL_KEY = 'relay.url';

export type RelayUrlCommit = { ok: true; url: string | undefined } | { ok: false };

/** Saves the normalised URL (empty input removes it). `ok: false` for input that is not an http(s)/ws(s) URL. */
export function commitRelayUrl(input: string): RelayUrlCommit {
  if (input.trim() === '') {
    settingsStore.getState().setExtra(RELAY_URL_KEY, undefined);
    return { ok: true, url: undefined };
  }
  const url = normalizeRelayUrl(input);
  if (!url) return { ok: false };
  settingsStore.getState().setExtra(RELAY_URL_KEY, url);
  return { ok: true, url };
}
