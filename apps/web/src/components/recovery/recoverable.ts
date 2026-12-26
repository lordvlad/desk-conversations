import type { Segment } from '@dc/core';

/** Captions of a recovered session that exports and history would actually contain (final, non-empty text). */
export function countRecoverableSegments(segments: readonly Pick<Segment, 'final' | 'text'>[]): number {
  let count = 0;
  for (const s of segments) if (s.final && s.text.trim()) count++;
  return count;
}

/**
 * Splits recovered sessions into ones worth offering to the user and ones that hold no caption at all
 * (the app died right after "Start"); the latter are discarded silently.
 */
export function partitionRecoverable<T extends { session: { id: string }; segments: readonly Pick<Segment, 'final' | 'text'>[] }>(
  items: readonly T[],
): { offer: T[]; empty: T[] } {
  const offer: T[] = [];
  const empty: T[] = [];
  for (const item of items) (countRecoverableSegments(item.segments) > 0 ? offer : empty).push(item);
  return { offer, empty };
}
