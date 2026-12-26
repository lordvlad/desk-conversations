/**
 * Google OAuth helpers for the Cloud Speech-to-Text engine (DESIGN §8): a token for the `cloud-platform` scope.
 *
 * - The popup flow (Google Identity Services token client) lives in the web app. It needs `window.opener`, which
 *   the service worker's `Cross-Origin-Opener-Policy: same-origin` (cross-origin isolation, DESIGN §10.1) severs.
 * - In an isolated page the **redirect flow** (OAuth 2.0 implicit grant: the response comes back in the URL fragment)
 *   is used instead. These are its pure parts.
 */

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

export type GoogleToken = { accessToken: string; /** epoch ms */ expiresAt: number };

let tokenProvider: (() => Promise<GoogleToken | undefined>) | undefined;

/** The web app installs the function that obtains a fresh token (silent GIS refresh); `undefined` = interactive only. */
export function setGoogleTokenProvider(fn: (() => Promise<GoogleToken | undefined>) | undefined): void {
  tokenProvider = fn;
}

export function getGoogleTokenProvider(): (() => Promise<GoogleToken | undefined>) | undefined {
  return tokenProvider;
}

export function buildGoogleAuthUrl(o: { clientId: string; redirectUri: string; state: string; loginHint?: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: 'token',
    scope: GOOGLE_SCOPE,
    include_granted_scopes: 'true',
    state: o.state,
  });
  if (o.loginHint) q.set('login_hint', o.loginHint);
  return `${GOOGLE_AUTH_ENDPOINT}?${q.toString()}`;
}

export type GoogleAuthResponse =
  | { kind: 'token'; token: GoogleToken }
  | { kind: 'error'; error: string; description?: string };

/**
 * Parses `location.hash` after the redirect back. `undefined` when the fragment is not an OAuth response for this
 * `state` (an app route like `#/settings`, or a response that belongs to someone else), so it can be ignored.
 */
export function parseGoogleAuthFragment(hash: string, expectedState: string, now: number = Date.now()): GoogleAuthResponse | undefined {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw.includes('=')) return undefined;
  const q = new URLSearchParams(raw);
  if (q.get('state') !== expectedState || expectedState === '') return undefined;
  const error = q.get('error');
  if (error) return { kind: 'error', error, ...(q.get('error_description') ? { description: q.get('error_description')! } : {}) };
  const accessToken = q.get('access_token');
  if (!accessToken) return undefined;
  const scope = q.get('scope') ?? '';
  if (scope !== '' && !scope.split(' ').includes(GOOGLE_SCOPE)) return { kind: 'error', error: 'scope-not-granted' };
  const expiresIn = Number(q.get('expires_in') ?? '3600');
  return { kind: 'token', token: { accessToken, expiresAt: now + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000 } };
}
