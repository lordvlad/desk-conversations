/**
 * Model manager core: explicit-consent download with SHA-256 verification, Cache API persistence, deletion.
 *
 * Every file is fetched from its pinned Hugging Face revision (or the pinned ONNX Runtime build on jsDelivr), streamed
 * through an incremental hash into the Cache API, and the write fails if size or hash differ — nothing unverified is
 * ever stored. The cache is `dc-models-v1` (see `@dc/core` `modelCache`), so Diagnostics lists these files too.
 */
import { MODEL_CACHE_NAME, ModelIntegrityError, requestPersistentStorage, type CacheLike, type CacheStorageLike } from '@dc/core';
import { runtimeResources, sumBytes, variantResources, type PinnedResource, type VariantRef } from './manifest';
import { PACKS, type PackId } from './packs';
import { Sha256 } from './sha256';

export type StoreDeps = {
  caches?: CacheStorageLike;
  fetchImpl?: typeof fetch;
};

const DEVICES = ['wasm', 'webgpu'] as const;
const cachesOf = (d?: StoreDeps): CacheStorageLike => d?.caches ?? (globalThis.caches as unknown as CacheStorageLike);
const openCache = (d?: StoreDeps): Promise<CacheLike> => cachesOf(d).open(MODEL_CACHE_NAME);

export class DownloadError extends Error {
  constructor(
    public readonly code: 'http' | 'network' | 'integrity' | 'size' | 'aborted' | 'quota',
    message: string,
    public readonly resource?: PinnedResource,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'DownloadError';
  }
}

export type DownloadProgress = {
  loadedBytes: number;
  totalBytes: number;
  /** label of the file in flight */
  file: string;
  fileIndex: number;
  fileCount: number;
};

export type InstalledState = {
  runtime: boolean;
  /** (pack, device) variants whose every file is cached */
  variants: Set<string>;
  /** all cached resource keys → byte size */
  keys: Map<string, number>;
};

/** What `downloadVariants` would fetch right now (missing files only) — shown in the consent dialog. */
export function missingResources(variants: readonly VariantRef[], installed: InstalledState, opts: { runtime: boolean } = { runtime: true }): PinnedResource[] {
  const seen = new Set<string>();
  const out: PinnedResource[] = [];
  const add = (r: PinnedResource) => {
    if (!seen.has(r.key) && !installed.keys.has(r.key)) {
      seen.add(r.key);
      out.push(r);
    }
  };
  if (opts.runtime) runtimeResources().forEach(add);
  for (const v of variants) variantResources(v).forEach(add);
  return out;
}

export async function readInstalled(deps?: StoreDeps): Promise<InstalledState> {
  const cache = await openCache(deps);
  const keys = new Map<string, number>();
  for (const req of await cache.keys()) keys.set(req.url, 0);
  const sizes = await Promise.all(
    [...keys.keys()].map(async (k) => Number((await cache.match(k))?.headers.get('content-length')) || 0),
  );
  [...keys.keys()].forEach((k, i) => keys.set(k, sizes[i]!));
  const has = (r: PinnedResource) => keys.get(r.key) === r.bytes;
  const variants = new Set<string>();
  for (const { id: pack } of PACKS) {
    for (const device of DEVICES) {
      try {
        if (variantResources({ pack, device }).every(has)) variants.add(`${pack}:${device}`);
      } catch {
        // no such variant
      }
    }
  }
  return { runtime: runtimeResources().every(has), variants, keys };
}

async function fetchVerified(
  r: PinnedResource,
  cache: CacheLike,
  deps: StoreDeps | undefined,
  signal: AbortSignal | undefined,
  onChunk: (n: number) => void,
): Promise<void> {
  const doFetch = deps?.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(r.url, { signal, credentials: 'omit' });
  } catch (e) {
    if (signal?.aborted) throw new DownloadError('aborted', 'download cancelled', r, { cause: e });
    throw new DownloadError('network', `network error while fetching ${r.label}`, r, { cause: e });
  }
  if (!res.ok || !res.body) throw new DownloadError('http', `HTTP ${res.status} for ${r.label}`, r);

  const hash = new Sha256();
  let size = 0;
  const verifying = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      hash.update(chunk);
      size += chunk.length;
      onChunk(chunk.length);
      controller.enqueue(chunk);
    },
    flush() {
      const actual = hash.digestHex();
      if (size !== r.bytes) throw new DownloadError('size', `${r.label}: got ${size} bytes, expected ${r.bytes}`, r);
      if (actual !== r.sha256) {
        throw new DownloadError(
          'integrity',
          new ModelIntegrityError({ id: r.label, version: '', url: r.url, sha256: r.sha256 }, actual).message,
          r,
        );
      }
    },
  });
  const body = res.body.pipeThrough(verifying);
  try {
    await cache.put(
      r.key,
      new Response(body, {
        headers: { 'content-length': String(r.bytes), 'content-type': 'application/octet-stream', 'x-dc-sha256': r.sha256, 'x-dc-url': r.url },
      }),
    );
  } catch (e) {
    await cache.delete(r.key).catch(() => false);
    if (e instanceof DownloadError) throw e;
    if (signal?.aborted) throw new DownloadError('aborted', 'download cancelled', r, { cause: e });
    const name = (e as { name?: string } | null)?.name;
    if (name === 'QuotaExceededError') throw new DownloadError('quota', 'not enough storage space', r, { cause: e });
    // the stream error from `flush` surfaces as the put rejection's cause on some engines
    const cause = (e as { cause?: unknown } | null)?.cause;
    if (cause instanceof DownloadError) throw cause;
    throw new DownloadError('network', `connection lost while downloading ${r.label}`, r, { cause: e });
  }
}

