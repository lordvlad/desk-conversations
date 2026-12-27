import { describe, expect, test } from 'bun:test';
import { ANALYSIS_MODELS, chooseEmbedderVariant } from './models';

describe('chooseEmbedderVariant', () => {
  test('explicit choices win', () => {
    expect(chooseEmbedderVariant('fp32', { deviceMemory: 1, hardwareConcurrency: 2 })).toBe('fp32');
    expect(chooseEmbedderVariant('int8', { deviceMemory: 16, hardwareConcurrency: 16 })).toBe('int8');
  });

  test.each([
    [{ deviceMemory: 4, hardwareConcurrency: 8 }, 'int8'],
    [{ deviceMemory: 8, hardwareConcurrency: 4 }, 'int8'],
    [{ deviceMemory: 2 }, 'int8'],
    [{ hardwareConcurrency: 2 }, 'int8'],
    [{ deviceMemory: 8, hardwareConcurrency: 8 }, 'fp32'],
    [{ deviceMemory: 8 }, 'fp32'],
    [{ hardwareConcurrency: 12 }, 'fp32'],
    [{}, 'fp32'],
  ] as const)('auto %j → %s', (hints, expected) => {
    expect(chooseEmbedderVariant('auto', hints)).toBe(expected);
  });
});

describe('pinned model specs', () => {
  const specs = [ANALYSIS_MODELS.vad, ANALYSIS_MODELS.embedder.fp32, ANALYSIS_MODELS.embedder.int8];

  test('ids are unique, urls are pinned to a commit hash, digests are sha-256 hex, sizes known', () => {
    expect(new Set(specs.map((s) => s.id)).size).toBe(3);
    for (const s of specs) {
      expect(s.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\/.+\.onnx$/);
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(s.bytes).toBeGreaterThan(1_000_000);
    }
  });
});
