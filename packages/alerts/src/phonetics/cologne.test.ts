import { describe, expect, test } from 'bun:test';
import { colognePhonetic } from './cologne';
import vectors from './cologne.vectors.json';

describe('colognePhonetic', () => {
  test('examples from the original description (Wikipedia)', () => {
    expect(colognePhonetic('Müller-Lüdenscheidt')).toBe('65752682');
    expect(colognePhonetic('Wikipedia')).toBe('3412');
    expect(colognePhonetic('Breschnew')).toBe('17863');
  });

  test('German spelling variants of one name share a code', () => {
    const code = colognePhonetic('Meier');
    for (const v of ['Maier', 'Mayer', 'Meyer']) expect(colognePhonetic(v)).toBe(code);
    expect(colognePhonetic('Müller')).toBe(colognePhonetic('Mueller'));
    expect(colognePhonetic('Schäfer')).toBe(colognePhonetic('Schaefer'));
    expect(colognePhonetic('Strauß')).toBe(colognePhonetic('Strauss'));
  });

  test('compounds: hyphen and space are ignored, so joined and split spellings agree', () => {
    expect(colognePhonetic('Hans-Peter')).toBe(colognePhonetic('Hanspeter'));
    expect(colognePhonetic('Anna Lena')).toBe(colognePhonetic('Annalena'));
  });

  test('context rules: C, X, P before H, D/T before C/S/Z', () => {
    expect(colognePhonetic('Christa')).toBe('4782');
    expect(colognePhonetic('Philipp')).toBe(colognePhonetic('Filip'));
    expect(colognePhonetic('Axel')).toBe('0485');
    expect(colognePhonetic('Dachs')).toBe(colognePhonetic('Dax'));
  });

  test('different names get different codes', () => {
    expect(colognePhonetic('Anna')).not.toBe(colognePhonetic('Jonas'));
  });

  test('empty / non-letter input', () => {
    expect(colognePhonetic('')).toBe('');
    expect(colognePhonetic('1234 -')).toBe('');
  });

  // Reference: Apache Commons Codec 1.17.1 ColognePhonetic, generated for 771 German and international names/words.
  test(`matches the Apache Commons Codec reference for all ${vectors.length} vectors`, () => {
    const mismatches: string[] = [];
    for (const [word, code] of vectors as [string, string][]) {
      const got = colognePhonetic(word);
      if (got !== code) mismatches.push(`${word}: want ${code}, got ${got}`);
    }
    expect(mismatches).toEqual([]);
  });
});
