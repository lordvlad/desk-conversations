import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { MODEL_CACHE_NAME, modelKey, type CacheLike, type CacheStorageLike } from '@dc/core';
import { runtimeResources, variantResources, type PinnedResource } from './manifest';
import { deletePack, downloadResources, DownloadError, missingResources, packCachedBytes, readInstalled, verifyResources } from './store';

function fakeCaches() {
  const entries = new Map<string, { body: Uint8Array; headers: [string, string][] }>();
  const cache = {
    async match(r: RequestInfo | URL) {
      const e = entries.get(String(r));
      return e ? new Response(e.body as BufferSource, { headers: e.headers }) : undefined;
    },
    async put(r: RequestInfo | URL, res: Response) {
      // like the browser: the write only completes (or fails) once the whole body stream was consumed
      entries.set(String(r), { body: new Uint8Array(await res.arrayBuffer()), headers: [...res.headers] });
    },
    async delete(r: RequestInfo | URL) {
      return entries.delete(String(r));
    },
    async keys() {
      return [...entries.keys()].map((url) => new Request(url));
    },
  } as unknown as CacheLike;
  const caches: CacheStorageLike = { open: async (n) => (n === MODEL_CACHE_NAME ? cache : (undefined as never)), delete: async () => true };
  return { caches, entries };
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytes = (n: number, seed: number) => new Uint8Array(n).map((_, i) => (i * 7 + seed) & 0xff);

function resource(name: string, data: Uint8Array): PinnedResource {
  return { url: `https://models.test/${name}`, bytes: data.length, sha256: sha(data), key: modelKey(`t/${name}`, 'rev1'), label: name };
}

/** fetch that serves `files` in 700-byte chunks */
function serve(files: Record<string, Uint8Array>, log: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    log.push(url);
    const data = files[new URL(url).pathname.slice(1)];
    if (!data) return new Response('nope', { status: 404 });
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < data.length; i += 700) c.enqueue(data.slice(i, i + 700));
        c.close();
      },
    });
    return new Response(stream);
  }) as typeof fetch;
}

describe('model downloads', () => {
  const a = bytes(2000, 1);
  const b = bytes(1500, 2);

  test('streams, verifies and stores each file; progress covers the whole batch', async () => {
    const { caches, entries } = fakeCaches();
    const progress: number[] = [];
    await downloadResources([resource('a.bin', a), resource('b.bin', b)], {
      deps: { caches, fetchImpl: serve({ 'a.bin': a, 'b.bin': b }) },
      onProgress: (p) => progress.push(p.loadedBytes / p.totalBytes),
    });
    expect(entries.size).toBe(2);
    const stored = entries.get(modelKey('t/a.bin', 'rev1'))!;
    expect(stored.body).toEqual(a);
    expect(Object.fromEntries(stored.headers)['content-length']).toBe('2000');
    expect(progress.at(-1)).toBe(1);
    expect([...progress].sort((x, y) => x - y)).toEqual(progress);
  });

  test('a corrupted download is rejected and leaves nothing in the cache', async () => {
    const { caches, entries } = fakeCaches();
    const evil = a.slice();
    evil[1000] = evil[1000]! ^ 0xff;
    const err = await downloadResources([resource('a.bin', a)], { deps: { caches, fetchImpl: serve({ 'a.bin': evil }) } }).catch((e) => e);
    expect(err).toBeInstanceOf(DownloadError);
    expect(err.code).toBe('integrity');
    expect(entries.size).toBe(0);
  });

  test('wrong length and HTTP errors are reported distinctly', async () => {
    const { caches, entries } = fakeCaches();
    const short = await downloadResources([resource('a.bin', a)], { deps: { caches, fetchImpl: serve({ 'a.bin': a.slice(0, 1999) }) } }).catch((e) => e);
    expect(short.code).toBe('size');
    const missing = await downloadResources([resource('zzz.bin', a)], { deps: { caches, fetchImpl: serve({}) } }).catch((e) => e);
    expect(missing.code).toBe('http');
    expect(entries.size).toBe(0);
  });

  test('cancelling via AbortSignal stops with code "aborted"', async () => {
    const { caches } = fakeCaches();
    const ctl = new AbortController();
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_, reject) => {
        const fail = () => reject(new DOMException('x', 'AbortError'));
        if (init?.signal?.aborted) fail();
        else init?.signal?.addEventListener('abort', fail);
      })) as typeof fetch;
    const p = downloadResources([resource('a.bin', a)], { deps: { caches, fetchImpl: f }, signal: ctl.signal }).catch((e) => e);
    ctl.abort();
    expect((await p).code).toBe('aborted');
  });

  test('a retry only fetches what is still missing', async () => {
    const { caches } = fakeCaches();
    const ra = resource('a.bin', a);
    const rb = resource('b.bin', b);
    await downloadResources([ra], { deps: { caches, fetchImpl: serve({ 'a.bin': a }) } });
    const log: string[] = [];
    const installed = await readInstalled({ caches });
    const todo = [ra, rb].filter((r) => !installed.keys.has(r.key));
    await downloadResources(todo, { deps: { caches, fetchImpl: serve({ 'a.bin': a, 'b.bin': b }, log) } });
    expect(log).toEqual(['https://models.test/b.bin']);
  });

  test('verify re-hashes cached files and evicts tampered ones', async () => {
    const { caches, entries } = fakeCaches();
    const ra = resource('a.bin', a);
    const rb = resource('b.bin', b);
    await downloadResources([ra, rb], { deps: { caches, fetchImpl: serve({ 'a.bin': a, 'b.bin': b }) } });
    expect(await verifyResources([ra, rb], { deps: { caches } })).toEqual([]);
    entries.get(rb.key)!.body[5] = entries.get(rb.key)!.body[5]! ^ 1;
    expect(await verifyResources([ra, rb], { deps: { caches } })).toEqual(['b.bin']);
    expect(entries.has(rb.key)).toBe(false);
    expect(entries.has(ra.key)).toBe(true);
  });
});

