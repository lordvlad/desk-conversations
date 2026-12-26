import type { Word } from '@dc/core';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `ms` since session start → `m:ss`, or `h:mm:ss` from one hour on. Negative / non-finite input is `0:00`. */
export function formatTimestamp(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/** ISO-8601 duration for `<time dateTime>`: `PT1H2M3S`. */
export function isoDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s || (!h && !m) ? `${s}S` : ''}`;
}

/** Words below this engine confidence get the wavy underline (when enabled). */
export const LOW_CONFIDENCE = 0.6;

export type TextPart = { text: string; low: boolean };

/**
 * Splits `text` into plain and low-confidence parts using the per-word confidences of a final result.
 * Returns `undefined` when there is nothing to mark, or when the words cannot be located in the text in order
 * (manually edited text, engines that normalise differently): the caller then renders the text unmarked.
 */
export function splitLowConfidence(
  text: string,
  words: readonly Word[] | undefined,
  threshold: number = LOW_CONFIDENCE,
): TextPart[] | undefined {
  if (!words || !words.some((w) => w.confidence !== undefined && w.confidence < threshold)) return undefined;
  const parts: TextPart[] = [];
  const push = (part: string, low: boolean) => {
    if (part === '') return;
    const last = parts[parts.length - 1];
    if (last && last.low === low) last.text += part;
    else parts.push({ text: part, low });
  };
  let cursor = 0;
  for (const w of words) {
    const needle = w.text.trim();
    if (needle === '') continue;
    const at = text.indexOf(needle, cursor);
    if (at < 0) return undefined;
    push(text.slice(cursor, at), false);
    push(needle, w.confidence !== undefined && w.confidence < threshold);
    cursor = at + needle.length;
  }
  push(text.slice(cursor), false);
  // a run of low-confidence words reads as one underlined phrase: absorb whitespace-only gaps between them
  for (let i = parts.length - 2; i >= 1; i--) {
    const gap = parts[i]!;
    if (gap.low || gap.text.trim() !== '' || !parts[i - 1]!.low || !parts[i + 1]!.low) continue;
    parts[i - 1]!.text += gap.text + parts[i + 1]!.text;
    parts.splice(i, 2);
  }
  return parts;
}
