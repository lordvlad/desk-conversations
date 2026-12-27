import { describe, expect, test } from 'bun:test';
import type { Suggestion } from '@dc/analysis';
import { formatWho, suggestionView } from './suggestion';

const base: Suggestion = { id: 's1', trigger: 'lowRate', speakerIds: ['a', 'b'], cause: 'retrain', recommendQr: false, lowRate: 0.5, at: 0 };

describe('suggestionView', () => {
  test('plain retrain suggestion asks per trigger with Now / Later / Not this session', () => {
    expect(suggestionView(base)).toEqual({ question: 'uncertain', qr: false, actions: ['now', 'later', 'notThisSession'], nowIsFallback: false });
    expect(suggestionView({ ...base, trigger: 'confusedPair' }).question).toBe('uncertain');
    expect(suggestionView({ ...base, trigger: 'corrections' }).question).toBe('corrections');
    expect(suggestionView({ ...base, trigger: 'newCluster' }).question).toBe('newCluster');
  });

  test('environment-only gives the hint, no question and an acknowledge button', () => {
    const v = suggestionView({ ...base, cause: 'environment', environment: 'noise' });
    expect(v.environment).toBe('noise');
    expect(v.question).toBeUndefined();
    expect(v.actions).toEqual(['ok', 'now', 'notThisSession']);
    expect(v.nowIsFallback).toBe(true);
    expect(suggestionView({ ...base, cause: 'environment' }).environment).toBe('generic');
  });

  test('both: hint and question', () => {
    const v = suggestionView({ ...base, cause: 'both', environment: 'level' });
    expect(v.environment).toBe('level');
    expect(v.question).toBe('uncertain');
    expect(v.actions).toEqual(['now', 'later', 'notThisSession']);
  });

  test('recommendQr replaces the question and makes Now a fallback', () => {
    const v = suggestionView({ ...base, recommendQr: true });
    expect(v.qr).toBe(true);
    expect(v.question).toBeUndefined();
    expect(v.nowIsFallback).toBe(true);
    expect(v.actions).toEqual(['now', 'later', 'notThisSession']);
  });
});

describe('formatWho', () => {
  test('pairs use an arrow, others a list', () => {
    expect(formatWho(['Anna', 'Ben'], 'en')).toBe('Anna ↔ Ben');
    expect(formatWho(['Anna', 'Ben', 'Carl'], 'en')).toBe('Anna, Ben, and Carl');
    expect(formatWho(['Anna', 'Ben', 'Carl'], 'de')).toBe('Anna, Ben und Carl');
    expect(formatWho(['Anna'], 'en')).toBe('Anna');
  });
});
