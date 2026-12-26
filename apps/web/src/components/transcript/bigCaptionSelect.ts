import { continuesTurn, type SegmentLike } from './turns';

export type CaptionSeg = SegmentLike & { final: boolean };

export type BigCaptionSelection = {
  speakerId: string | undefined;
  text: string;
  /** the newest shown segment is still an interim hypothesis */
  interim: boolean;
};

/** Upper bound of text handed to the DOM; CSS clips to the last 1–3 lines anyway. */
export const BIG_CAPTION_MAX_CHARS = 600;

/**
 * What the big-caption screen shows: the text of the *current turn* (newest speaker, consecutive segments), and the
 * screen is never empty:
 *  - with `hideInterim`, interim segments are skipped; if that leaves nothing in the whole transcript the interim
 *    text is shown after all.
 * `at(i)` returns the segment at timeline index `i` (`undefined` for sound events), so callers needn't copy the
 * timeline.
 */
export function selectBigCaption(
  count: number,
  at: (index: number) => CaptionSeg | undefined,
  opts: { hideInterim: boolean },
): BigCaptionSelection | undefined {
  const find = (skipInterim: boolean): number => {
    for (let i = count - 1; i >= 0; i--) {
      const s = at(i);
      if (!s || s.text.trim() === '') continue;
      if (skipInterim && !s.final) continue;
      return i;
    }
    return -1;
  };
  let skipInterim = opts.hideInterim;
  let anchor = find(skipInterim);
  if (anchor < 0 && skipInterim) {
    skipInterim = false;
    anchor = find(false);
  }
  if (anchor < 0) return undefined;
  const last = at(anchor)!;
  const texts = [last.text.trim()];
  let chars = texts[0]!.length;
  let next: CaptionSeg = last;
  for (let i = anchor - 1; i >= 0 && chars < BIG_CAPTION_MAX_CHARS; i--) {
    const s = at(i);
    if (!s || s.text.trim() === '' || (skipInterim && !s.final)) continue;
    if (!continuesTurn(s, next)) break;
    const text = s.text.trim();
    texts.unshift(text);
    chars += text.length + 1;
    next = s;
  }
  return { speakerId: last.speakerId, text: texts.join(' '), interim: !last.final };
}
