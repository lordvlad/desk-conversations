/** Normalised token Jaccard similarity used to drop cross-talk duplicates (DESIGN §5.7.2). */

export const DUPLICATE_JACCARD = 0.6;

/** Lower-cased words without punctuation (Unicode aware, so German umlauts stay). */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function jaccard(a: ReadonlySet<string> | readonly string[], b: ReadonlySet<string> | readonly string[]): number {
  const sa = a instanceof Set ? a : new Set(a);
  const sb = b instanceof Set ? b : new Set(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

export const textSimilarity = (a: string, b: string): number => jaccard(tokenize(a), tokenize(b));
