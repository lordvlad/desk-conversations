/** Text normalisation and fuzzy word alignment used to recognise the same utterance heard by two microphones. */

/** Lower-cased words without punctuation (Unicode aware). */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Comparison key: diacritics folded (ä→a, é→e), ß→ss, so "Straße"/"Strasse" and "für"/"fuer"-style variants line up. */
export function fold(word: string): string {
  return word
    .replace(/ß/g, 'ss')
    .replace(/ae|oe|ue/g, (m) => m[0]!)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '');
}

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Same word, allowing ASR spelling/inflection noise (≈25 % edits for words of 4+ letters, truncated interim words). */
export function wordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const fa = fold(a);
  const fb = fold(b);
  if (fa === fb) return true;
  const min = Math.min(fa.length, fb.length);
  if (min < 3) return false;
  if (min >= 4 && (fa.startsWith(fb) || fb.startsWith(fa))) return true;
  if (min < 4) return false;
  return editDistance(fa, fb, Math.floor(Math.max(fa.length, fb.length) * 0.26)) <= Math.floor(Math.max(fa.length, fb.length) * 0.26);
}

/** Which words of `a` are matched by an order-preserving fuzzy alignment with `b` (LCS backtrack). */
export function matchMask(a: readonly string[], b: readonly string[]): boolean[] {
  const n = a.length;
  const m = b.length;
  const mask = new Array<boolean>(n).fill(false);
  if (n === 0 || m === 0) return mask;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i]![j] = wordsMatch(a[i - 1]!, b[j - 1]!) ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
    }
  }
  for (let i = n, j = m; i > 0 && j > 0; ) {
    if (wordsMatch(a[i - 1]!, b[j - 1]!) && dp[i]![j] === dp[i - 1]![j - 1]! + 1) {
      mask[i - 1] = true;
      i--;
      j--;
    } else if (dp[i - 1]![j]! >= dp[i]![j - 1]!) i--;
    else j--;
  }
  return mask;
}

export type Alignment = {
  /** words of `a` that have a counterpart in `b` (order preserving) */
  matched: number;
  /** matched / |a|: how much of `a` is contained in `b` */
  coverA: number;
  coverB: number;
  /** character trigram Dice of the whole strings (robust to word splits/merges and scripts without spaces) */
  dice: number;
};

/** Order-preserving fuzzy alignment (LCS over `wordsMatch`). `a` is typically the candidate duplicate. */
export function align(a: readonly string[], b: readonly string[]): Alignment {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return { matched: 0, coverA: 0, coverB: 0, dice: 0 };
  let prev = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1).fill(0);
    for (let j = 1; j <= m; j++) {
      cur[j] = wordsMatch(a[i - 1]!, b[j - 1]!) ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    prev = cur;
  }
  const matched = prev[m]!;
  return { matched, coverA: matched / n, coverB: matched / m, dice: trigramDice(a.join(' '), b.join(' ')) };
}

function trigrams(s: string): Map<string, number> {
  const t = fold(s).replace(/\s+/g, '');
  const out = new Map<string, number>();
  for (let i = 0; i + 3 <= t.length; i++) out.set(t.slice(i, i + 3), (out.get(t.slice(i, i + 3)) ?? 0) + 1);
  return out;
}

export function trigramDice(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let na = 0;
  let nb = 0;
  let inter = 0;
  for (const v of ta.values()) na += v;
  for (const v of tb.values()) nb += v;
  if (na === 0 || nb === 0) return 0;
  for (const [k, v] of ta) inter += Math.min(v, tb.get(k) ?? 0);
  return (2 * inter) / (na + nb);
}

/**
 * How much of `candidate` is contained in `reference` (0..1): the better of word-level fuzzy containment and
 * character-trigram containment (the latter catches "ice cream"/"icecream" style splits).
 */
export function containment(candidate: readonly string[], reference: readonly string[]): number {
  const al = align(candidate, reference);
  return Math.max(al.coverA, containmentDice(candidate, reference, al));
}

function containmentDice(c: readonly string[], r: readonly string[], al: Alignment): number {
  if (c.length < 3) return 0; // too short for trigram evidence
  // a Dice of two similarly long strings is a containment proxy; when the reference is much longer it is not
  return r.length <= c.length * 1.5 ? al.dice : 0;
}
