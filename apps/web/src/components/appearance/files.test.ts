import { describe, expect, test } from 'bun:test';
import { checkFontFile, checkImageFile, checkPresetFile, formatBytes, MAX_FONT_BYTES, MAX_IMAGE_BYTES, presetFileName } from './files';

const f = (name: string, size: number, type = '') => ({ name, size, type });

describe('checkFontFile', () => {
  test('accepts known extensions even without a MIME type', () => {
    expect(checkFontFile(f('My Font.WOFF2', 1000))).toEqual({ ok: true, mime: 'font/woff2' });
    expect(checkFontFile(f('a.ttf', 1000, 'font/ttf'))).toEqual({ ok: true, mime: 'font/ttf' });
    expect(checkFontFile(f('a.otf', 1000, 'application/octet-stream'))).toEqual({ ok: true, mime: 'font/otf' });
  });
  test('rejects wrong types, empty and oversize files', () => {
    expect(checkFontFile(f('a.exe', 10))).toEqual({ ok: false, code: 'wrong-type' });
    expect(checkFontFile(f('noext', 10))).toEqual({ ok: false, code: 'wrong-type' });
    expect(checkFontFile(f('a.ttf', 10, 'image/png'))).toEqual({ ok: false, code: 'wrong-type' });
    expect(checkFontFile(f('a.ttf', 0))).toEqual({ ok: false, code: 'empty' });
    expect(checkFontFile(f('a.ttf', MAX_FONT_BYTES + 1))).toEqual({ ok: false, code: 'too-large' });
    expect(checkFontFile(f('a.ttf', MAX_FONT_BYTES))).toEqual({ ok: true, mime: 'font/ttf' });
  });
});

describe('checkImageFile', () => {
  test('accepts raster images, normalising jpg', () => {
    expect(checkImageFile(f('bg.jpg', 5, 'image/jpeg'))).toEqual({ ok: true, mime: 'image/jpeg' });
    expect(checkImageFile(f('bg.webp', 5))).toEqual({ ok: true, mime: 'image/webp' });
  });
  test('rejects svg (scriptable), text and oversize', () => {
    expect(checkImageFile(f('bg.svg', 5, 'image/svg+xml'))).toEqual({ ok: false, code: 'wrong-type' });
    expect(checkImageFile(f('bg.txt', 5, 'text/plain'))).toEqual({ ok: false, code: 'wrong-type' });
    expect(checkImageFile(f('bg.png', MAX_IMAGE_BYTES + 1, 'image/png'))).toEqual({ ok: false, code: 'too-large' });
  });
  test('an image type without a known extension is accepted by its declared MIME type', () => {
    expect(checkImageFile(f('photo', 5, 'image/png'))).toEqual({ ok: true, mime: 'image/png' });
  });
});

describe('checkPresetFile', () => {
  test('size bounds only', () => {
    expect(checkPresetFile(f('p.json', 100)).ok).toBe(true);
    expect(checkPresetFile(f('p.json', 0))).toEqual({ ok: false, code: 'empty' });
    expect(checkPresetFile(f('p.json', 2 * 1024 * 1024))).toEqual({ ok: false, code: 'too-large' });
  });
});

describe('formatBytes', () => {
  test('units and rounding', () => {
    expect(formatBytes(0, 'en')).toBe('0 B');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024, 'en')).toBe('25 MB');
    expect(formatBytes(3.2 * 1024 ** 3, 'en')).toBe('3.2 GB');
  });
  test('invalid input', () => {
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });
});

describe('presetFileName', () => {
  test('uses local date parts', () => {
    expect(presetFileName(new Date(2026, 11, 6, 12))).toBe('desk-conversations-presets-2026-12-06.json');
    expect(presetFileName(new Date(2026, 0, 31), 'single')).toBe('desk-conversations-preset-2026-01-31.json');
  });
});
