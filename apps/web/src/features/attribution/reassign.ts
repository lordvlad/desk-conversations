import type { TranscriptStore } from '@dc/store';
import { getSpeakerRuntime, type ReassignScope } from '../speakers/api';
import { followingIds } from './scope';

/**
 * Manual reassignment (§5.4). With a speaker runtime the correction goes through it (it updates the transcript with a
 * `manual` attribution, teaches the fusion engine and informs the retrain monitor); without one — no session, history,
 * guests, or "unknown" as the target — the transcript is patched directly. Returns the affected segment ids.
 */
export function reassignSegments(store: TranscriptStore, segmentId: string, speakerId: string | undefined, scope: ReassignScope): string[] {
  const runtime = getSpeakerRuntime();
  if (runtime && speakerId !== undefined) {
    const ids = runtime.reassign(segmentId, speakerId, scope);
    if (ids.length > 0) return ids;
  }
  const ids = scope === 'following' ? followingIds(store.getState(), segmentId) : [segmentId];
  if (ids.length === 0) return [];
  store.getState().reattribute(
    ids,
    speakerId,
    'manual',
    speakerId ? { candidates: [{ speakerId, p: 1, evidence: { windows: 0 } }], p1: 1, margin: 1 } : { candidates: [], p1: 1, margin: 1 },
  );
  return ids;
}
