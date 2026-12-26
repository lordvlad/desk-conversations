/** Validation + naming helpers for user-supplied files (custom font, background image, preset JSON). Pure. */

export const MAX_FONT_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PRESET_FILE_BYTES = 1024 * 1024;

const FONT_MIME: Record<string, string> = {
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
};
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export const FONT_ACCEPT = Object.keys(FONT_MIME)
  .map((e) => `.${e}`)
  .join(',');
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif';

export type FileLike = { name: string; size: number; type: string };
export type FileCheck = { ok: true; mime: string } | { ok: false; code: 'empty' | 'too-large' | 'wrong-type' };

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};

function check(file: FileLike, byExt: Record<string, string>, mimeOk: (m: string) => boolean, maxBytes: number): FileCheck {
  if (file.size === 0) return { ok: false, code: 'empty' };
  if (file.size > maxBytes) return { ok: false, code: 'too-large' };
  const fromExt = byExt[extensionOf(file.name)];
  const declared = file.type.toLowerCase();
  // Browsers often report no MIME type for fonts, so the extension is the fallback; a declared type must still agree.
  if (declared !== '' && !mimeOk(declared)) return { ok: false, code: 'wrong-type' };
  if (!fromExt && declared === '') return { ok: false, code: 'wrong-type' };
  return { ok: true, mime: fromExt ?? declared };
}

const isFontMime = (m: string) =>
  m.startsWith('font/') || m.startsWith('application/font') || m.startsWith('application/x-font') || m === 'application/octet-stream';

export function checkFontFile(file: FileLike): FileCheck {
  return check(file, FONT_MIME, isFontMime, MAX_FONT_BYTES);
}

/** Raster images only; SVG is rejected on purpose (scriptable, and not needed for a backdrop). */
export function checkImageFile(file: FileLike): FileCheck {
  return check(file, IMAGE_MIME, (m) => Object.values(IMAGE_MIME).includes(m), MAX_IMAGE_BYTES);
}

export function checkPresetFile(file: FileLike): FileCheck {
  if (file.size === 0) return { ok: false, code: 'empty' };
  if (file.size > MAX_PRESET_FILE_BYTES) return { ok: false, code: 'too-large' };
  return { ok: true, mime: 'application/json' };
}

/** `1.5 KB`-style size (binary units, one decimal below 10). */
export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const digits = u === 0 || v >= 10 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(v)} ${units[u]}`;
}

/** `desk-conversations-presets-2026-12-26.json`, from the local date parts. */
export function presetFileName(date: Date, kind: 'all' | 'single' = 'all'): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return `desk-conversations-${kind === 'all' ? 'presets' : 'preset'}-${day}.json`;
}
