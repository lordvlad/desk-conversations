/**
 * Pure service-worker logic (no `self`, no build-time globals) so it can be unit-tested.
 * `apps/web/src/sw.ts` wires these into the real worker events.
 */

export const SHELL_CACHE_PREFIX = 'dc-shell-';
export const INDEX_PATH = 'index.html';

export const shellCacheName = (version: string): string => `${SHELL_CACHE_PREFIX}${version}`;

/**
 * Caches to delete on activate: other app-shell generations only. Anything that is not a `dc-shell-*`
 * cache (notably the `dc-models-v1` model cache) is never touched.
 */
export const staleShellCaches = (names: readonly string[], version: string): string[] =>
  names.filter((n) => n.startsWith(SHELL_CACHE_PREFIX) && n !== shellCacheName(version));

export const ISOLATION_HEADERS = {
  'Cross-Origin-Embedder-Policy': 'credentialless',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'cross-origin',
} as const;

/**
 * Re-wraps a response with the COOP/COEP/CORP headers that make the page cross-origin isolated (coi-serviceworker
 * technique). Opaque and opaque-redirect responses (status 0) cannot be re-wrapped and are returned untouched.
 */
export function withIsolationHeaders(response: Response): Response {
  if (response.status === 0 || response.type === 'opaque' || response.type === 'opaqueredirect') return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(ISOLATION_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export type RequestLike = Pick<Request, 'method' | 'url' | 'cache' | 'mode'>;

/** Which requests the worker answers: GET over http(s); never `only-if-cached` unless same-origin (Chrome quirk). */
export function shouldHandle(request: RequestLike): boolean {
  if (request.method !== 'GET') return false;
  if (!/^https?:/i.test(request.url)) return false;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return false;
  return true;
}

/** `credentialless` COEP requires cross-origin no-cors subresource requests to be sent without credentials. */
export function needsCredentialsOmit(request: Pick<Request, 'mode' | 'url'>, selfOrigin: string): boolean {
  return request.mode === 'no-cors' && new URL(request.url).origin !== selfOrigin;
}

/** Build manifest entries are relative to the SW scope; the cache keys are the absolute URLs. */
export function resolvePrecacheUrls(manifest: readonly string[], scope: string): string[] {
  return manifest.map((entry) => new URL(entry, scope).href);
}

const stripSearchAndHash = (url: string): string => {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href;
};

/**
 * Which precached URL answers this request, or `null` to go to the network.
 * - exact URL match (including query string) for subresources;
 * - navigations ignore the query string, and any navigation under the scope that matches no file gets `index.html`
 *   (the scope root `…/` and hash routes are the common case).
 */
export function resolveShellUrl(
  request: Pick<Request, 'url' | 'mode'>,
  scope: string,
  precached: ReadonlySet<string>,
): string | null {
  const url = new URL(request.url);
  url.hash = '';
  if (request.mode !== 'navigate') return precached.has(url.href) ? url.href : null;
  const bare = stripSearchAndHash(request.url);
  if (precached.has(bare)) return bare;
  if (!bare.startsWith(scope)) return null;
  const index = new URL(INDEX_PATH, scope).href;
  return precached.has(index) ? index : null;
}
