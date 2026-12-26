/**
 * Service worker (built to `sw.js` by scripts/build.ts and scripts/dev.ts):
 *  1. app-shell precache, cache-first (versioned `dc-shell-<VERSION>`; the `dc-models-v1` cache is never touched);
 *  2. COOP/COEP injection so GitHub Pages (no custom headers) can be cross-origin isolated (§10.1).
 * Pure logic lives in ./pwa/swCore.ts.
 */
import {
  needsCredentialsOmit,
  resolvePrecacheUrls,
  resolveShellUrl,
  shellCacheName,
  shouldHandle,
  staleShellCaches,
  withIsolationHeaders,
} from './pwa/swCore';

/** Replaced by `define` at build time. In dev the precache is empty and the cache is bypassed entirely. */
declare const __DC_SW_VERSION__: string;
declare const __DC_PRECACHE__: readonly string[];
declare const __DC_SW_DEV__: boolean;

// `lib.dom` (needed by the rest of the app) has no ServiceWorkerGlobalScope; describe only what is used here.
interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}
interface MessageEventLike extends ExtendableEventLike {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
  readonly source: { postMessage(message: unknown): void } | null;
}
interface ServiceWorkerGlobalScope {
  readonly registration: { readonly scope: string };
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEventLike) => void): void;
}
declare const self: ServiceWorkerGlobalScope;

const VERSION = __DC_SW_VERSION__;
const DEV = __DC_SW_DEV__;
const CACHE_NAME = shellCacheName(VERSION);
const SCOPE = self.registration.scope;
const PRECACHE_URLS = resolvePrecacheUrls(__DC_PRECACHE__, SCOPE);
const PRECACHED = new Set(PRECACHE_URLS);

async function precache(): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      // `reload` bypasses the HTTP cache (Pages sends max-age=600) so a new version never precaches stale files.
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error(`precache ${url}: HTTP ${response.status}`);
      await cache.put(url, response);
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of staleShellCaches(await caches.keys(), VERSION)) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

async function respond(request: Request): Promise<Response> {
  if (!DEV) {
    const key = resolveShellUrl(request, SCOPE, PRECACHED);
    const cached = key ? await (await caches.open(CACHE_NAME)).match(key) : undefined;
    if (cached) return withIsolationHeaders(cached);
  }
  const outgoing = needsCredentialsOmit(request, location.origin) ? new Request(request, { credentials: 'omit' }) : request;
  return withIsolationHeaders(await fetch(outgoing));
}

self.addEventListener('fetch', (event) => {
  if (!shouldHandle(event.request)) return;
  event.respondWith(respond(event.request));
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown } | null;
  if (data?.type === 'skipWaiting') {
    void self.skipWaiting();
  } else if (data?.type === 'getVersion') {
    const reply = { type: 'version', version: VERSION };
    const port = event.ports[0];
    if (port) port.postMessage(reply);
    else event.source?.postMessage(reply);
  }
});
