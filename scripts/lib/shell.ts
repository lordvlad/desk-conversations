/** Shared by scripts/dev.ts and scripts/build.ts: paths, worker discovery, service-worker/worker bundling, mime types. */
import { cp, mkdir } from 'node:fs/promises';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';

export const ROOT = resolve(import.meta.dir, '..', '..');
export const WEB = join(ROOT, 'apps', 'web');
export const PUBLIC_DIR = join(WEB, 'public');
export const INDEX_HTML = join(WEB, 'index.html');
export const SW_ENTRY = join(WEB, 'src', 'sw.ts');
/** `DIST_DIR` (relative to the repo root) redirects the build output, e.g. `dist-android` for the Capacitor app. */
export const DIST = resolve(ROOT, process.env.DIST_DIR ?? 'dist');

/** Directory (next to index.html) that holds standalone worker / worklet bundles. */
export const WORKERS_DIR = 'workers';

const NODE_ENV = (dev: boolean) => ({ 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') });

/**
 * Worker and AudioWorklet sources. Bun's HTML bundler does not emit `new Worker(new URL(…, import.meta.url))` targets
 * (and `import.meta.url` is a `file://` URL under the dev server), so any file named `*.worker.ts` / `*.worklet.ts`
 * under `apps/web/src` or `packages/<pkg>/src` is bundled standalone to `workers/<name>.js` (dev and prod alike) and
 * loaded at runtime with `new URL('workers/<name>.js', document.baseURI)`.
 */
export async function findWorkerEntries(): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  const found: string[] = [];
  // two scans: Bun.Glob brace alternatives containing `*` segments do not match reliably
  for (const pattern of ['apps/web/src/**/*.{worker,worklet}.ts', 'packages/*/src/**/*.{worker,worklet}.ts']) {
    for await (const rel of new Bun.Glob(pattern).scan({ cwd: ROOT, onlyFiles: true })) found.push(rel);
  }
  for (const rel of found.sort()) {
    if (rel.includes('node_modules')) continue;
    const out = `${basename(rel, '.ts')}.js`;
    const prev = entries.get(out);
    if (prev) throw new Error(`worker name clash: ${out} is built from both ${prev} and ${rel}`);
    entries.set(out, join(ROOT, rel));
  }
  return entries;
}

/**
 * onnxruntime-web runtime files the analysis workers load from `workers/ort/`: the plain WASM build (VAD, CPU
 * embedder) and the JSEP build (WebGPU embedder). Large, so they are not precached by the service worker.
 */
export const ORT_ASSET_FILES = [
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
] as const;
export const ORT_DIST = join(ROOT, 'node_modules', 'onnxruntime-web', 'dist');
export const ORT_WORKERS_SUBDIR = `${WORKERS_DIR}/ort`;
export const ortAssetPath = (file: string): string | undefined =>
  (ORT_ASSET_FILES as readonly string[]).includes(file) ? join(ORT_DIST, file) : undefined;

/** Copies the ORT runtime files to `<outDir>/workers/ort/` (production build). */
export async function copyOrtAssets(outDir: string): Promise<void> {
  const dest = join(outDir, ORT_WORKERS_SUBDIR);
  await mkdir(dest, { recursive: true });
  for (const file of ORT_ASSET_FILES) await cp(join(ORT_DIST, file), join(dest, file));
}

async function bundleToText(entry: string, opts: { dev: boolean; define?: Record<string, string> }): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'esm',
    minify: !opts.dev,
    sourcemap: opts.dev ? 'inline' : 'none',
    define: { ...NODE_ENV(opts.dev), ...opts.define },
  });
  if (!result.success) throw new Error(`build of ${entry} failed:\n${result.logs.map(String).join('\n')}`);
  const [out] = result.outputs;
  if (!out || result.outputs.length !== 1) throw new Error(`expected exactly one output for ${entry}`);
  return out.text();
}

export type SwBuild = { version: string; precache: readonly string[]; dev: boolean };

export function buildServiceWorker(sw: SwBuild): Promise<string> {
  return bundleToText(SW_ENTRY, {
    dev: sw.dev,
    define: {
      __DC_SW_VERSION__: JSON.stringify(sw.version),
      __DC_PRECACHE__: JSON.stringify(sw.precache),
      __DC_SW_DEV__: JSON.stringify(sw.dev),
    },
  });
}

export const buildWorkerBundle = (entry: string, dev: boolean): Promise<string> => bundleToText(entry, { dev });

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

export const mimeFor = (path: string): string => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

/** Maps a URL pathname (already base-stripped, starting with `/`) to a file under `root`; `null` on traversal. */
export function resolveUnder(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const full = normalize(join(root, decoded));
  return full === root || full.startsWith(root + sep) ? full : null;
}

export const isFile = async (path: string): Promise<boolean> => {
  const stat = await Bun.file(path)
    .stat()
    .catch(() => null);
  return stat?.isFile() ?? false;
};

export const kb = (n: number): string => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} kB`);

export const productionDefine = NODE_ENV(false);
