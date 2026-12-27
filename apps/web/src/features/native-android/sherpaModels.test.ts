import { describe, expect, test } from 'bun:test';
import { SHERPA_ASR_MODELS, SHERPA_SPEAKER_MODELS } from './sherpaModels';

const all = [...SHERPA_ASR_MODELS, ...SHERPA_SPEAKER_MODELS];

describe('sherpa model catalog', () => {
  test('ids are unique and accepted by the native id check', () => {
    const ids = all.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)).toBe(true);
  });

  test('every file is an https download pinned by sha256 and size, with a plain file name', () => {
    for (const m of all) {
      expect(m.files.length).toBeGreaterThan(0);
      expect(m.bytes).toBe(m.files.reduce((n, f) => n + f.bytes, 0));
      const names = new Set<string>();
      for (const f of m.files) {
        expect(f.url.startsWith('https://')).toBe(true);
        expect(f.url.endsWith(f.name)).toBe(true);
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(f.bytes).toBeGreaterThan(0);
        expect(f.name).not.toMatch(/[\\/]/);
        expect(names.has(f.name)).toBe(false);
        names.add(f.name);
      }
    }
  });

  test('Hugging Face files are pinned to a commit, never to a branch', () => {
    for (const m of all) for (const f of m.files) if (f.url.includes('huggingface.co')) expect(f.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
  });

  test('each ASR model carries what the native transducer loader looks for', () => {
    for (const m of SHERPA_ASR_MODELS) {
      const names = m.files.map((f) => f.name);
      for (const part of ['encoder', 'decoder', 'joiner']) expect(names.filter((n) => n.startsWith(part) && n.endsWith('.onnx')).length).toBe(1);
      expect(names).toContain('tokens.txt');
    }
  });

  test('speaker models hold exactly one .onnx (the native side requires a single one)', () => {
    for (const m of SHERPA_SPEAKER_MODELS) expect(m.files.filter((f) => f.name.endsWith('.onnx')).length).toBe(1);
  });

  test('English and German streaming models exist', () => {
    const langs = new Set(SHERPA_ASR_MODELS.flatMap((m) => m.languages));
    expect(langs.has('en')).toBe(true);
    expect(langs.has('de')).toBe(true);
  });
});
