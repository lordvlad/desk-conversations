/**
 * Text-side logic of the pseudo-streaming recogniser: turns decode results (which arrive out of order, repeat the
 * growing utterance, and sometimes hallucinate on near-silence) into the `interim → final` event stream of an
 * `SttSession`.
 */
import type { Word } from '@dc/core';
import type { SttEvent } from '../types';

// ───────────────────────── words ─────────────────────────

const NON_WORD = /[^\p{L}\p{N}]+/gu;
export const normalizeWord = (w: string): string => w.toLocaleLowerCase().replace(NON_WORD, '');

const splitWords = (text: string): string[] => text.split(/\s+/).filter((w) => w !== '');

/**
 * `next` starts with the words that `prev` ended with when the audio of two consecutive utterances overlaps (forced
 * split of a very long utterance). Removes that leading overlap from `next`.
 * Returns the remaining text and how many words were dropped. Only the longest match of up to `maxWords` words
 * is considered, comparison ignores case and punctuation.
 */
export function trimOverlap(prev: string, next: string, maxWords = 6): { text: string; dropped: number } {
  const a = splitWords(prev).map(normalizeWord);
  const raw = splitWords(next);
  const b = raw.map(normalizeWord);
  for (let k = Math.min(maxWords, a.length, b.length); k >= 1; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (a[a.length - k + i] !== b[i] || b[i] === '') {
        same = false;
        break;
      }
    }
    if (same) return { text: raw.slice(k).join(' '), dropped: k };
  }
  return { text: next.trim(), dropped: 0 };
}

// ───────────────────────── cleaning ─────────────────────────

/** Phrases Whisper-family models invent on near-silent or noise-only audio. Only dropped for very short utterances. */
const HALLUCINATIONS = new Set(
  [
    'thank you',
    'thank you.',
    'thanks for watching',
    'thanks for watching!',
    'thank you for watching',
    'you',
    'bye',
    'bye.',
    'untertitel der amara.org-community',
    'untertitel im auftrag des zdf, 2020',
    'untertitelung des zdf, 2020',
    'vielen dank fürs zuschauen',
    'vielen dank.',
    'tschüss',
    'danke',
    'danke schön',
    'vielen dank für ihre aufmerksamkeit',
    'bis zum nächsten mal',
    'untertitel von stephanie geiges',
    'subtitles by the amara.org community',
  ].map((s) => normalizeWord(s.replace(/\s+/g, ''))),
);

/**
 * Credits Whisper learned from subtitle files and emits for noise or silence ("Untertitel im Auftrag des ZDF für funk,
 * 2017"). Nobody says these in a conversation, so they are dropped whatever the utterance length.
 */
const CREDIT_LINES = [
  /^(untertitel(ung|n)?|(sub)?titles?|captions?|sous-titr\p{L}*|subt[ií]tulos|sottotitoli|ondertitel\p{L}*)\b.*\b(zdf|ard|swr|ndr|orf|funk|amara|auftrag|by|von|de|par|por|door)\b/iu,
  /\bamara\.org\b/iu,
  /^(transcribed|subtitled|captioned) by\b/iu,
];
const CREDIT_MAX_WORDS = 14;

const BRACKETED = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g;

function collapseRepeats(words: string[]): string[] {
  for (let n = 1; n <= 4; n++) {
    for (let i = 0; i + n * 4 <= words.length; i++) {
      let reps = 1;
      while (i + (reps + 1) * n <= words.length && sameRun(words, i, i + reps * n, n)) reps++;
      if (reps >= 4) {
        // a decoder loop ("and the and the and the …"): keep one occurrence
        return collapseRepeats([...words.slice(0, i + n), ...words.slice(i + reps * n)]);
      }
    }
  }
  return words;
}

function sameRun(words: string[], a: number, b: number, n: number): boolean {
  for (let i = 0; i < n; i++) if (normalizeWord(words[a + i]!) !== normalizeWord(words[b + i]!)) return false;
  return true;
}

