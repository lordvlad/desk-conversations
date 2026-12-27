import type { Segment } from '@dc/core';

type TimelineState = {
  timeline: readonly { kind: string; id: string }[];
  segments: Readonly<Record<string, Segment | undefined>>;
};

/**
 * "This and following until the speaker changes" (§5.4): the clicked segment plus every following *final* segment of
 * the same source up to the first one whose current speaker differs from the clicked segment's. Segments of other
 * sources are skipped (they interleave in the timeline), unknown speakers (`undefined`) count as one speaker.
 */
export function followingIds(state: TimelineState, segmentId: string): string[] {
  const origin = state.segments[segmentId];
  if (!origin) return [];
  const start = state.timeline.findIndex((r) => r.kind === 'segment' && r.id === segmentId);
  const ids = [segmentId];
  if (start < 0) return ids;
  for (let i = start + 1; i < state.timeline.length; i++) {
    const ref = state.timeline[i]!;
    if (ref.kind !== 'segment') continue;
    const seg = state.segments[ref.id];
    if (!seg || seg.sourceId !== origin.sourceId || !seg.final) continue;
    if (seg.speakerId !== origin.speakerId) break;
    ids.push(seg.id);
  }
  return ids;
}
