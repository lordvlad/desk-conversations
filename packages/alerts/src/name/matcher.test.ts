import { describe, expect, test } from 'bun:test';
import { boundedEditDistance, fold, tokenize } from './fold';
import { createNameMatcher, fuzzyBudget, resolveScheme, schemeForLanguage } from './matcher';

const en = (names: string[], sensitivity: 'strict' | 'balanced' | 'loose' = 'balanced') =>
  createNameMatcher(names, { scheme: 'double-metaphone', sensitivity });
const de = (names: string[], sensitivity: 'strict' | 'balanced' | 'loose' = 'balanced') =>
  createNameMatcher(names, { scheme: 'cologne', sensitivity });
const names = (m: { find(t: string): { text: string }[] }, text: string) => m.find(text).map((x) => x.text);

describe('fold / tokenize / edit distance', () => {
  test('fold strips diacritics and optionally expands German umlauts', () => {
    expect(fold('ÉLISE Ñandú')).toBe('elise nandu');
    expect(fold('Müller', true)).toBe('mueller');
    expect(fold('Müller')).toBe('muller');
    expect(fold('Straße')).toBe('strasse');
  });

  test('tokenize keeps offsets and splits on hyphens and apostrophes', () => {
    expect(tokenize("Hans-Peter's tea!")).toEqual([
      { text: 'Hans', start: 0, end: 4 },
      { text: 'Peter', start: 5, end: 10 },
      { text: 's', start: 11, end: 12 },
      { text: 'tea', start: 13, end: 16 },
    ]);
  });

  test('bounded edit distance counts transpositions and bails out above the bound', () => {
    expect(boundedEditDistance('anna', 'hanna', 2)).toBe(1);
    expect(boundedEditDistance('sarah', 'sarha', 2)).toBe(1);
    expect(boundedEditDistance('abc', 'xyz', 1)).toBe(2);
    expect(boundedEditDistance('abcdef', 'a', 2)).toBe(3);
  });
});

describe('scheme selection', () => {
  test('follows the speech language', () => {
    expect(schemeForLanguage('de-AT')).toBe('cologne');
    expect(schemeForLanguage('en-GB')).toBe('double-metaphone');
    expect(schemeForLanguage('fr-FR')).toBe('fuzzy');
    expect(schemeForLanguage(undefined)).toBe('fuzzy');
    expect(resolveScheme('auto', 'de-DE')).toBe('cologne');
    expect(resolveScheme('double-metaphone', 'de-DE')).toBe('double-metaphone');
  });

  test('fuzzy budgets grow with name length and sensitivity', () => {
    expect(fuzzyBudget(4, 'strict')).toBe(0);
    expect(fuzzyBudget(4, 'balanced')).toBe(0);
    expect(fuzzyBudget(5, 'balanced')).toBe(1);
    expect(fuzzyBudget(9, 'balanced')).toBe(2);
    expect(fuzzyBudget(4, 'loose')).toBe(1);
    expect(fuzzyBudget(6, 'loose')).toBe(2);
  });
});

describe('English names (Double Metaphone)', () => {
  test('exact, case-insensitive, with punctuation', () => {
    expect(names(en(['Anna']), 'Hey ANNA, can you hear me?')).toEqual(['ANNA']);
  });

  test('spelling variants sound the same', () => {
    const m = en(['Katherine']);
    expect(names(m, 'Catherine are you coming')).toEqual(['Catherine']);
    expect(m.find('Catherine are you coming')[0]?.kind).toBe('phonetic');
    expect(names(en(['Stephen']), 'ask Steven about it')).toEqual(['Steven']);
    expect(names(en(['Jon']), 'where is John')).toEqual(['John']);
  });

  test('aliases are matched like names and report the matched entry', () => {
    const m = en(['Katherine', 'Kate']);
    const hits = m.find('Kate? Over here');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.name).toBe('Kate');
    expect(hits[0]?.kind).toBe('exact');
  });

  test('names with an uninformative phonetic code (vowel + one consonant) match only exactly', () => {
    expect(names(en(['Anna']), "it ain't so, Anne")).toEqual([]);
    expect(names(de(['Anna']), 'Eine Tasse ohne Milch')).toEqual([]);
  });

  test('does not fire for other names or look-alike words', () => {
    expect(names(en(['Anna']), 'I bought a banana and some tea')).toEqual([]);
    expect(names(en(['Peter']), 'Walter went home')).toEqual([]);
    expect(names(en(['Mark']), 'the market opens')).toEqual([]);
  });

  test('reports every mention with offsets', () => {
    const text = 'Anna, Anna! Are you there, Hanna?';
    const hits = en(['Anna'], 'loose').find(text);
    expect(hits.map((h) => text.slice(h.start, h.end))).toEqual(['Anna', 'Anna', 'Hanna']);
    expect(hits.map((h) => h.kind)).toEqual(['exact', 'exact', 'fuzzy']);
  });

  test('strict sensitivity drops fuzzy-only matches', () => {
    expect(names(en(['Anna'], 'strict'), 'Hanna, hello')).toEqual([]);
    expect(names(en(['Anna'], 'balanced'), 'Hanna, hello')).toEqual([]);
    expect(names(en(['Anna'], 'loose'), 'Hanna, hello')).toEqual(['Hanna']);
    expect(names(en(['Annabelle'], 'balanced'), 'hi Annabel')).toEqual(['Annabel']);
    expect(names(en(['Annabelle'], 'strict'), 'hi Annabel')).toEqual(['Annabel']); // phonetic, still allowed
  });

  test('two-letter names only match exactly', () => {
    expect(names(en(['Jo']), 'Jo and Joe and Joy')).toEqual(['Jo']);
  });
});

