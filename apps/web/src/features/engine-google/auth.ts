/**
 * Google sign-in for the Cloud Speech-to-Text engine (DESIGN §8): an OAuth access token with the `cloud-platform`
 * scope. Two flows, chosen by what the page can do:
 *
 * - **popup** (Google Identity Services token client) when the page is not cross-origin isolated;
 * - **redirect** (implicit grant, token in the URL fragment) when it is — the service worker's COOP severs
 *   `window.opener`, which the popup needs (DESIGN §10.1/§13).
 *
 * The token lives in memory and, encrypted, in the credential vault (`oauth` credential of engine `google`) so a
 * session start finds it. It expires after about an hour; there is no refresh token in these flows.
 */
import { createStore } from 'zustand/vanilla';
import {
  buildGoogleAuthUrl,
  GOOGLE_SCOPE,
  parseGoogleAuthFragment,
  setGoogleTokenProvider,
  type GoogleToken,
} from '@dc/engines';
import { deleteCredential, getCredential, saveCredential, settingsStore } from '@dc/store';

export const GOOGLE_ENGINE_ID = 'google';
const PENDING_KEY = 'dc.google.oauth';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

export type GoogleAuthState = {
  token: GoogleToken | undefined;
  /** i18n code (`cloud:google.errors.<code>`) of the last failed sign-in */
  error: string | undefined;
  busy: boolean;
};

export const googleAuthStore = createStore<GoogleAuthState>(() => ({ token: undefined, error: undefined, busy: false }));

type TokenResponse = { access_token?: string; expires_in?: number | string; error?: string; scope?: string };
type TokenClient = { requestAccessToken(overrides?: { prompt?: string }): void };
type GisApi = {
  accounts: {
    oauth2: {
      initTokenClient(c: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type?: string }) => void;
      }): TokenClient;
      revoke(token: string, done?: () => void): void;
    };
  };
};

export const popupFlowAvailable = (): boolean => globalThis.crossOriginIsolated !== true;

export function configuredClientId(): string {
  const v = settingsStore.getState().engineConfigs[GOOGLE_ENGINE_ID]?.clientId;
  return typeof v === 'string' ? v.trim() : '';
}

/** The URL to register as an authorized redirect URI / JavaScript origin in the Google Cloud console. */
export function redirectUri(): string {
  return `${location.origin}${location.pathname}`;
}

let gisLoading: Promise<GisApi> | undefined;
function loadGis(): Promise<GisApi> {
  gisLoading ??= new Promise<GisApi>((resolve, reject) => {
    const have = (globalThis as { google?: GisApi }).google;
    if (have?.accounts?.oauth2) return resolve(have);
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => {
      const g = (globalThis as { google?: GisApi }).google;
      if (g?.accounts?.oauth2) resolve(g);
      else reject(new Error('gis-missing'));
    };
    s.onerror = () => reject(new Error('gis-blocked'));
    document.head.append(s);
  });
  gisLoading.catch(() => (gisLoading = undefined));
  return gisLoading;
}

async function adopt(token: GoogleToken): Promise<void> {
  googleAuthStore.setState({ token, error: undefined, busy: false });
  await saveCredential(GOOGLE_ENGINE_ID, { kind: 'oauth', accessToken: token.accessToken, expiresAt: token.expiresAt });
}

async function requestPopupToken(clientId: string, prompt: string | undefined, timeoutMs: number): Promise<GoogleToken> {
  const gis = await loadGis();
  return new Promise<GoogleToken>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    const client = gis.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPE,
      callback: (r) => {
        clearTimeout(timer);
        if (!r.access_token) return reject(new Error(r.error ?? 'no-token'));
        if (r.scope && !r.scope.split(' ').includes(GOOGLE_SCOPE)) return reject(new Error('scope-not-granted'));
        resolve({ accessToken: r.access_token, expiresAt: Date.now() + Number(r.expires_in ?? 3600) * 1000 });
      },
      error_callback: (e) => {
        clearTimeout(timer);
        reject(new Error(e.type ?? 'popup-failed'));
      },
    });
    client.requestAccessToken(prompt === undefined ? undefined : { prompt });
  });
}

