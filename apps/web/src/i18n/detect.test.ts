import { describe, expect, test } from 'bun:test';
import { resolveLocale, speechLanguageForLocale } from './detect';

describe('resolveLocale (§7.5)', () => {
  test('explicit choice wins over the browser language', () => {
    expect(resolveLocale('en', 'de-DE')).toBe('en');
    expect(resolveLocale('de', 'fr-FR')).toBe('de');
  });
  test('auto: primary language with a de prefix → German', () => {
    for (const l of ['de', 'de-DE', 'de-AT', 'de-CH', 'DE-de', 'de_DE']) expect(resolveLocale('auto', l)).toBe('de');
  });
  test('auto: everything else → English (incl. look-alikes such as "dev" / "deu")', () => {
    for (const l of ['en-US', 'fr', 'nl-NL', 'dev', 'deu', '', undefined]) expect(resolveLocale('auto', l)).toBe('en');
  });
  test('junk stored preference falls back to auto detection', () => {
    expect(resolveLocale('klingon', 'de-AT')).toBe('de');
    expect(resolveLocale(null, 'es')).toBe('en');
  });
  test('speech language default is the UI locale region variant', () => {
    expect(speechLanguageForLocale('de')).toBe('de-DE');
    expect(speechLanguageForLocale('en')).toBe('en-US');
  });
});
