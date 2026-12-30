import { describe, expect, test } from 'bun:test';
import { containment, tokenize, wordsMatch } from './similarity';

describe('tokenize', () => {
  test('normalises case and punctuation, keeps umlauts', () => {
    expect(tokenize('Schön, dass Du da bist!')).toEqual(['schön', 'dass', 'du', 'da', 'bist']);
  });
});

describe('wordsMatch', () => {
  test('tolerates ASR spelling noise and umlaut transliteration, not different words', () => {
    expect(wordsMatch('thursday', 'thursdays')).toBe(true);
    expect(wordsMatch('straße', 'strasse')).toBe(true);
    expect(wordsMatch('für', 'fuer')).toBe(true);
    expect(wordsMatch('meeting', 'meetings')).toBe(true);
    expect(wordsMatch('friday', 'thursday')).toBe(false);
    expect(wordsMatch('the', 'she')).toBe(false);
  });
});

describe('containment', () => {
  test('a substring and a split segment are contained in the full sentence', () => {
    const full = tokenize('we should move the meeting to thursday afternoon');
    expect(containment(tokenize('move the meeting to thursday'), full)).toBe(1);
    expect(containment(tokenize('we should move the'), full)).toBe(1);
  });
  test('one wrong word out of seven still passes, a different sentence does not', () => {
    const a = tokenize('we should move the meeting to thursday');
    expect(containment(tokenize('we should move the meeting to friday'), a)).toBeGreaterThan(0.8);
    expect(containment(tokenize('could you pass the salt'), a)).toBeLessThan(0.4);
  });
  test('German variants', () => {
    expect(containment(tokenize('Wir müssen das Treffen auf Donnerstag verschieben'), tokenize('wir muessen das treffen auf donnerstag verschieben'))).toBe(1);
  });
});