describe('installed state of real packs', () => {
  /** put empty bodies with the manifest's content-length so presence/size checks pass (hashing is the download's job) */
  async function install(entries: Map<string, { body: Uint8Array; headers: [string, string][] }>, rs: PinnedResource[]) {
    for (const r of rs) entries.set(r.key, { body: new Uint8Array(0), headers: [['content-length', String(r.bytes)]] });
  }

  test('a variant counts as installed only when every file has its pinned size', async () => {
    const { caches, entries } = fakeCaches();
    const files = variantResources({ pack: 'moonshine-tiny', device: 'wasm' });
    await install(entries, files.slice(1));
    expect((await readInstalled({ caches })).variants.has('moonshine-tiny:wasm')).toBe(false);
    await install(entries, files);
    const state = await readInstalled({ caches });
    expect(state.variants.has('moonshine-tiny:wasm')).toBe(true);
    expect(state.runtime).toBe(false);
    expect(packCachedBytes('moonshine-tiny', state)).toBe(files.reduce((n, f) => n + f.bytes, 0));
    // consent dialog contents: only what's missing, runtime included
    const todo = missingResources([{ pack: 'moonshine-tiny', device: 'wasm' }, { pack: 'whisper-base', device: 'wasm' }], state);
    expect(todo.some((r) => r.label.startsWith('moonshine-tiny/'))).toBe(false);
    expect(todo.filter((r) => r.label.startsWith('onnxruntime-web/'))).toHaveLength(runtimeResources().length);
    expect(todo.filter((r) => r.label.startsWith('whisper-base/')).length).toBe(7);
  });

  test('deleting a pack removes all of its files and nothing else', async () => {
    const { caches, entries } = fakeCaches();
    await install(entries, [...variantResources({ pack: 'moonshine-tiny', device: 'wasm' }), ...variantResources({ pack: 'whisper-base', device: 'wasm' })]);
    expect(await deletePack('moonshine-tiny', { caches })).toBe(7);
    const state = await readInstalled({ caches });
    expect(state.variants.has('whisper-base:wasm')).toBe(true);
    expect(state.variants.has('moonshine-tiny:wasm')).toBe(false);
  });
});
