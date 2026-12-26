import type { Session } from '@dc/core';
import type { SessionListItem } from '@dc/store';
import { sessionDurationMs } from '../../lib/format';

/** Wait after the last keystroke before the (scanning) full-text search runs. */
export const SEARCH_DEBOUNCE_MS = 300;

/** Trimmed query with inner whitespace collapsed; `''` = no search (plain list). */
export function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export type HistoryRow = {
  id: string;
  session: Session;
  durationMs: number | undefined;
  participantCount: number;
  /** stored captions (undefined while counts are still loading) */
  segmentCount: number | undefined;
  /** captions matching the active search (undefined without a query) */
  matchCount: number | undefined;
};

/** Combines the list result with per-session caption counts into display rows. */
export function toHistoryRows(items: readonly SessionListItem[], counts: Readonly<Record<string, number>>): HistoryRow[] {
  return items.map(({ session, matchCount }) => ({
    id: session.id,
    session,
    durationMs: sessionDurationMs(session),
    participantCount: session.participantIds.length,
    segmentCount: counts[session.id],
    matchCount,
  }));
}

/**
 * Guard for async results that may arrive out of order (a slow search finishing after a newer one):
 * `const token = guard.next(); … if (guard.isLatest(token)) apply(result)`.
 */
export function createLatestGuard() {
  let latest = 0;
  return {
    next: () => ++latest,
    isLatest: (token: number) => token === latest,
    /** invalidates everything in flight (unmount) */
    cancel: () => void ++latest,
  };
}

/** The trimmed new title when a rename should be saved: non-empty and different from the current one. */
export function renamedTitle(draft: string, current: string): string | undefined {
  const next = draft.replace(/\s+/g, ' ').trim();
  return next && next !== current ? next : undefined;
}
