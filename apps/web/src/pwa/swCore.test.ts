import { describe, expect, test } from 'bun:test';
import {
  needsCredentialsOmit,
  resolvePrecacheUrls,
  resolveShellUrl,
  shellCacheName,
  shouldHandle,
  staleShellCaches,
  withIsolationHeaders,
} from './swCore';

describe('withIsolationHeaders', () => {
  test('adds COOP/COEP/CORP and preserves status, statusText, body and other headers', async () => {
    const original = new Response('hello', {
      status: 203,
      statusText: 'Non-Authoritative',
      headers: { 'Content-Type': 'text/plain', 'X-Custom': 'keep', 'Cross-Origin-Opener-Policy': 'unsafe-none' },
    });
    const wrapped = withIsolationHeaders(original);
    expect(wrapped.status).toBe(203);
    expect(wrapped.statusText).toBe('Non-Authoritative');
    expect(await wrapped.text()).toBe('hello');
    expect(wrapped.headers.get('content-type')).toBe('text/plain');
    expect(wrapped.headers.get('x-custom')).toBe('keep');
    expect(wrapped.headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect(wrapped.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(wrapped.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
  });

  test('handles bodiless statuses (204/304) without throwing', () => {
    expect(withIsolationHeaders(new Response(null, { status: 204 })).status).toBe(204);
    expect(withIsolationHeaders(new Response(null, { status: 304 })).status).toBe(304);
  });

  test('leaves opaque responses (status 0) untouched', () => {
    const opaque = { status: 0, type: 'opaque', headers: new Headers() } as unknown as Response;
    expect(withIsolationHeaders(opaque)).toBe(opaque);
    const opaqueRedirect = { status: 0, type: 'opaqueredirect', headers: new Headers() } as unknown as Response;
    expect(withIsolationHeaders(opaqueRedirect)).toBe(opaqueRedirect);
  });
});

describe('shouldHandle', () => {
  const req = (over: Partial<Pick<Request, 'method' | 'url' | 'cache' | 'mode'>> = {}) => ({
    method: 'GET',
    url: 'https://x.test/a.js',
    cache: 'default' as RequestCache,
    mode: 'no-cors' as RequestMode,
    ...over,
  });
  test('GET over http(s) is handled', () => {
    expect(shouldHandle(req())).toBe(true);
    expect(shouldHandle(req({ url: 'http://localhost:3000/' }))).toBe(true);
  });
  test('non-GET is never intercepted', () => {
    expect(shouldHandle(req({ method: 'POST' }))).toBe(false);
    expect(shouldHandle(req({ method: 'PUT' }))).toBe(false);
  });
  test('non-http(s) schemes are skipped', () => {
    expect(shouldHandle(req({ url: 'chrome-extension://abc/x.js' }))).toBe(false);
  });
  test('only-if-cached is skipped unless same-origin', () => {
    expect(shouldHandle(req({ cache: 'only-if-cached', mode: 'no-cors' }))).toBe(false);
    expect(shouldHandle(req({ cache: 'only-if-cached', mode: 'cors' }))).toBe(false);
    expect(shouldHandle(req({ cache: 'only-if-cached', mode: 'same-origin' }))).toBe(true);
  });
});

describe('needsCredentialsOmit', () => {
  test('cross-origin no-cors only', () => {
    const o = 'https://app.test';
    expect(needsCredentialsOmit({ mode: 'no-cors', url: 'https://cdn.test/m.onnx' }, o)).toBe(true);
    expect(needsCredentialsOmit({ mode: 'cors', url: 'https://cdn.test/m.onnx' }, o)).toBe(false);
    expect(needsCredentialsOmit({ mode: 'no-cors', url: 'https://app.test/a.png' }, o)).toBe(false);
  });
});

describe('cache names', () => {
  test('only other dc-shell generations are stale; the model cache and foreign caches survive', () => {
    const names = ['dc-shell-aaa', 'dc-shell-bbb', 'dc-models-v1', 'workbox-x', 'dc-shell-ccc'];
    expect(staleShellCaches(names, 'bbb')).toEqual(['dc-shell-aaa', 'dc-shell-ccc']);
    expect(staleShellCaches(['dc-models-v1'], 'bbb')).toEqual([]);
    expect(shellCacheName('bbb')).toBe('dc-shell-bbb');
  });
});

describe('precache resolution', () => {
  const scope = 'https://lordvlad.github.io/desk-conversations/';
  const manifest = ['index.html', 'chunk-a.js', 'icons/icon-192.png', 'workers/pcm.worklet.js'];
  const urls = resolvePrecacheUrls(manifest, scope);

  test('entries resolve against the scope, not the origin root', () => {
    expect(urls).toEqual([
      'https://lordvlad.github.io/desk-conversations/index.html',
      'https://lordvlad.github.io/desk-conversations/chunk-a.js',
      'https://lordvlad.github.io/desk-conversations/icons/icon-192.png',
      'https://lordvlad.github.io/desk-conversations/workers/pcm.worklet.js',
    ]);
  });

  const set = new Set(urls);
  const nav = (url: string) => ({ url, mode: 'navigate' as RequestMode });
  const sub = (url: string) => ({ url, mode: 'no-cors' as RequestMode });

  test('subresources need an exact match', () => {
    expect(resolveShellUrl(sub(`${scope}chunk-a.js`), scope, set)).toBe(`${scope}chunk-a.js`);
    expect(resolveShellUrl(sub(`${scope}chunk-a.js?x=1`), scope, set)).toBeNull();
    expect(resolveShellUrl(sub(`${scope}nope.js`), scope, set)).toBeNull();
    expect(resolveShellUrl(sub('https://cdn.test/chunk-a.js'), scope, set)).toBeNull();
  });

  test('navigations: scope root, query strings and hash routes get index.html', () => {
    const index = `${scope}index.html`;
    expect(resolveShellUrl(nav(scope), scope, set)).toBe(index);
    expect(resolveShellUrl(nav(`${scope}?utm=1#/live`), scope, set)).toBe(index);
    expect(resolveShellUrl(nav(`${scope}index.html?x`), scope, set)).toBe(index);
    expect(resolveShellUrl(nav(`${scope}some/deep/link`), scope, set)).toBe(index);
  });

  test('navigations to a precached file return that file; outside the scope go to the network', () => {
    expect(resolveShellUrl(nav(`${scope}icons/icon-192.png`), scope, set)).toBe(`${scope}icons/icon-192.png`);
    expect(resolveShellUrl(nav('https://lordvlad.github.io/other/'), scope, set)).toBeNull();
  });

  test('without index.html in the precache nothing is substituted', () => {
    expect(resolveShellUrl(nav(scope), scope, new Set([`${scope}chunk-a.js`]))).toBeNull();
  });
});