/**
 * Downloads (and verifies) the given resources sequentially into the model cache. Requests persistent storage first
 * so the browser doesn't evict the models under pressure. Rejects with `DownloadError`; files that completed stay
 * cached, so a retry continues where it stopped.
 */
export async function downloadResources(
  todo: readonly PinnedResource[],
  o: { deps?: StoreDeps; signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void } = {},
): Promise<void> {
  if (todo.length === 0) return;
  await requestPersistentStorage().catch(() => false);
  const cache = await openCache(o.deps);
  const totalBytes = sumBytes(todo);
  let done = 0;
  for (const [i, r] of todo.entries()) {
    let current = 0;
    const report = (n: number) => {
      current += n;
      o.onProgress?.({ loadedBytes: done + current, totalBytes, file: r.label, fileIndex: i, fileCount: todo.length });
    };
    report(0);
    await fetchVerified(r, cache, o.deps, o.signal, report);
    done += r.bytes;
  }
}

/** Downloads everything `variants` (plus the ONNX Runtime) still lacks. */
export async function downloadVariants(
  variants: readonly VariantRef[],
  o: { deps?: StoreDeps; signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void } = {},
): Promise<void> {
  await downloadResources(missingResources(variants, await readInstalled(o.deps)), o);
}

/** Re-hashes every cached file of the variants; corrupt ones are evicted. Returns the labels of evicted files. */
export async function verifyVariants(
  variants: readonly VariantRef[],
  o: { deps?: StoreDeps; onProgress?: (done: number, total: number) => void } = {},
): Promise<string[]> {
  return verifyResources([...variants.flatMap(variantResources), ...runtimeResources()], o);
}

export async function verifyResources(
  resources: readonly PinnedResource[],
  o: { deps?: StoreDeps; onProgress?: (done: number, total: number) => void } = {},
): Promise<string[]> {
  const cache = await openCache(o.deps);
  const files = [...new Map(resources.map((r) => [r.key, r])).values()];
  const total = sumBytes(files);
  let done = 0;
  const bad: string[] = [];
  for (const r of files) {
    const res = await cache.match(r.key);
    if (!res?.body) continue;
    const hash = new Sha256();
    const reader = res.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      hash.update(value);
      done += value.length;
      o.onProgress?.(done, total);
    }
    if (hash.digestHex() !== r.sha256) {
      await cache.delete(r.key);
      bad.push(r.label);
    }
  }
  return bad;
}

/** Deletes every cached file of `pack` (all device variants). Files shared with other packs don't exist: keys embed the pack id. */
export async function deletePack(pack: PackId, deps?: StoreDeps): Promise<number> {
  const cache = await openCache(deps);
  const keys = new Set<string>();
  for (const device of DEVICES) {
    try {
      variantResources({ pack, device }).forEach((r) => keys.add(r.key));
    } catch {
      // no such variant
    }
  }
  let n = 0;
  for (const k of keys) if (await cache.delete(k)) n++;
  return n;
}

export async function deleteRuntime(deps?: StoreDeps): Promise<void> {
  const cache = await openCache(deps);
  for (const r of runtimeResources()) await cache.delete(r.key);
}

/** Deletes every pack and the runtime. */
export async function deleteAllLocalModels(deps?: StoreDeps): Promise<void> {
  for (const { id } of PACKS) await deletePack(id, deps);
  await deleteRuntime(deps);
}

/** Bytes a pack occupies in the cache (all variants). */
export function packCachedBytes(pack: PackId, installed: InstalledState): number {
  let n = 0;
  const seen = new Set<string>();
  for (const device of DEVICES) {
    try {
      for (const r of variantResources({ pack, device })) {
        if (!seen.has(r.key)) {
          seen.add(r.key);
          n += installed.keys.get(r.key) ?? 0;
        }
      }
    } catch {
      // no such variant
    }
  }
  return n;
}