function errorCode(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/popup_closed|access_denied/.test(m)) return 'denied';
  if (m === 'gis-blocked' || m === 'gis-missing') return 'script-blocked';
  if (m === 'popup_failed_to_open') return 'popup-blocked';
  if (m === 'scope-not-granted') return 'scope';
  return 'failed';
}

/**
 * Starts the sign-in. Popup flow: resolves when the token arrived. Redirect flow: the page navigates away to Google
 * and comes back to the same route (see {@link installGoogleAuth}), so the promise never settles.
 */
export async function signInWithGoogle(): Promise<void> {
  const clientId = configuredClientId();
  if (clientId === '') {
    googleAuthStore.setState({ error: 'client-id' });
    return;
  }
  googleAuthStore.setState({ busy: true, error: undefined });
  if (!popupFlowAvailable()) {
    const state = crypto.randomUUID();
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, returnHash: location.hash }));
    location.assign(buildGoogleAuthUrl({ clientId, redirectUri: redirectUri(), state }));
    return new Promise<void>(() => undefined);
  }
  try {
    await adopt(await requestPopupToken(clientId, undefined, 120_000));
  } catch (e) {
    googleAuthStore.setState({ busy: false, error: errorCode(e) });
  }
}

export async function signOutGoogle(): Promise<void> {
  const token = googleAuthStore.getState().token;
  googleAuthStore.setState({ token: undefined, error: undefined, busy: false });
  await deleteCredential(GOOGLE_ENGINE_ID);
  const gis = (globalThis as { google?: GisApi }).google;
  if (token && gis?.accounts?.oauth2) gis.accounts.oauth2.revoke(token.accessToken);
}

/** Handles the redirect flow's return trip; must run before the router reads the hash. */
export function consumeGoogleRedirect(): void {
  const raw = sessionStorage.getItem(PENDING_KEY);
  if (!raw) return;
  let pending: { state?: string; returnHash?: string };
  try {
    pending = JSON.parse(raw) as typeof pending;
  } catch {
    sessionStorage.removeItem(PENDING_KEY);
    return;
  }
  const res = parseGoogleAuthFragment(location.hash, pending.state ?? '');
  if (!res) return; // not the response (yet): keep waiting
  sessionStorage.removeItem(PENDING_KEY);
  history.replaceState(null, '', `${location.pathname}${location.search}${pending.returnHash ?? ''}`);
  if (res.kind === 'token') void adopt(res.token);
  else googleAuthStore.setState({ error: res.error === 'access_denied' ? 'denied' : res.error === 'scope-not-granted' ? 'scope' : 'failed' });
}

/** Wires the redirect return, the vault's stored token and the silent-refresh provider used by the engine. */
export function installGoogleAuth(): void {
  consumeGoogleRedirect();
  void getCredential(GOOGLE_ENGINE_ID)
    .then((c) => {
      if (c?.kind === 'oauth' && c.expiresAt !== undefined && c.expiresAt > Date.now() && !googleAuthStore.getState().token) {
        googleAuthStore.setState({ token: { accessToken: c.accessToken, expiresAt: c.expiresAt } });
      }
    })
    .catch(() => undefined);
  setGoogleTokenProvider(async () => {
    const t = googleAuthStore.getState().token;
    if (t && t.expiresAt - 60_000 > Date.now()) return t;
    const clientId = configuredClientId();
    if (clientId === '' || !popupFlowAvailable()) return undefined;
    try {
      const fresh = await requestPopupToken(clientId, '', 15_000);
      await adopt(fresh);
      return fresh;
    } catch {
      return undefined;
    }
  });
}