describe('German names (Kölner Phonetik)', () => {
  test('umlaut spellings are interchangeable', () => {
    const m = de(['Jörg']);
    expect(names(m, 'Joerg, kommst du?')).toEqual(['Joerg']);
    expect(names(m, 'Jörg!')).toEqual(['Jörg']);
    expect(m.find('Joerg, kommst du?')[0]?.kind).toBe('exact');
    expect(names(de(['Müller']), 'Frau Mueller ist da')).toEqual(['Mueller']);
    expect(names(de(['Mueller']), 'Frau Müller ist da')).toEqual(['Müller']);
  });

  test('spelling families: Meier/Maier/Mayer/Meyer', () => {
    const m = de(['Meier']);
    for (const v of ['Maier', 'Mayer', 'Meyer']) expect(names(m, `hallo ${v} wie geht es`)).toEqual([v]);
    expect(names(m, 'Meyer')[0]).toBe('Meyer');
    expect(m.find('Mayer')[0]?.kind).toBe('phonetic');
  });

  test('sounds-alike across spellings (Sabine/Sabina, Katja/Katia)', () => {
    expect(names(de(['Sabine']), 'Sabina bist du da')).toEqual(['Sabina']);
    expect(names(de(['Katja']), 'Katia?')).toEqual(['Katia']);
  });

  test('compounds and hyphenated names match joined, split and hyphenated', () => {
    const m = de(['Hans-Peter']);
    for (const spelled of ['Hanspeter', 'Hans Peter', 'Hans-Peter', 'hans peter']) {
      const hits = m.find(`Ach ${spelled}, komm mal her`);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.text.toLowerCase().replace(/[ -]/g, '')).toBe('hanspeter');
    }
    expect(names(m, 'Hans und Peter gehen')).toEqual([]); // two people, not one compound
    expect(names(de(['Anna Lena']), 'Annalena hat Hunger')).toEqual(['Annalena']);
  });

  test('does not fire for unrelated German words', () => {
    expect(names(de(['Anna']), 'Ich nehme eine Banane')).toEqual([]);
    expect(names(de(['Jonas']), 'Das Jahr ist vorbei')).toEqual([]);
  });

  test('case and diacritics are ignored', () => {
    expect(names(de(['ÉLISE']), 'hallo elise')).toEqual(['elise']);
  });
});

describe('other languages (fuzzy)', () => {
  const fr = (names: string[]) => createNameMatcher(names, { scheme: 'fuzzy' });
  test('exact modulo diacritics, plus small edit distances', () => {
    expect(names(fr(['Amélie']), 'salut Amelie')).toEqual(['Amelie']);
    expect(names(fr(['Amélie']), 'salut Amelia')).toEqual(['Amelia']);
    expect(names(fr(['Amélie']), 'salut Marie')).toEqual([]);
  });

  test('no phonetic matches without an encoder', () => {
    expect(names(fr(['Katherine']), 'Catherine')).toEqual(['Catherine']); // distance 1 on a 9-letter name
    expect(names(fr(['Sean']), 'Shawn')).toEqual([]);
  });
});

describe('edge cases', () => {
  test('no entries or empty text', () => {
    expect(en([]).find('Anna')).toEqual([]);
    expect(en(['', '  ']).find('Anna')).toEqual([]);
    expect(en(['Anna']).find('')).toEqual([]);
  });

  test('duplicate entries do not duplicate mentions', () => {
    expect(en(['Anna', 'anna', 'ANNA']).find('Anna?')).toHaveLength(1);
  });
});
