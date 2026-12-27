import { describe, expect, test } from 'bun:test';
import type { HttpOptions, HttpResponse } from '@capacitor/core';
import { bytesToBase64 } from './pcm';
import { createNativeFetch, nativeResponseBytes, responseFromNative } from './nativeHttp';

const ok = (over: Partial<HttpResponse> & { error?: boolean }): HttpResponse => ({ status: 200, headers: {}, url: 'https://x.test/a', data: '', ...over });

function recorder(result: HttpResponse | (() => Promise<HttpResponse>)) {
  const calls: HttpOptions[] = [];
  const request = async (o: HttpOptions): Promise<HttpResponse> => {
    calls.push(o);
    return typeof result === 'function' ? result() : result;
  };
  return { calls, fetch: createNativeFetch({ request }) };
}

describe('response construction', () => {
  test('binary bodies arrive as base64 and survive byte for byte', async () => {
    const bytes = Uint8Array.from([0, 255, 128, 1, 2, 3, 254]);
    const { fetch, calls } = recorder(ok({ headers: { 'Content-Type': 'application/octet-stream' }, data: bytesToBase64(bytes) }));
    const res = await fetch('https://x.test/model.bin');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(calls[0]!.responseType).toBe('arraybuffer');
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });

  test('text bodies decode as UTF-8 through base64', async () => {
    const data = bytesToBase64(new TextEncoder().encode('Grüße 👋'));
    const res = responseFromNative(ok({ headers: { 'content-type': 'text/plain; charset=utf-8' }, data }), 'https://x.test/a', 'GET');
    expect(await res.text()).toBe('Grüße 👋');
  });

  test('JSON responses (already parsed natively) are re-serialised for res.json()', async () => {
    const res = responseFromNative(ok({ headers: { 'Content-Type': 'application/json; charset=utf-8' }, data: { a: [1, 2.5, null], b: 'x' } }), 'https://x.test/a', 'GET');
    expect(await res.json()).toEqual({ a: [1, 2.5, null], b: 'x' });
  });

  test('JSON null, unquoted JSON strings and empty bodies', () => {
    const json = { 'content-type': 'application/json' };
    expect(new TextDecoder().decode(nativeResponseBytes(ok({ headers: json, data: null })))).toBe('null');
    expect(new TextDecoder().decode(nativeResponseBytes(ok({ headers: json, data: 'hello' })))).toBe('"hello"');
    // valid JSON text that the native layer could not turn into an object stays as is
    expect(new TextDecoder().decode(nativeResponseBytes(ok({ headers: json, data: '{"a":1}' })))).toBe('{"a":1}');
    expect(nativeResponseBytes(ok({ headers: json, data: '' })).byteLength).toBe(0);
  });

  test('error responses with a non-JSON type carry plain text, not base64', async () => {
    const res = responseFromNative(ok({ status: 503, error: true, headers: { 'Content-Type': 'text/html' }, data: '<h1>Down</h1>' }), 'https://x.test/a', 'GET');
    expect(res.status).toBe(503);
    expect(res.ok).toBe(false);
    expect(await res.text()).toBe('<h1>Down</h1>');
  });

  test('status, headers (case-insensitive), url and redirected', async () => {
    const res = responseFromNative(
      ok({ status: 201, url: 'https://x.test/final', headers: { 'X-Thing': 'a, b', null: 'HTTP/1.1 201' }, data: '' }),
      'https://x.test/start',
      'POST',
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('x-thing')).toBe('a, b');
    expect(res.headers.has('null')).toBe(false);
    expect(res.url).toBe('https://x.test/final');
    expect(res.redirected).toBe(true);
  });

  test('null-body statuses and HEAD produce a body-less Response', async () => {
    expect(responseFromNative(ok({ status: 204 }), 'https://x.test/a', 'GET').body).toBeNull();
    expect(responseFromNative(ok({ status: 304 }), 'https://x.test/a', 'GET').status).toBe(304);
    expect(responseFromNative(ok({ data: 'AAAA' }), 'https://x.test/a', 'HEAD').body).toBeNull();
  });

  test('status 0 (no connection) is a network error', () => {
    expect(() => responseFromNative(ok({ status: 0 }), 'https://x.test/a', 'GET')).toThrow(TypeError);
  });
});

