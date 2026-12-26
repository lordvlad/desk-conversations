/**
 * Turn grouping for the transcript (DESIGN §7.2): consecutive segments by the same speaker within
 * `TURN_GAP_MS` of each other form one *turn* (name label once, consecutive bubbles). A sound event always ends
 * the turn. Unknown speakers (`speakerId === undefined`) are one pseudo-speaker.
 *
 * Pure and store-agnostic. `TurnLayoutBuilder` caches the result between store updates so a text update of the
 * live segment (the common case, many per second) costs one identity comparison per segment and yields the *same*
 * layout object, i.e. no React work for the list.
 */

export const TURN_GAP_MS = 5000;
/** A very long monologue is split into chunks (the next chunk has `continued: true`, no label) so lists stay chunked. */
export const MAX_TURN_SEGMENTS = 24;

export type TurnSeg = { speakerId?: string | undefined; t0: number; t1: number };
export type SegmentLike = TurnSeg & { text: string };
export type TimelineRefLike = { kind: 'segment' | 'sound'; id: string };

export type TurnEntry = {
  kind: 'turn';
  /** id of the first segment: stable while the turn grows */
  key: string;
  speakerId: string | undefined;
  ids: readonly string[];
  /** continuation chunk of a split monologue: same speaker, no label */
  continued: boolean;
};
export type SoundEntry = { kind: 'sound'; key: string; id: string };
export type LayoutEntry = TurnEntry | SoundEntry;
export type TurnLayout = { entries: readonly LayoutEntry[] };

/** True when `cur` continues the turn that `prev` belongs to. */
export function continuesTurn(prev: TurnSeg, cur: TurnSeg, gapMs: number = TURN_GAP_MS): boolean {
  return prev.speakerId === cur.speakerId && cur.t0 - Math.max(prev.t1, prev.t0) <= gapMs;
}

const hasText = (s: SegmentLike) => s.text.trim() !== '';

/** Reference implementation without caching: groups the timeline into entries. Segments without text are skipped. */
export function buildLayoutEntries(
  timeline: readonly TimelineRefLike[],
  segments: Readonly<Record<string, SegmentLike | undefined>>,
): LayoutEntry[] {
  const entries: LayoutEntry[] = [];
  let open: { ids: string[]; last: SegmentLike; entry: TurnEntry } | undefined;
  for (const ref of timeline) {
    if (ref.kind === 'sound') {
      entries.push({ kind: 'sound', key: `sound:${ref.id}`, id: ref.id });
      open = undefined;
      continue;
    }
    const seg = segments[ref.id];
    if (!seg || !hasText(seg)) continue;
    const joins = open !== undefined && continuesTurn(open.last, seg);
    if (open && joins && open.ids.length < MAX_TURN_SEGMENTS) {
      open.ids.push(ref.id);
      open.last = seg;
      continue;
    }
    const ids = [ref.id];
    const entry: TurnEntry = { kind: 'turn', key: ref.id, speakerId: seg.speakerId, ids, continued: joins };
    entries.push(entry);
    open = { ids, last: seg, entry };
  }
  return entries;
}

function sameEntry(a: LayoutEntry, b: LayoutEntry): boolean {
  if (a.kind === 'sound' || b.kind === 'sound') return a.kind === b.kind && a.key === b.key;
  if (a.key !== b.key || a.speakerId !== b.speakerId || a.continued !== b.continued || a.ids.length !== b.ids.length)
    return false;
  for (let i = 0; i < a.ids.length; i++) if (a.ids[i] !== b.ids[i]) return false;
  return true;
}

/** Re-uses unchanged entry objects from `prev` (stable identities → memoised children skip rendering). */
export function reconcileLayout(prev: TurnLayout, next: LayoutEntry[]): TurnLayout {
  const byKey = new Map<string, LayoutEntry>();
  for (const e of prev.entries) byKey.set(e.key, e);
  let identical = prev.entries.length === next.length;
  for (let i = 0; i < next.length; i++) {
    const old = byKey.get(next[i]!.key);
    if (old && sameEntry(old, next[i]!)) next[i] = old;
    if (identical && prev.entries[i] !== next[i]) identical = false;
  }
  return identical ? prev : { entries: next };
}

type Sig = { seg: SegmentLike | undefined; speakerId: string | undefined; t0: number; t1: number; text: boolean };

export class TurnLayoutBuilder {
  private layout: TurnLayout = { entries: [] };
  private timeline: readonly TimelineRefLike[] | undefined;
  private sigs: Sig[] = [];
  private lastSegIndex = -1;

  /**
   * Returns the layout for the given store data. The returned object is identical to the previous result when the
   * grouping did not change (text updates, confidence updates, …).
   */
  update(timeline: readonly TimelineRefLike[], segments: Readonly<Record<string, SegmentLike | undefined>>): TurnLayout {
    if (timeline === this.timeline && this.unchanged(timeline, segments)) return this.layout;
    this.timeline = timeline;
    this.sigs = new Array<Sig>(timeline.length);
    this.lastSegIndex = -1;
    for (let i = 0; i < timeline.length; i++) {
      const ref = timeline[i]!;
      if (ref.kind !== 'segment') continue;
      this.lastSegIndex = i;
      const seg = segments[ref.id];
      this.sigs[i] = {
        seg,
        speakerId: seg?.speakerId,
        t0: seg?.t0 ?? 0,
        t1: seg?.t1 ?? 0,
        text: seg ? hasText(seg) : false,
      };
    }
    this.layout = reconcileLayout(this.layout, buildLayoutEntries(timeline, segments));
    return this.layout;
  }

  private unchanged(timeline: readonly TimelineRefLike[], segments: Readonly<Record<string, SegmentLike | undefined>>): boolean {
    for (let i = 0; i < timeline.length; i++) {
      const ref = timeline[i]!;
      if (ref.kind !== 'segment') continue;
      const seg = segments[ref.id];
      const sig = this.sigs[i]!;
      if (seg === sig.seg) continue;
      if (!seg || !sig.seg) return false;
      // only the *next* segment depends on `t1`, so the newest segment's t1 (updated on every interim) is ignored
      if (
        seg.speakerId !== sig.speakerId ||
        seg.t0 !== sig.t0 ||
        (i !== this.lastSegIndex && seg.t1 !== sig.t1) ||
        hasText(seg) !== sig.text
      )
        return false;
      sig.seg = seg;
      sig.t1 = seg.t1;
    }
    return true;
  }
}
