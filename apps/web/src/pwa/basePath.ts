/**
 * Base-path handling shared by the build scripts and the browser runtime (no Node/DOM imports).
 * The app is served from `/` or from a sub-path (GitHub Pages: `/desk-conversations/`).
 */

/** Normalises to a path with exactly one leading and one trailing slash; `''`/undefined → `/`. */
export function normalizeBasePath(input: string | null | undefined): string {
  const raw = (input ?? '').trim();
  if (raw === '') return '/';
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) {
    throw new Error(`BASE_PATH must be a path like "/app/", not a URL: ${raw}`);
  }
  if (/[?#\\]/.test(raw)) throw new Error(`BASE_PATH must not contain ?, # or backslashes: ${raw}`);
  const segments = raw.split('/').filter((s) => s !== '');
  if (segments.some((s) => s === '.' || s === '..')) throw new Error(`BASE_PATH must not contain . or .. segments: ${raw}`);
  return segments.length === 0 ? '/' : `/${segments.join('/')}/`;
}

export const BASE_META_NAME = 'dc-base';

export type MetaReader = { querySelector(selector: string): { getAttribute(name: string): string | null } | null };

/** Reads `<meta name="dc-base" content="…">` (written by `scripts/build.ts`); falls back to `/`. */
export function readBasePath(doc: MetaReader | undefined | null): string {
  const content = doc?.querySelector(`meta[name="${BASE_META_NAME}"]`)?.getAttribute('content');
  try {
    return normalizeBasePath(content);
  } catch {
    return '/';
  }
}
