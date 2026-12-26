import { describe, expect, test } from 'bun:test';
import {
  buildPrecacheManifest,
  computeVersion,
  findAbsoluteUrls,
  patchManifest,
  setBaseMeta,
  sha256Hex,
} from './swVersion';

describe('buildPrecacheManifest', () => {
  test('lists every dist file except sw.js and source maps; index.html first; sorted', () => {
    const dist = [
      'chunk-b.js',
      'sw.js',
      'chunk-b.js.map',
      'index.html',
      'icons/icon-512.png',
      'workers/pcm.worklet.js',
      'workers/pcm.worklet.js.map',
      'manifest.webmanifest',
      'chunk-a.css',
    ];
    expect(buildPrecacheManifest(dist)).toEqual([
      'index.html',
      'chunk-a.css',
      'chunk-b.js',
      'icons/icon-512.png',
      'manifest.webmanifest',
      'workers/pcm.worklet.js',
    ]);
  });

  test('the onnxruntime-web runtime under workers/ort/ is not precached (it is fetched on demand)', () => {
    expect(
      buildPrecacheManifest(['index.html', 'workers/yamnet.worker.js', 'workers/ort/ort-wasm-simd-threaded.wasm', 'workers/ort/x.mjs']),
    ).toEqual(['index.html', 'workers/yamnet.worker.js']);
  });

  test('only the root sw.js is excluded, separators are normalised, duplicates collapse', () => {
    expect(buildPrecacheManifest(['./index.html', 'icons\\a.png', 'icons/a.png', 'vendor/sw.js'])).toEqual([
      'index.html',
      'icons/a.png',
      'vendor/sw.js',
    ]);
  });
});

describe('computeVersion', () => {
  const files = [
    { path: 'index.html', sha256: sha256Hex('<html>') },
    { path: 'chunk-a.js', sha256: sha256Hex('a') },
  ];
  test('stable and independent of listing order', () => {
    expect(computeVersion(files)).toBe(computeVersion([...files].reverse()));
    expect(computeVersion(files)).toMatch(/^[0-9a-f]{10}$/);
  });
  test('changes when content, a path, or the file set changes', () => {
    const base = computeVersion(files);
    expect(computeVersion([{ ...files[0]!, sha256: sha256Hex('<html>!') }, files[1]!])).not.toBe(base);
    expect(computeVersion([files[0]!, { ...files[1]!, path: 'chunk-b.js' }])).not.toBe(base);
    expect(computeVersion([files[0]!])).not.toBe(base);
  });
  test('path/hash boundaries cannot be confused', () => {
    expect(computeVersion([{ path: 'a', sha256: 'bc' }])).not.toBe(computeVersion([{ path: 'ab', sha256: 'c' }]));
  });
});

describe('patchManifest', () => {
  const src = {
    name: 'Desk Conversations',
    id: '/',
    scope: '/',
    start_url: '/',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'https://cdn.test/x.png', sizes: '48x48' },
    ],
  };
  test('sets id/scope/start_url to the base and prefixes root-absolute icons', () => {
    const out = patchManifest(src, 'desk-conversations');
    expect(out.id).toBe('/desk-conversations/');
    expect(out.scope).toBe('/desk-conversations/');
    expect(out.start_url).toBe('/desk-conversations/');
    expect(out.icons?.[0]?.src).toBe('/desk-conversations/icons/icon-192.png');
    expect(out.icons?.[1]?.src).toBe('https://cdn.test/x.png');
    expect(out.name).toBe('Desk Conversations');
  });
  test('base "/" is the identity for the absolute fields', () => {
    expect(patchManifest(src, '/').icons?.[0]?.src).toBe('/icons/icon-192.png');
  });
});

describe('setBaseMeta / findAbsoluteUrls', () => {
  test('patches the dc-base meta and refuses templates without it', () => {
    const html = '<head><meta name="dc-base" content="/"></head>';
    expect(setBaseMeta(html, '/desk-conversations')).toBe('<head><meta name="dc-base" content="/desk-conversations/"></head>');
    expect(() => setBaseMeta('<head></head>', '/')).toThrow();
  });
  test('flags root-absolute urls in html and css but not relative, protocol-relative or external ones', () => {
    const html = '<script src="/x.js"></script><link href="./ok.css"><a href="https://a.test/b"><img src="//cdn/x.png">';
    const css = '@font-face{src:url(/f.woff2)} a{background:url("./ok.png")} b{background:url(data:image/png;base64,AA)}';
    expect(findAbsoluteUrls(html + css)).toEqual(['/x.js', '/f.woff2']);
  });
});
