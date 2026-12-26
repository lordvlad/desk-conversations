import { colognePhonetic } from '../phonetics/cologne';
import { doubleMetaphone } from '../phonetics/doubleMetaphone';
import { boundedEditDistance, fold, tokenize } from './fold';

/** How "sounds like" is decided. `fuzzy` = normalised edit distance only (languages with no phonetic encoder). */
export type PhoneticScheme = 'double-metaphone' | 'cologne' | 'fuzzy';
/** User-facing choice: follow the session language or force a scheme. */
export type SchemeSetting = 'auto' | PhoneticScheme;
/** How forgiving the fuzzy (edit-distance) step is. `strict` = exact + phonetic only. */
export type Sensitivity = 'strict' | 'balanced' | 'loose';

export type MatchKind = 'exact' | 'phonetic' | 'fuzzy';

export type Mention = {
  /** the entry (name or alias) that matched, as the user typed it */
  name: string;
  kind: MatchKind;
  /** character range in the searched text */
  start: number;
  end: number;
  /** the matched words as they appear in the text */
  text: string;
};

/** `de*` → Kölner Phonetik, `en*` → Double Metaphone, everything else → fuzzy. */
export function schemeForLanguage(language: string | undefined | null): PhoneticScheme {
  const primary = (language ?? '').toLowerCase().split(/[-_]/)[0];
  if (primary === 'de') return 'cologne';
  if (primary === 'en') return 'double-metaphone';
  return 'fuzzy';
}

export function resolveScheme(setting: SchemeSetting, sessionLanguage: string | undefined | null): PhoneticScheme {
  return setting === 'auto' ? schemeForLanguage(sessionLanguage) : setting;
}

/** Max edit distance tolerated for a name of `length` letters. */
export function fuzzyBudget(length: number, sensitivity: Sensitivity): number {
  if (sensitivity === 'strict') return 0;
  if (sensitivity === 'balanced') return length >= 9 ? 2 : length >= 5 ? 1 : 0;
  return length >= 6 ? 2 : length >= 4 ? 1 : 0;
}

/** Shortest name that may match phonetically or fuzzily; shorter ones ("Al", "Jo") only match exactly. */
const MIN_APPROXIMATE_LENGTH = 3;
/** DM codes are compared at this length (the classic 4 collides too eagerly: "Wolfgang"/"Wolfram"). */
const DM_CODE_LENGTH = 6;
/** Consonant sounds a code needs before it may decide a match. */
const MIN_CODE_INFO = 2;

type Target = {
  name: string;
  words: number;
  /** folded + joined: `Hans-Peter` → `hanspeter` */
  joined: string;
  joinedGerman: string;
  codes: string[];
};

/**
 * Phonetic codes of a word, minus the uninformative ones: a code that is a vowel plus one consonant ("Anna" → `AN`,
 * Cologne `06`) is shared by half the short words of a language ("ain't", "eine", "ohne"), so such names only match
 * exactly (or fuzzily when the user raises the sensitivity).
 */
function encode(scheme: PhoneticScheme, simple: string): string[] {
  if (scheme === 'cologne') {
    const c = colognePhonetic(simple);
    return c.replace(/^0/, '').length >= MIN_CODE_INFO ? [c] : [];
  }
  if (scheme === 'double-metaphone') {
    const { primary, alternate } = doubleMetaphone(simple, DM_CODE_LENGTH);
    return [...new Set([primary, alternate])].filter((c) => c.replace(/^A/, '').length >= MIN_CODE_INFO);
  }
  return [];
}

export type NameMatcherOptions = {
  scheme: PhoneticScheme;
  sensitivity?: Sensitivity;
};

export interface NameMatcher {
  readonly scheme: PhoneticScheme;
  /** every mention of any configured name in `text`, in text order, non-overlapping */
  find(text: string): Mention[];
}

/**
 * Compiles the user's name and aliases into a matcher. Each entry matches as a whole: a multi-word or hyphenated name
 * (`Hans-Peter`) also matches its joined and split spellings (`Hanspeter`, `Hans Peter`) because comparison runs on
 * the words concatenated without separators. Candidates are windows of 1…(words + 1) consecutive text tokens.
 */
export function createNameMatcher(entries: readonly string[], opts: NameMatcherOptions): NameMatcher {
  const sensitivity = opts.sensitivity ?? 'balanced';
  const scheme = opts.scheme;
  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const raw of entries) {
    const name = raw.trim();
    const words = tokenize(name).map((t) => t.text);
    if (words.length === 0) continue;
    const joined = fold(words.join(''));
    if (joined.length < 1 || seen.has(joined)) continue;
    seen.add(joined);
    targets.push({
      name,
      words: words.length,
      joined,
      joinedGerman: fold(words.join(''), true),
      codes: encode(scheme, joined),
    });
  }
  const maxWords = targets.reduce((n, t) => Math.max(n, t.words), 0) + 1;

  const compare = (t: Target, windowSimple: string, windowGerman: string, windowCodes: () => string[]): MatchKind | undefined => {
    if (windowSimple === t.joined || windowGerman === t.joinedGerman) return 'exact';
    if (t.joined.length < MIN_APPROXIMATE_LENGTH || windowSimple.length < MIN_APPROXIMATE_LENGTH) return undefined;
    if (t.codes.length > 0 && windowCodes().some((c) => t.codes.includes(c)) && lengthsCompatible(t.joined, windowSimple)) {
      return 'phonetic';
    }
    const budget = fuzzyBudget(Math.min(t.joined.length, t.joinedGerman.length), sensitivity);
    if (budget > 0) {
      const d = Math.min(
        boundedEditDistance(t.joined, windowSimple, budget),
        boundedEditDistance(t.joinedGerman, windowGerman, budget),
      );
      if (d <= budget) return 'fuzzy';
    }
    return undefined;
  };

  return {
    scheme,
    find(text) {
      if (targets.length === 0 || text === '') return [];
      const tokens = tokenize(text);
      const found: Mention[] = [];
      let i = 0;
      while (i < tokens.length) {
        let best: { mention: Mention; n: number; rank: number } | undefined;
        for (let n = 1; n <= maxWords && i + n <= tokens.length; n++) {
          const parts = tokens.slice(i, i + n);
          const simple = fold(parts.map((p) => p.text).join(''));
          const german = fold(parts.map((p) => p.text).join(''), true);
          let codes: string[] | undefined;
          const windowCodes = () => (codes ??= encode(scheme, simple));
          for (const t of targets) {
            const kind = compare(t, simple, german, windowCodes);
            if (!kind) continue;
            const rank = kind === 'exact' ? 0 : kind === 'phonetic' ? 1 : 2;
            if (!best || rank < best.rank || (rank === best.rank && n > best.n)) {
              const first = parts[0] as (typeof parts)[number];
              const lastTok = parts[parts.length - 1] as (typeof parts)[number];
              best = {
                rank,
                n,
                mention: { name: t.name, kind, start: first.start, end: lastTok.end, text: text.slice(first.start, lastTok.end) },
              };
            }
          }
        }
        if (best) {
          found.push(best.mention);
          i += best.n;
        } else i += 1;
      }
      return found;
    },
  };
}

/** A phonetic hit between wildly different word lengths ("Al" ~ "Alexander") is not a name call. */
function lengthsCompatible(a: string, b: string): boolean {
  const ratio = a.length / b.length;
  return ratio >= 0.6 && ratio <= 1.67;
}
