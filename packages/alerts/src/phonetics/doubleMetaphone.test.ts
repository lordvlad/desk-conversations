import { describe, expect, test } from 'bun:test';
import { doubleMetaphone } from './doubleMetaphone';
import vectors from './doubleMetaphone.vectors.json';

describe('doubleMetaphone', () => {
  test('classic examples from the specification', () => {
    expect(doubleMetaphone('Smith')).toEqual({ primary: 'SM0', alternate: 'XMT' });
    expect(doubleMetaphone('Schmidt')).toEqual({ primary: 'XMT', alternate: 'SMT' });
    expect(doubleMetaphone('Thomas')).toEqual({ primary: 'TMS', alternate: 'TMS' });
    expect(doubleMetaphone('Katherine')).toEqual({ primary: 'K0RN', alternate: 'KTRN' });
    expect(doubleMetaphone('Xavier')).toEqual({ primary: 'SF', alternate: 'SFR' });
    expect(doubleMetaphone('Jose')).toEqual({ primary: 'HS', alternate: 'HS' });
  });

  test('silent initials, vowels only at the start, double letters', () => {
    expect(doubleMetaphone('Knight').primary).toBe('NT');
    expect(doubleMetaphone('Wright').primary).toBe('RT');
    expect(doubleMetaphone('Anna').primary).toBe('AN');
    expect(doubleMetaphone('Hannah').primary).toBe('HN');
  });

  test('similar-sounding names collide, different names do not', () => {
    expect(doubleMetaphone('Stephen').primary).toBe(doubleMetaphone('Steven').primary);
    expect(doubleMetaphone('Katherine').primary).toBe(doubleMetaphone('Catherine').primary);
    expect(doubleMetaphone('Peter').primary).not.toBe(doubleMetaphone('Walter').primary);
  });

  test('maxLength truncates and defaults to the classic 4', () => {
    expect(doubleMetaphone('Wolfgang').primary).toBe('ALFK');
    expect(doubleMetaphone('Wolfgang', 8).primary).toBe('ALFKNK');
    expect(doubleMetaphone('Wolfgang', 2).alternate).toBe('FL');
  });

  test('empty and whitespace input', () => {
    expect(doubleMetaphone('')).toEqual({ primary: '', alternate: '' });
    expect(doubleMetaphone('   ')).toEqual({ primary: '', alternate: '' });
  });

  // Reference: Apache Commons Codec 1.17.1 DoubleMetaphone (maxCodeLen 64), generated for 655 names (en/de/fr/es/it/slavic).
  test(`matches the Apache Commons Codec reference for all ${vectors.length} vectors`, () => {
    const mismatches: string[] = [];
    for (const [word, primary, alternate] of vectors as [string, string, string][]) {
      const got = doubleMetaphone(word, 64);
      if (got.primary !== primary || got.alternate !== alternate) {
        mismatches.push(`${word}: want ${primary}/${alternate}, got ${got.primary}/${got.alternate}`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});
