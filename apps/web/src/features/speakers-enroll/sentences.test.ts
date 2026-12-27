import { describe, expect, test } from 'bun:test';
import { pickSentence, SENTENCES, sentenceLanguage } from './sentences';

describe('sentenceLanguage', () => {
  test('German variants map to de, everything else to en', () => {
    for (const tag of ['de', 'de-DE', 'de-AT', 'DE-ch', 'de_DE']) expect(sentenceLanguage(tag)).toBe('de');
    for (const tag of ['en-US', 'fr-FR', 'dev', 'deu', 'nl-NL', '']) expect(sentenceLanguage(tag)).toBe('en');
  });
});

describe('sentence catalogue', () => {
  test('at least four distinct sentences per language of a speakable length', () => {
    for (const lang of ['de', 'en'] as const) {
      const list = SENTENCES[lang];
      expect(list.length).toBeGreaterThanOrEqual(4);
      expect(new Set(list).size).toBe(list.length);
      for (const s of list) {
        const words = s.split(/\s+/).length;
        expect(words).toBeGreaterThanOrEqual(22);
        expect(words).toBeLessThanOrEqual(34);
        expect(/\d/.test(s)).toBe(false);
      }
    }
  });

  test('German sentences exercise umlauts and ß', () => {
    const all = SENTENCES.de.join(' ');
    for (const ch of ['ä', 'ö', 'ü', 'ß']) expect(all.includes(ch)).toBe(true);
  });
});

describe('pickSentence', () => {
  test('neighbouring people and retakes get different sentences', () => {
    for (const lang of ['de', 'en'] as const) {
      const n = SENTENCES[lang].length;
      const seen = new Set(Array.from({ length: n }, (_, i) => pickSentence(lang, i, 0).index));
      expect(seen.size).toBe(n);
      expect(pickSentence(lang, 0, 1).text).not.toBe(pickSentence(lang, 0, 0).text);
      expect(pickSentence(lang, 1, 0).text).not.toBe(pickSentence(lang, 0, 0).text);
    }
  });

  test('wraps around and is deterministic', () => {
    const n = SENTENCES.en.length;
    expect(pickSentence('en', n, 0)).toEqual(pickSentence('en', 0, 0));
    expect(pickSentence('en', 2, 7)).toEqual(pickSentence('en', 2, 7));
    expect(pickSentence('en', -1, 0).index).toBe(n - 1);
  });
});