describe('request building', () => {
  test('JSON string body keeps its content type and is passed as text', async () => {
    const { fetch, calls } = recorder(ok({}));
    await fetch('https://x.test/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer k' }, body: '{"q":1}' });
    expect(calls[0]).toMatchObject({ url: 'https://x.test/api', method: 'POST', data: '{"q":1}', headers: { 'content-type': 'application/json', authorization: 'Bearer k' } });
    expect(calls[0]!.dataType).toBeUndefined();
  });

  test('a body without Content-Type gets one (the native layer drops bodies otherwise)', async () => {
    const { fetch, calls } = recorder(ok({}));
    await fetch('https://x.test/a', { method: 'PUT', body: 'plain' });
    await fetch('https://x.test/a', { method: 'PUT', body: new URLSearchParams({ a: '1', b: 'x y' }) });
    expect(calls[0]!.headers!['content-type']).toBe('text/plain;charset=UTF-8');
    expect(calls[1]!.headers!['content-type']).toBe('application/x-www-form-urlencoded;charset=UTF-8');
    expect(calls[1]!.data).toBe('a=1&b=x+y');
  });

  test('binary bodies go as base64 with dataType "file"', async () => {
    const { fetch, calls } = recorder(ok({}));
    const bytes = Uint8Array.from([1, 2, 3, 250]);
    await fetch('https://x.test/up', { method: 'POST', body: bytes });
    await fetch('https://x.test/up', { method: 'POST', body: new Blob([bytes], { type: 'audio/wav' }) });
    for (const c of calls) {
      expect(c.dataType).toBe('file');
      expect(c.data).toBe(bytesToBase64(bytes));
    }
    expect(calls[0]!.headers!['content-type']).toBe('application/octet-stream');
    expect(calls[1]!.headers!['content-type']).toBe('audio/wav');
  });

  test('GET with a body is rejected like fetch does', async () => {
    const { fetch } = recorder(ok({}));
    await expect(fetch('https://x.test/a', { body: 'x' })).rejects.toThrow(TypeError);
  });

  test('redirect: manual/error disable native redirects; error throws on 3xx', async () => {
    const manual = recorder(ok({ status: 302, headers: { Location: '/b' } }));
    const res = await manual.fetch('https://x.test/a', { redirect: 'manual' });
    expect(manual.calls[0]!.disableRedirects).toBe(true);
    expect(res.status).toBe(302);
    const strict = recorder(ok({ status: 301 }));
    await expect(strict.fetch('https://x.test/a', { redirect: 'error' })).rejects.toThrow(TypeError);
    const follow = recorder(ok({}));
    await follow.fetch('https://x.test/a');
    expect(follow.calls[0]!.disableRedirects).toBeUndefined();
  });

  test('native failures surface as TypeError like fetch network errors', async () => {
    const { fetch } = recorder(() => Promise.reject(new Error('java.net.UnknownHostException')));
    await expect(fetch('https://nope.test/')).rejects.toThrow(TypeError);
  });
});

describe('abort', () => {
  test('an already aborted signal never reaches the native layer', async () => {
    const { fetch, calls } = recorder(ok({}));
    const ac = new AbortController();
    ac.abort();
    await expect(fetch('https://x.test/a', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(0);
  });

  test('aborting mid-flight rejects immediately and discards the late result', async () => {
    let release!: (r: HttpResponse) => void;
    const { fetch } = recorder(() => new Promise<HttpResponse>((r) => (release = r)));
    const ac = new AbortController();
    const p = fetch('https://x.test/slow', { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    release(ok({}));
  });

  test('AbortSignal.timeout works as the request timeout', async () => {
    const { fetch } = recorder(() => new Promise<HttpResponse>(() => undefined));
    await expect(fetch('https://x.test/hang', { signal: AbortSignal.timeout(20) })).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
