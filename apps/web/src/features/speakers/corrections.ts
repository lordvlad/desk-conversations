import type { Segment } from '@dc/core';

type TimelineRef = { kind: 'segment' | 'sound'; id: string };

/**
 * "This and following until speaker change" (§5.4): the clicked segment plus every following segment (timeline order)
 * whose *current* speaker equals the clicked segment's current speaker; the run ends at the first segment of somebody
 * else. Sound events are skipped (they do not change the speaker). Unknown (`undefined`) is a speaker value too.
 */
export function followingRun(
  timeline: readonly TimelineRef[],
  segments: Readonly<Record<string, Pick<Segment, 'speakerId'> | undefined>>,
  segmentId: string,
): string[] {
  const start = timeline.findIndex((r) => r.kind === 'segment' && r.id === segmentId);
  const first = segments[segmentId];
  if (start < 0 || !first) return first ? [segmentId] : [];
  const out: string[] = [segmentId];
  for (let i = start + 1; i < timeline.length; i++) {
    const ref = timeline[i]!;
    if (ref.kind !== 'segment') continue;
    const seg = segments[ref.id];
    if (!seg) continue;
    if (seg.speakerId !== first.speakerId) break;
    out.push(ref.id);
  }
  return out;
}