/** Strips annotations like `[BLANK_AUDIO]` / `(music)`, collapses decoder loops, and drops silence hallucinations. */
export function cleanTranscript(text: string, opts: { speechMs?: number } = {}): string {
  const stripped = text
    .replace(BRACKETED, ' ')
    // hyphen-chained decoder loops ("high-high-high-high-…") are a single "word" for the splitter below
    .replace(/([\p{L}\p{N}']+)(?:-\1){3,}-?/giu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped === '') return '';
  const words = collapseRepeats(splitWords(stripped));
  const out = words.join(' ');
  if (words.length <= CREDIT_MAX_WORDS && CREDIT_LINES.some((re) => re.test(out))) return '';
  if ((opts.speechMs ?? Infinity) < 1500 && HALLUCINATIONS.has(normalizeWord(out.replace(/\s+/g, '')))) return '';
  return out;
}

// ───────────────────────── merger ─────────────────────────

type Utterance = {
  segKey: string;
  t0: number;
  /** the utterance this one continues after a forced split (their audio overlaps) */
  continues?: number;
  lastSeq: number;
  lastText: string;
  lastT1: number;
  finalized: boolean;
  /** what the transcript currently shows */
  shown: string;
};

export type FinalResult = {
  text: string;
  words?: Word[];
  t1: number;
  confidence?: number;
  /** speech duration of the utterance (hallucination filter) */
  speechMs?: number;
};

export class TranscriptMerger {
  private readonly utts = new Map<number, Utterance>();
  /** newest text per utterance (interim or final), kept for overlap trimming of the continuation */
  private readonly latest = new Map<number, string>();

  constructor(private readonly keyPrefix = 'loc') {}

  begin(utt: number, t0: number, continuation: boolean): void {
    this.utts.set(utt, {
      segKey: `${this.keyPrefix}${utt}`,
      t0,
      continues: continuation ? utt - 1 : undefined,
      lastSeq: 0,
      lastText: '',
      lastT1: t0,
      finalized: false,
      shown: '',
    });
  }

  /** `undefined` when the result is stale, empty, unchanged or the utterance is already final. */
  interim(utt: number, seq: number, rawText: string, t1: number): SttEvent | undefined {
    const u = this.utts.get(utt);
    if (!u || u.finalized || seq <= u.lastSeq) return undefined;
    u.lastSeq = seq;
    const text = this.prepare(u, cleanTranscript(rawText)).text;
    if (text === '' || text === u.shown) return undefined;
    u.shown = text;
    u.lastText = text;
    u.lastT1 = t1;
    this.remember(utt, text);
    return { type: 'interim', segKey: u.segKey, text, t0: u.t0, t1 };
  }

  /**
   * Replaces the interim with the re-decoded final. When the final decode produced nothing usable but an interim was
   * shown, that interim is finalised as is, so the bubble never disappears.
   */
  final(utt: number, r: FinalResult): SttEvent | undefined {
    const u = this.utts.get(utt);
    if (!u || u.finalized) return undefined;
    u.finalized = true;
    const cleaned = cleanTranscript(r.text, { speechMs: r.speechMs });
    const prepared = this.prepare(u, cleaned, r.words);
    const text = prepared.text !== '' ? prepared.text : u.shown;
    this.drop(utt);
    if (text === '') return undefined;
    u.lastText = text;
    this.remember(utt, text);
    return {
      type: 'final',
      segKey: u.segKey,
      text,
      t0: u.t0,
      t1: r.t1,
      ...(prepared.text !== '' && prepared.words?.length ? { words: prepared.words } : {}),
      ...(r.confidence !== undefined ? { confidence: r.confidence } : {}),
    };
  }

  /** text currently shown for the utterance (`''` if none) */
  shown(utt: number): string {
    return this.utts.get(utt)?.shown ?? '';
  }

  /** Utterance too short to be speech: forget it (a shown interim is finalised as is). */
  discard(utt: number): SttEvent | undefined {
    const u = this.utts.get(utt);
    if (!u) return undefined;
    if (u.shown === '' || u.finalized) {
      this.drop(utt);
      return undefined;
    }
    u.finalized = true;
    this.drop(utt);
    return { type: 'final', segKey: u.segKey, text: u.shown, t0: u.t0, t1: u.lastT1 };
  }

  /** Finalises every utterance that still shows an interim (session closing). */
  flush(): SttEvent[] {
    const out: SttEvent[] = [];
    for (const [utt, u] of [...this.utts]) {
      if (!u.finalized && u.shown !== '') out.push({ type: 'final', segKey: u.segKey, text: u.shown, t0: u.t0, t1: u.lastT1 });
      this.utts.delete(utt);
    }
    return out;
  }

  private prepare(u: Utterance, text: string, words?: Word[]): { text: string; words?: Word[] } {
    const prev = u.continues === undefined ? undefined : this.latest.get(u.continues);
    if (!prev || text === '') return { text, words };
    const { text: rest, dropped } = trimOverlap(prev, text);
    return { text: rest, words: words ? words.slice(dropped) : undefined };
  }

  private remember(utt: number, text: string): void {
    this.latest.set(utt, text);
    this.latest.delete(utt - 4);
  }

  private drop(utt: number): void {
    this.utts.delete(utt);
  }
}
