import { describe, expect, test } from 'bun:test';
import { languageMatches, languageSummary, supportsLanguage } from './engineInfo';

describe('languageMatches', () => {
  test('exact, case and separator insensitive', () => {
    expect(languageMatches('de-DE', 'de-de')).toBe(true);
    expect(languageMatches('de_DE', 'de-DE')).toBe(true);
  });
  test('bare language matches any region and vice versa', () => {
    expect(languageMatches('de', 'de-AT')).toBe(true);
    expect(languageMatches('en-US', 'en')).toBe(true);
  });
  test('different regions of the same language do not match each other', () => {
    expect(languageMatches('en-US', 'en-GB')).toBe(false);
    expect(languageMatches('de', 'en')).toBe(false);
  });
});

describe('supportsLanguage', () => {
  test('dynamic lists cover everything', () => {
    expect(supportsLanguage('dynamic', 'xx-YY')).toBe(true);
  });
  test('static lists', () => {
    expect(supportsLanguage(['en-US', 'de'], 'de-CH')).toBe(true);
    expect(supportsLanguage(['en-US'], 'de-DE')).toBe(false);
    expect(supportsLanguage([], 'de-DE')).toBe(false);
  });
});

describe('languageSummary', () => {
  test('dynamic', () => expect(languageSummary('dynamic')).toEqual({ kind: 'dynamic' }));
  test('truncates and counts the rest', () => {
    expect(languageSummary(['a', 'b', 'c', 'd'], 2)).toEqual({ kind: 'list', total: 4, sample: ['a', 'b'], more: 2 });
    expect(languageSummary(['a'], 2)).toEqual({ kind: 'list', total: 1, sample: ['a'], more: 0 });
  });
});
