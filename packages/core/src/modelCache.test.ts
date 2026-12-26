import { describe, expect, test } from 'bun:test';
import {
  ModelIntegrityError,
  deleteModel,
  fetchModel,
  getCachedModel,
  listCachedModels,
  pruneOldVersions,
  sha256Hex,
  type CacheLike,
  type CacheStorageLike,
  type ModelSpec,
} from './modelCache';

/** Minimal in-memory Cache API: responses are stored as bytes + headers and re-materialised on match. */
function fakeCaches() {
  const stores = new Map<string, Map<string, { body: Uint8Array; headers: [string, string][] }>>();
  const open = async (name: string): Promise<CacheLike> => {
    const m = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
    const key = (r: RequestInfo | URL) => (typeof r === 'string' ? r : r instanceof URL ? r.href : r.url);
    return {
      async match(r) {
        const e = m.get(key(r));
        return e ? new Response(e.body as BufferSource, { headers: e.headers }) : undefined;
      },
      async put(r, res) {
        m.set(key(r), { body: new Uint8Array(await res.arrayBuffer()), headers: [...res.headers] });
      },
      async delete(r) {
        return m.delete(key(r));
      },
      async keys() {
        return [...m.keys()].map((url) => new Request(url));
      },
    } as CacheLike;
  };
  const caches: CacheStorageLike = { open, delete: async (n) => stores.delete(n) };
  return { caches, stores };
}

const bytes = new TextEncoder().encode('pretend this is an onnx model');
async function specFor(version = '1'): Promise<ModelSpec> {
  return { id: 'silero-vad', version, url: 'https://cdn.example/vad.onnx', sha256: await sha256Hex(bytes), bytes: bytes.length };
}
const okFetch = (data = bytes) => (async () => new Response(data as BufferSource, { headers: { 'content-length': String(data.length) } })) as unknown as typeof fetch;

describe('model cache', () => {
  test('downloads once, verifies, then serves from cache without fetching', async () => {
    const { caches } = fakeCaches();
    const spec = await specFor();
    let calls = 0;
    const counting = (async (...a: Parameters<typeof fetch>) => (calls++, okFetch()(...a))) as typeof fetch;
    const progress: number[] = [];
    const a = await fetchModel(spec, { caches, fetchImpl: counting, onProgress: (l) => progress.push(l) });
    const b = await fetchModel(spec, { caches, fetchImpl: counting });
    expect(new TextDecoder().decode(a)).toBe('pretend this is an onnx model');
    expect(new Uint8Array(b)).toEqual(new Uint8Array(a));
    expect(calls).toBe(1);
    expect(progress.at(-1)).toBe(bytes.length);
  });

  test('a download with the wrong hash throws and caches nothing', async () => {
    const { caches } = fakeCaches();
    const spec = await specFor();
    const evil = new TextEncoder().encode('tampered');
    await expect(fetchModel(spec, { caches, fetchImpl: okFetch(evil) })).rejects.toBeInstanceOf(ModelIntegrityError);
    expect(await listCachedModels({ caches })).toEqual([]);
  });

  test('a corrupted cached copy is detected, evicted and re-downloaded', async () => {
    const { caches, stores } = fakeCaches();
    const spec = await specFor();
    await fetchModel(spec, { caches, fetchImpl: okFetch() });
    const store = stores.get('dc-models-v1')!;
    for (const e of store.values()) e.body = new TextEncoder().encode('bit rot');
    expect(await getCachedModel(spec, { caches })).toBeUndefined();
    expect(store.size).toBe(0);
    let calls = 0;
    const f = (async (...a: Parameters<typeof fetch>) => (calls++, okFetch()(...a))) as typeof fetch;
    await fetchModel(spec, { caches, fetchImpl: f });
    expect(calls).toBe(1);
  });

  test('versions are separate cache keys; prune and delete operate per id/version', async () => {
    const { caches } = fakeCaches();
    await fetchModel(await specFor('1'), { caches, fetchImpl: okFetch() });
    await fetchModel(await specFor('2'), { caches, fetchImpl: okFetch() });
    expect((await listCachedModels({ caches })).map((m) => m.version).sort()).toEqual(['1', '2']);
    await pruneOldVersions('silero-vad', '2', { caches });
    expect((await listCachedModels({ caches })).map((m) => m.version)).toEqual(['2']);
    expect(await deleteModel('silero-vad', undefined, { caches })).toBe(1);
    expect(await listCachedModels({ caches })).toEqual([]);
  });

  test('HTTP errors surface and are not cached', async () => {
    const { caches } = fakeCaches();
    const f = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    await expect(fetchModel(await specFor(), { caches, fetchImpl: f })).rejects.toThrow('404');
    expect(await listCachedModels({ caches })).toEqual([]);
  });
});
