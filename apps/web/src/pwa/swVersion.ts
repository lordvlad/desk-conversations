/**
 * Build-time helpers (Bun/Node only — never imported by browser code): precache manifest, cache version stamp,
 * and base-path patching of the web manifest. Used by `scripts/build.ts`.
 */
import { createHash } from 'node:crypto';
import { normalizeBasePath } from './basePath';

export const SW_FILE = 'sw.js';

export type FileEntry = { path: string; sha256: string };

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** Normalises OS separators to `/` and drops a leading `./`. */
const toPosix = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * Everything in dist is precached except the worker itself, source maps and `workers/ort/*` (the ~15 MB
 * onnxruntime-web WASM runtime, fetched on first use and kept in the model cache instead).
 */
export const isPrecachable = (path: string): boolean => {
  const p = toPosix(path);
  return p !== SW_FILE && !p.endsWith('.map') && !p.startsWith('workers/ort/');
};

/** Relative (to the SW scope) precache list: sorted, de-duplicated, `index.html` first. */
export function buildPrecacheManifest(paths: readonly string[]): string[] {
  const list = [...new Set(paths.map(toPosix).filter(isPrecachable))].sort();
  const i = list.indexOf('index.html');
  if (i > 0) list.unshift(...list.splice(i, 1));
  return list;
}

/**
 * Short cache-version stamp over (path + content hash) of every entry. Order-independent; changes if and only if
 * a file is added/removed/renamed or its content changes — so an unchanged deploy keeps its cache name.
 */
export function computeVersion(entries: readonly FileEntry[]): string {
  const h = createHash('sha256');
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    h.update(`${toPosix(e.path)}\0${e.sha256}\n`);
  }
  return h.digest('hex').slice(0, 10);
}

type ManifestIcon = { src?: string; [k: string]: unknown };
export type WebManifest = {
  id?: string;
  scope?: string;
  start_url?: string;
  icons?: ManifestIcon[];
  [k: string]: unknown;
};

/**
 * The source manifest is written for the dev server (base `/`, root-absolute icon paths). For a build under another
 * base, `id`/`scope`/`start_url` become the base itself and root-absolute icon URLs are prefixed with it.
 */
export function patchManifest(manifest: WebManifest, rawBase: string): WebManifest {
  const base = normalizeBasePath(rawBase);
  const prefix = (src: string): string => (src.startsWith('/') && !src.startsWith('//') ? base + src.slice(1) : src);
  return {
    ...manifest,
    id: base,
    scope: base,
    start_url: base,
    ...(manifest.icons ? { icons: manifest.icons.map((icon) => (icon.src ? { ...icon, src: prefix(icon.src) } : icon)) } : {}),
  };
}

const escapeAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Writes the base path into `<meta name="dc-base">`; throws if the meta tag is missing from the template. */
export function setBaseMeta(html: string, rawBase: string): string {
  const base = normalizeBasePath(rawBase);
  const re = /(<meta\s+name=["']dc-base["']\s+content=["'])[^"']*(["'])/i;
  if (!re.test(html)) throw new Error('index.html has no <meta name="dc-base" content="…"> to patch');
  return html.replace(re, (_m, a: string, b: string) => `${a}${escapeAttr(base)}${b}`);
}

/**
 * Finds root-absolute URLs (`src="/x"`, `href="/x"`, `url(/x)`) in built HTML/CSS; these would break under a sub-path.
 * `//host/…` and the base meta are not URLs of this kind.
 */
export function findAbsoluteUrls(source: string): string[] {
  const found: string[] = [];
  const attr = /\b(?:src|href|poster|action|data-src)=["'](\/(?!\/)[^"']*)["']/gi;
  const css = /url\(\s*["']?(\/(?!\/)[^"')]*)["']?\s*\)/gi;
  for (const re of [attr, css]) for (const m of source.matchAll(re)) found.push(m[1] ?? '');
  return found;
}
