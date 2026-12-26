/**
 * Model download cache (§10.1): versioned keys in the Cache API, SHA-256 verified.
 * Models are NOT hosted on Pages; specs point at pinned CDN URLs (e.g. Hugging Face).
 */

export type ModelSpec = {
  /** stable id, e.g. `silero-vad` */
  id: string;
  /** bump to invalidate older cached copies */
  version: string;
  url: string;
  /** lowercase hex SHA-256 of the file */
  sha256: string;
  /** expected size, used for progress when the server sends no content-length */
  bytes?: number;
};

export type CacheLike = Pick<Cache, 'match' | 'put' | 'delete' | 'keys'>;
export type CacheStorageLike = { open(name: string): Promise<CacheLike>; delete(name: string): Promise<boolean> };

export type ModelCacheOptions = {
  caches?: CacheStorageLike;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
  /** re-hash cached bytes on read (default true) */
  verifyCached?: boolean;
};

export const MODEL_CACHE_NAME = 'dc-models-v1';
const KEY_ORIGIN = 'https://models.desk-conversations.invalid/';

export class ModelIntegrityError extends Error {
  constructor(public spec: ModelSpec, public actual: string) {
    super(`SHA-256 mismatch for ${spec.id}@${spec.version}: expected ${spec.sha256}, got ${actual}`);
    this.name = 'ModelIntegrityError';
  }
}

export const modelKey = (id: string, version: string) =>
  `${KEY_ORIGIN}${encodeURIComponent(id)}/${encodeURIComponent(version)}`;

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const storage = (o?: ModelCacheOptions): CacheStorageLike => o?.caches ?? (globalThis.caches as CacheStorageLike);

async function readStreaming(res: Response, spec: ModelSpec, o?: ModelCacheOptions): Promise<Uint8Array> {
  const total = Number(res.headers.get('content-length')) || spec.bytes || 0;
  if (!res.body) {
    const b = new Uint8Array(await res.arrayBuffer());
    o?.onProgress?.(b.length, b.length);
    return b;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    o?.onProgress?.(loaded, Math.max(total, loaded));
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) (out.set(c, off), (off += c.length));
  return out;
}

/** Returns the cached, verified bytes or `undefined`. A corrupt cached copy is evicted. */
export async function getCachedModel(spec: ModelSpec, o?: ModelCacheOptions): Promise<Uint8Array | undefined> {
  const cache = await storage(o).open(MODEL_CACHE_NAME);
  const key = modelKey(spec.id, spec.version);
  const hit = await cache.match(key);
  if (!hit) return undefined;
  const bytes = new Uint8Array(await hit.arrayBuffer());
  if (o?.verifyCached !== false && (await sha256Hex(bytes)) !== spec.sha256.toLowerCase()) {
    await cache.delete(key);
    return undefined;
  }
  return bytes;
}

/** Cache hit, or download → verify → store. Throws `ModelIntegrityError` (nothing is cached) on mismatch. */
export async function fetchModel(spec: ModelSpec, o?: ModelCacheOptions): Promise<Uint8Array> {
  const cached = await getCachedModel(spec, o);
  if (cached) {
    o?.onProgress?.(cached.length, cached.length);
    return cached;
  }
  const res = await (o?.fetchImpl ?? fetch)(spec.url, { signal: o?.signal, credentials: 'omit' });
  if (!res.ok) throw new Error(`Model download failed (${res.status}) for ${spec.id}`);
  const bytes = await readStreaming(res, spec, o);
  const actual = await sha256Hex(bytes);
  if (actual !== spec.sha256.toLowerCase()) throw new ModelIntegrityError(spec, actual);
  const cache = await storage(o).open(MODEL_CACHE_NAME);
  await cache.put(
    modelKey(spec.id, spec.version),
    new Response(bytes as BufferSource, {
      headers: { 'content-length': String(bytes.length), 'x-dc-sha256': actual, 'x-dc-url': spec.url },
    }),
  );
  return bytes;
}

export async function deleteModel(id: string, version?: string, o?: ModelCacheOptions): Promise<number> {
  const cache = await storage(o).open(MODEL_CACHE_NAME);
  let n = 0;
  for (const req of await cache.keys()) {
    const m = parseKey(req.url);
    if (m && m.id === id && (version === undefined || m.version === version) && (await cache.delete(req))) n++;
  }
  return n;
}

export async function listCachedModels(o?: ModelCacheOptions): Promise<{ id: string; version: string; bytes: number }[]> {
  const cache = await storage(o).open(MODEL_CACHE_NAME);
  const out: { id: string; version: string; bytes: number }[] = [];
  for (const req of await cache.keys()) {
    const m = parseKey(req.url);
    if (!m) continue;
    const res = await cache.match(req);
    out.push({ ...m, bytes: Number(res?.headers.get('content-length')) || 0 });
  }
  return out;
}

/** Drop every cached version of `id` except `keepVersion`. */
export async function pruneOldVersions(id: string, keepVersion: string, o?: ModelCacheOptions): Promise<void> {
  const cache = await storage(o).open(MODEL_CACHE_NAME);
  for (const req of await cache.keys()) {
    const m = parseKey(req.url);
    if (m && m.id === id && m.version !== keepVersion) await cache.delete(req);
  }
}

function parseKey(url: string): { id: string; version: string } | undefined {
  if (!url.startsWith(KEY_ORIGIN)) return undefined;
  const [id, version] = url.slice(KEY_ORIGIN.length).split('/');
  return id && version ? { id: decodeURIComponent(id), version: decodeURIComponent(version) } : undefined;
}

/** Ask the browser not to evict models under storage pressure. */
export async function requestPersistentStorage(): Promise<boolean> {
  return (await navigator.storage?.persist?.()) ?? false;
}
