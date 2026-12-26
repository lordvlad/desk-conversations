import type { Participant } from '@dc/core';

/** Upper bound of the shared vocabulary list (the strictest provider limit we target: Deepgram/AssemblyAI keyterms). */
export const MAX_VOCABULARY_TERMS = 100;

function clean(term: string): string {
  return term.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Strips punctuation around a name token (`"Dr."` → `"Dr"`, `"(Ben)"` → `"Ben"`). */
function stripEdges(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Terms that help recognizers spell the conversation's proper nouns: per participant the full name, then every
 * name token of at least 2 characters (so "Anna" is boosted separately from "Anna Müller"), then aliases and the
 * user's own terms. Groups keep their order (all names, all tokens, all aliases, user terms); trimmed,
 * case-insensitively de-duplicated, capped at {@link MAX_VOCABULARY_TERMS}.
 */
export function buildVocabulary(input: { participants: Participant[]; userTerms?: string[] }): string[] {
  const groups: string[][] = [[], [], [], []];
  for (const p of input.participants) {
    const name = clean(p.name);
    if (name) {
      groups[0]!.push(name);
      for (const token of name.split(' ')) {
        const t = stripEdges(token);
        if ([...t].length >= 2) groups[1]!.push(t);
      }
    }
    for (const alias of p.aliases) groups[2]!.push(clean(alias));
  }
  for (const term of input.userTerms ?? []) groups[3]!.push(clean(term));

  const seen = new Set<string>();
  const out: string[] = [];
  for (const term of groups.flat()) {
    if (!term) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_VOCABULARY_TERMS) break;
  }
  return out;
}

/** Normalises provider input: trims, drops empties and case-insensitive duplicates, keeps order. */
function prepare(terms: readonly string[], limit: number, maxChars?: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const term = clean(raw);
    if (!term || (maxChars !== undefined && [...term].length > maxChars)) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= limit) break;
  }
  return out;
}

/** Deepgram Nova-3 `keyterm` query parameters (one per entry; caller URL-encodes). */
export function toDeepgramKeyterms(terms: readonly string[]): string[] {
  return prepare(terms, 100);
}

/** AssemblyAI streaming `keyterms_prompt`: at most 100 entries of at most 50 characters (longer terms are dropped, not truncated). */
export function toAssemblyAiKeytermsPrompt(terms: readonly string[]): string[] {
  return prepare(terms, 100, 50);
}

/** Azure Speech `PhraseListGrammar.addPhrase` entries. */
export function toAzurePhraseList(terms: readonly string[]): string[] {
  return prepare(terms, 100);
}

/**
 * Speechmatics `additional_vocab` entries. `sounds_like` is only set when a caller supplies phonetic hints by
 * extending the result; plain terms are sent as `content`.
 */
export function toSpeechmaticsAdditionalVocab(terms: readonly string[]): { content: string; sounds_like?: string[] }[] {
  return prepare(terms, 100).map((content) => ({ content }));
}

const OPENAI_PROMPT_MAX_CHARS = 800;

const PROMPT_TEMPLATES: Record<string, { lead: string; and: string }> = {
  en: { lead: 'Names and terms that may appear in the conversation: ', and: ' and ' },
  de: { lead: 'Namen und Begriffe, die im Gespräch vorkommen können: ', and: ' und ' },
};

/**
 * Prompt for OpenAI transcription models: a short sentence listing the terms ("Names and terms that may appear
 * in the conversation: Anna, Ben and Kubernetes."). German and English get a localised lead-in and connector;
 * other languages get the bare comma-separated list, which keeps the prompt language-neutral. At most 800
 * characters — trailing terms that do not fit are omitted. Empty input yields `''`.
 */
export function toOpenAiPrompt(terms: readonly string[], language: string): string {
  const list = prepare(terms, MAX_VOCABULARY_TERMS);
  if (list.length === 0) return '';
  const tpl = PROMPT_TEMPLATES[language.toLowerCase().split(/[-_]/)[0] ?? ''];
  const lead = tpl?.lead ?? '';
  const join = (items: string[]): string => {
    if (!tpl || items.length === 1) return items.join(', ');
    return `${items.slice(0, -1).join(', ')}${tpl.and}${items[items.length - 1]}`;
  };
  let n = list.length;
  let prompt = `${lead}${join(list.slice(0, n))}.`;
  while (n > 1 && [...prompt].length > OPENAI_PROMPT_MAX_CHARS) {
    n--;
    prompt = `${lead}${join(list.slice(0, n))}.`;
  }
  const chars = [...prompt];
  // a single term longer than the budget: hard-cut (still ends with a period)
  return chars.length > OPENAI_PROMPT_MAX_CHARS ? `${chars.slice(0, OPENAI_PROMPT_MAX_CHARS - 1).join('')}.` : prompt;
}
