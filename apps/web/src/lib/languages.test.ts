import { describe, expect, test } from 'bun:test';
import {
  SPEECH_LANGUAGES,
  canonicalSpeechLanguage,
  findSpeechLanguage,
  speechLanguageLabel,
  speechLanguageOptions,
} from './languages';

describe('SPEECH_LANGUAGES', () => {
  test('tags are unique (case-insensitively) and well-formed', () => {
    const lower = SPEECH_LANGUAGES.map((l) => l.tag.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
    for (const l of SPEECH_LANGUAGES) {
      expect(l.tag).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/);
      expect(l.nativeName.length).toBeGreaterThan(1);
    }
  });

  test('contains the required tags', () => {
    for (const tag of ['de-DE', 'de-AT', 'de-CH', 'en-US', 'en-GB', 'zh-CN', 'nb-NO', 'ar-SA']) {
      expect(findSpeechLanguage(tag)?.tag).toBe(tag);
    }
  });
});

describe('lookup', () => {
  test('is case- and separator-insensitive', () => {
    expect(findSpeechLanguage('EN-us')?.tag).toBe('en-US');
    expect(findSpeechLanguage('pt_br')?.tag).toBe('pt-BR');
    expect(canonicalSpeechLanguage('de-at')).toBe('de-AT');
  });

  test('unknown or empty tags', () => {
    expect(findSpeechLanguage('xx-YY')).toBeUndefined();
    expect(findSpeechLanguage(null)).toBeUndefined();
    expect(findSpeechLanguage('')).toBeUndefined();
    expect(canonicalSpeechLanguage('sv-FI')).toBe('sv-FI');
    expect(speechLanguageLabel('sv-FI')).toBe('sv-FI');
    expect(speechLanguageLabel('de-CH')).toBe('Deutsch (Schweiz)');
  });
});

describe('speechLanguageOptions', () => {
  test('lists the curated languages', () => {
    const options = speechLanguageOptions('de-DE');
    expect(options).toHaveLength(SPEECH_LANGUAGES.length);
    expect(options[0]).toEqual({ value: 'de-DE', label: 'Deutsch (Deutschland)' });
  });

  test('keeps a current tag that is not in the list', () => {
    const options = speechLanguageOptions('sv-FI');
    expect(options).toHaveLength(SPEECH_LANGUAGES.length + 1);
    expect(options[0]).toEqual({ value: 'sv-FI', label: 'sv-FI' });
  });
});
