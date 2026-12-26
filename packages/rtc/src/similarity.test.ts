import { describe, expect, test } from 'bun:test';
import { DUPLICATE_JACCARD, jaccard, textSimilarity, tokenize } from './similarity';

describe('token Jaccard', () => {
  test('normalises case and punctuation, keeps umlauts', () => {
    expect(tokenize('Schön, dass Du da bist!')).toEqual(['schön', 'dass', 'du', 'da', 'bist']);
    expect(textSimilarity('Hallo, Welt!', 'hallo welt')).toBe(1);
  });

  test('is set based: repeats do not count twice', () => {
    expect(jaccard(['a', 'a', 'b'], ['a', 'b'])).toBe(1);
    expect(jaccard([], ['a'])).toBe(0);
  });

  test('the duplicate threshold separates one-word ASR differences from different sentences', () => {
    expect(DUPLICATE_JACCARD).toBe(0.6);
    expect(textSimilarity('we should move the meeting to thursday afternoon', 'we should move the meeting to thursday afternoon please')).toBeGreaterThan(0.6);
    expect(textSimilarity('we should move the meeting to thursday', 'we should move the meeting to friday')).toBeGreaterThan(0.6);
    expect(textSimilarity('could you pass the salt', 'i think the train is late today')).toBeLessThan(0.6);
    // exactly at the boundary is not a duplicate (strict >)
    expect(jaccard(['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e'])).toBeCloseTo(0.6);
  });
});
