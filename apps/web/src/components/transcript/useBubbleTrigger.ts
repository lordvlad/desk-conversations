import { useEffect, useRef, type RefObject } from 'react';

/** Where and for which segment the bubble menu should open. */
export type BubbleMenuRequest = {
  segmentId: string;
  /** viewport coordinates of the anchor */
  x: number;
  y: number;
  /** the bubble element, to restore keyboard focus to after the menu closes (keyboard opens only) */
  restoreFocus?: HTMLElement;
};

export const LONG_PRESS_MS = 500;
/** Finger travel (px) that turns a press into a scroll/drag and cancels the long-press. */
export const LONG_PRESS_SLOP = 10;

const BUBBLE = '[data-seg-id]';

/**
 * One set of delegated listeners for all bubbles (no per-bubble handlers):
 *  - long-press (500 ms, touch/pen via pointer events) and right-click / `contextmenu` open the menu,
 *  - keyboard: Enter / Menu key / Shift+F10 on a focused bubble opens it, ArrowUp/Down move between bubbles,
 *    Enter on the transcript container focuses the newest bubble, Escape returns to the container.
 */
export function useBubbleTrigger(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  onOpen: (request: BubbleMenuRequest) => void,
): void {
  const openRef = useRef(onOpen);
  openRef.current = onOpen;

  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let press: { id: string; x: number; y: number; pointerId: number } | undefined;
    const cancel = () => {
      clearTimeout(timer);
      press = undefined;
    };
    const segmentOf = (target: EventTarget | null): HTMLElement | null =>
      target instanceof Element ? target.closest<HTMLElement>(BUBBLE) : null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      // a second finger means pinch, not press
      if (press) return cancel();
      const el = segmentOf(e.target);
      const id = el?.dataset.segId;
      if (!id) return;
      press = { id, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      timer = setTimeout(() => {
        const p = press;
        press = undefined;
        // offset so the menu does not open directly under the finger
        if (p) openRef.current({ segmentId: p.id, x: p.x, y: p.y + 12 });
      }, LONG_PRESS_MS);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.pointerId) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP) cancel();
    };
    const onPointerEnd = (e: PointerEvent) => {
      if (press && e.pointerId === press.pointerId) cancel();
    };
    const onContextMenu = (e: MouseEvent) => {
      const id = segmentOf(e.target)?.dataset.segId;
      if (!id) return;
      e.preventDefault();
      cancel();
      openRef.current({ segmentId: id, x: e.clientX, y: e.clientY });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const container = root.querySelector<HTMLElement>('[data-dc-scroller]');
      const bubble = segmentOf(e.target);
      if (!bubble) {
        if (e.target === container && e.key === 'Enter') {
          const all = root.querySelectorAll<HTMLElement>(BUBBLE);
          const newest = all[all.length - 1];
          if (newest) {
            e.preventDefault();
            newest.focus();
          }
        }
        return;
      }
      if (e.target !== bubble) return;
      const id = bubble.dataset.segId;
      if (!id) return;
      if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        const r = bubble.getBoundingClientRect();
        openRef.current({
          segmentId: id,
          x: Math.min(r.left + 24, window.innerWidth - 16),
          y: Math.min(r.bottom, window.innerHeight - 16),
          restoreFocus: bubble,
        });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = Array.from(root.querySelectorAll<HTMLElement>(BUBBLE));
        const next = all[all.indexOf(bubble) + (e.key === 'ArrowDown' ? 1 : -1)];
        if (next) {
          e.preventDefault();
          next.focus();
        }
      } else if (e.key === 'Escape') {
        container?.focus();
      }
    };

    root.addEventListener('pointerdown', onPointerDown, { passive: true });
    root.addEventListener('pointermove', onPointerMove, { passive: true });
    root.addEventListener('pointerup', onPointerEnd, { passive: true });
    root.addEventListener('pointercancel', onPointerEnd, { passive: true });
    root.addEventListener('scroll', cancel, { capture: true, passive: true });
    root.addEventListener('contextmenu', onContextMenu);
    root.addEventListener('keydown', onKeyDown);
    return () => {
      cancel();
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerEnd);
      root.removeEventListener('pointercancel', onPointerEnd);
      root.removeEventListener('scroll', cancel, { capture: true });
      root.removeEventListener('contextmenu', onContextMenu);
      root.removeEventListener('keydown', onKeyDown);
    };
  }, [rootRef, enabled]);
}
