import { describe, expect, test } from 'bun:test';
import { normalizeBasePath, readBasePath } from './basePath';

describe('normalizeBasePath', () => {
  test.each([
    [undefined, '/'],
    ['', '/'],
    ['/', '/'],
    ['app', '/app/'],
    ['/app', '/app/'],
    ['/app/', '/app/'],
    ['/a///b//', '/a/b/'],
    ['  /desk-conversations/ ', '/desk-conversations/'],
  ])('%p → %p', (input, expected) => {
    expect(normalizeBasePath(input)).toBe(expected);
  });
  test('rejects urls, traversal and query/hash', () => {
    expect(() => normalizeBasePath('https://x.test/a/')).toThrow();
    expect(() => normalizeBasePath('//x.test/a/')).toThrow();
    expect(() => normalizeBasePath('/a/../b/')).toThrow();
    expect(() => normalizeBasePath('/a?x=1')).toThrow();
  });
});

describe('readBasePath', () => {
  const doc = (content: string | null) => ({
    querySelector: (sel: string) => (sel === 'meta[name="dc-base"]' && content !== null ? { getAttribute: () => content } : null),
  });
  test('reads and normalises the meta, falls back to /', () => {
    expect(readBasePath(doc('/desk-conversations'))).toBe('/desk-conversations/');
    expect(readBasePath(doc(null))).toBe('/');
    expect(readBasePath(doc('https://bad.test/'))).toBe('/');
    expect(readBasePath(undefined)).toBe('/');
  });
});
