import { describe, expect, test } from 'bun:test';
import type { Participant } from '@dc/core';
import {
  buildVocabulary,
  toAssemblyAiKeytermsPrompt,
  toAzurePhraseList,
  toDeepgramKeyterms,
  toOpenAiPrompt,
  toSpeechmaticsAdditionalVocab,
} from './vocabulary';

const person = (name: string, aliases: string[] = []): Participant => ({
  id: name,
  name,
  color: '#000',
  side: 'left',
  isMe: false,
  aliases,
});

describe('buildVocabulary', () => {
  test('names, then name tokens, then aliases, then user terms; stable order', () => {
    const v = buildVocabulary({
      participants: [person('Anna Müller', ['Annie']), person('Ben', ['Benny'])],
      userTerms: ['Kubernetes'],
    });
    expect(v).toEqual(['Anna Müller', 'Ben', 'Anna', 'Müller', 'Annie', 'Benny', 'Kubernetes']);
  });

  test('trims, collapses whitespace, dedupes case-insensitively and drops 1-char tokens', () => {
    const v = buildVocabulary({
      participants: [person('  J.  Smith '), person('anna'), person('Anna')],
      userTerms: ['ANNA', ' ', 'smith', 'x'],
    });
    expect(v).toEqual(['J. Smith', 'anna', 'Smith', 'x']);
  });

  test('caps at 100 terms', () => {
    const userTerms = Array.from({ length: 150 }, (_, i) => `term${i}`);
    const v = buildVocabulary({ participants: [], userTerms });
    expect(v).toHaveLength(100);
    expect(v[99]).toBe('term99');
  });
});

describe('provider formatters', () => {
  const terms = ['Anna', 'anna', ' Kubernetes ', ''];

  test('deepgram / azure: cleaned list', () => {
    expect(toDeepgramKeyterms(terms)).toEqual(['Anna', 'Kubernetes']);
    expect(toAzurePhraseList(terms)).toEqual(['Anna', 'Kubernetes']);
  });

  test('assemblyai: ≤100 entries of ≤50 chars (longer dropped)', () => {
    const long = 'x'.repeat(51);
    const exactly50 = 'y'.repeat(50);
    expect(toAssemblyAiKeytermsPrompt([long, exactly50, 'ok'])).toEqual([exactly50, 'ok']);
    const many = Array.from({ length: 130 }, (_, i) => `t${i}`);
    expect(toAssemblyAiKeytermsPrompt(many)).toHaveLength(100);
    expect(toDeepgramKeyterms(many)).toHaveLength(100);
  });

  test('speechmatics: content objects', () => {
    expect(toSpeechmaticsAdditionalVocab(['Anna', 'Müller'])).toEqual([{ content: 'Anna' }, { content: 'Müller' }]);
  });

  test('openai prompt: language-aware connector', () => {
    expect(toOpenAiPrompt(['Anna', 'Ben', 'Kubernetes'], 'en-US')).toBe(
      'Names and terms that may appear in the conversation: Anna, Ben and Kubernetes.',
    );
    expect(toOpenAiPrompt(['Anna', 'Ben'], 'de-DE')).toBe('Namen und Begriffe, die im Gespräch vorkommen können: Anna und Ben.');
    expect(toOpenAiPrompt(['Anna'], 'en')).toBe('Names and terms that may appear in the conversation: Anna.');
    expect(toOpenAiPrompt(['Anna', 'Ben'], 'fr')).toBe('Anna, Ben.');
    expect(toOpenAiPrompt([], 'en')).toBe('');
  });

  test('openai prompt never exceeds 800 characters and drops trailing terms', () => {
    const terms = Array.from({ length: 100 }, (_, i) => `Wortschatz${i}${'x'.repeat(10)}`);
    const p = toOpenAiPrompt(terms, 'de');
    expect([...p].length).toBeLessThanOrEqual(800);
    expect(p.endsWith('.')).toBe(true);
    expect(p).toContain('Wortschatz0');
    expect(p).not.toContain('Wortschatz99');
  });
});
