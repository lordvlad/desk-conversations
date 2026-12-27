import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ORT_ASSET_SHA256, ORT_VERSION, ortAssetSpec } from './ortRuntime';

const dist = resolve(import.meta.dir, '../../../../node_modules/onnxruntime-web/dist');

describe('onnxruntime-web asset pins', () => {
  test('installed package version matches the pin', () => {
    const pkg = JSON.parse(readFileSync(resolve(dist, '../package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toBe(ORT_VERSION);
  });

  test('SHA-256 of the runtime files copied to workers/ort/ matches the pins', () => {
    for (const [file, sha] of Object.entries(ORT_ASSET_SHA256)) {
      expect(createHash('sha256').update(readFileSync(resolve(dist, file))).digest('hex')).toBe(sha);
    }
  });

  test('specs resolve relative to the page base URI', () => {
    const spec = ortAssetSpec('ort-wasm-simd-threaded.wasm', 'https://x.test/app/');
    expect(spec.url).toBe('https://x.test/app/workers/ort/ort-wasm-simd-threaded.wasm');
  });
});
