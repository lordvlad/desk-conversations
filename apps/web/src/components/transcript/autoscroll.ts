import type { AutoScrollMode } from '@dc/core';

/** Distance from the bottom (px) that still counts as "at the live edge". */
export const NEAR_BOTTOM_PX = 64;

export type ScrollMetrics = { scrollTop: number; scrollHeight: number; clientHeight: number };

export function isNearBottom(el: ScrollMetrics, threshold: number = NEAR_BOTTOM_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

/**
 * Follow/pause state of the live transcript.
 *  - `following`: the view is pinned to the newest text.
 *  - `unread`: bubbles that arrived while paused (shown on the "Jump to live" chip).
 */
export type FollowState = { following: boolean; unread: number };

export const initialFollowState: FollowState = { following: true, unread: 0 };

export type FollowEvent =
  /** a scroll event: `movedUp` = scrollTop decreased (only the user does that, we only ever scroll down) */
  | { type: 'scroll'; nearBottom: boolean; movedUp: boolean }
  /** new segments appeared in the timeline */
  | { type: 'items'; count: number }
  /** "Jump to live" */
  | { type: 'jump' }
  /** transcript was cleared / replaced */
  | { type: 'reset' };

/**
 * `always` pins on every update and ignores scrolling. `pause-on-scroll` pauses when the user scrolls up away from
 * the bottom and resumes when they reach the bottom again or press "Jump to live". Returns the same object when
 * nothing changes (cheap `setState` bail-out).
 */
export function followReducer(state: FollowState, event: FollowEvent, mode: AutoScrollMode): FollowState {
  if (mode === 'always') return state === initialFollowState ? state : initialFollowState;
  switch (event.type) {
    case 'scroll': {
      if (event.nearBottom) return state.following && state.unread === 0 ? state : initialFollowState;
      if (event.movedUp && state.following) return { following: false, unread: 0 };
      return state;
    }
    case 'items':
      return state.following || event.count <= 0 ? state : { following: false, unread: state.unread + event.count };
    case 'jump':
    case 'reset':
      return state === initialFollowState ? state : initialFollowState;
  }
}
