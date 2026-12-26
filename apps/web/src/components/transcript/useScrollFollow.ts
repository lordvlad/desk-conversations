import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AutoScrollMode } from '@dc/core';
import type { TranscriptStore } from '@dc/store';
import { followReducer, initialFollowState, isNearBottom, type FollowEvent, type FollowState } from './autoscroll';

const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How long after "Jump to live" growing content keeps retargeting the smooth scroll instead of snapping. */
const SMOOTH_WINDOW_MS = 700;

export type ScrollFollow = FollowState & { jump(): void };

/**
 * Keeps the transcript pinned to the newest text and implements the "pause when scrolled up" policy.
 * No React state is touched per update: content growth is observed with a ResizeObserver and scrolls the
 * container imperatively; state changes only when the follow/pause state (or the unread counter) changes.
 */
export function useScrollFollow(opts: {
  enabled: boolean;
  mode: AutoScrollMode;
  scrollerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  store: TranscriptStore;
}): ScrollFollow {
  const { enabled, mode, scrollerRef, contentRef, store } = opts;
  const [state, setState] = useState<FollowState>(initialFollowState);
  const stateRef = useRef<FollowState>(initialFollowState);
  const modeRef = useRef(mode);
  const smoothUntil = useRef(0);
  const touching = useRef(false);

  const send = useCallback((event: FollowEvent) => {
    const next = followReducer(stateRef.current, event, modeRef.current);
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const pin = useCallback(
    (smooth: boolean) => {
      const el = scrollerRef.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'instant' });
    },
    [scrollerRef],
  );

  useLayoutEffect(() => {
    modeRef.current = mode;
    if (mode === 'always') send({ type: 'reset' });
  }, [mode, send]);

  useLayoutEffect(() => {
    if (!enabled) return;
    pin(false);
    const el = scrollerRef.current;
    const content = contentRef.current;
    if (!el) return;
    let lastTop = el.scrollTop;

    const onScroll = () => {
      const top = el.scrollTop;
      const movedUp = top < lastTop - 1;
      lastTop = top;
      send({ type: 'scroll', nearBottom: isNearBottom(el), movedUp });
    };
    const followIfNeeded = () => {
      if (!stateRef.current.following) return;
      // while a finger is on the screen the user is steering; re-pin when it lifts
      if (touching.current && modeRef.current !== 'always') return;
      pin(performance.now() < smoothUntil.current);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') touching.current = true;
    };
    const onPointerEnd = () => {
      if (!touching.current) return;
      touching.current = false;
      followIfNeeded();
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onPointerEnd, { passive: true });
    const ro = new ResizeObserver(followIfNeeded);
    ro.observe(el);
    if (content) ro.observe(content);

    let seen = store.getState().timeline.length;
    const unsub = store.subscribe((s) => {
      const len = s.timeline.length;
      if (len < seen) {
        send({ type: 'reset' });
        pin(false);
      } else if (len > seen) {
        let added = 0;
        for (let i = seen; i < len; i++) if (s.timeline[i]!.kind === 'segment') added++;
        send({ type: 'items', count: added });
      }
      seen = len;
    });

    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      ro.disconnect();
      unsub();
    };
  }, [enabled, scrollerRef, contentRef, store, pin, send]);

  const jump = useCallback(() => {
    send({ type: 'jump' });
    smoothUntil.current = performance.now() + SMOOTH_WINDOW_MS;
    pin(true);
  }, [pin, send]);

  return { ...state, jump };
}
