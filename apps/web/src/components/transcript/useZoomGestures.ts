import { useEffect, type RefObject } from 'react';
import { settingsStore, APPEARANCE_LIMITS } from '@dc/store';
import { pinchDistance, pinchScale, scaleSize, wheelScale, type Point } from './zoom';

type ZoomKey = 'fontSize' | 'bigCaptionSize';

const CSS_VAR: Record<ZoomKey, string> = { fontSize: '--dc-font-size', bigCaptionSize: '--dc-big-size' };
/** The wheel gesture commits (persists) when it has been idle this long. */
const WHEEL_IDLE_MS = 250;

/**
 * Two-finger pinch (touch) and Ctrl+wheel / trackpad pinch (desktop) scale the transcript text size
 * (§7.3: 14–120 px; the big-caption size in big mode). During the gesture the CSS variable is updated at most once per
 * animation frame; the value is persisted through the settings store when the gesture ends.
 */
export function useZoomGestures(rootRef: RefObject<HTMLElement | null>, enabled: boolean, key: ZoomKey): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const range = APPEARANCE_LIMITS[key];
    const cssVar = CSS_VAR[key];
    const current = () => settingsStore.getState().appearance[key];
    const setVar = (size: number) => document.documentElement.style.setProperty(cssVar, `${size}px`);

    let raf = 0;
    let preview: number | undefined;
    const schedule = (size: number) => {
      preview = size;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (preview !== undefined) setVar(preview);
      });
    };
    const commit = (size: number) => {
      cancelAnimationFrame(raf);
      raf = 0;
      preview = undefined;
      if (size === current()) setVar(size);
      else settingsStore.getState().setAppearance(key === 'fontSize' ? { fontSize: size } : { bigCaptionSize: size });
    };

    // ── pinch ──
    const pointers = new Map<number, Point>();
    let startDistance = 0;
    let startSize = 0;
    let pinched: number | undefined;
    const distance = () => {
      const [a, b] = [...pointers.values()];
      return a && b ? pinchDistance(a, b) : 0;
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        startDistance = distance();
        startSize = current();
        pinched = undefined;
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size !== 2) return;
      pinched = scaleSize(startSize, pinchScale(startDistance, distance()), range);
      schedule(pinched);
    };
    const onUp = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size < 2 && pinched !== undefined) {
        commit(pinched);
        pinched = undefined;
      }
    };

    // ── Ctrl+wheel (also what trackpad pinch produces in desktop browsers) ──
    let wheelSize: number | undefined;
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      wheelSize = Math.min(range.max, Math.max(range.min, (wheelSize ?? current()) * wheelScale(e.deltaY, e.deltaMode)));
      schedule(Math.round(wheelSize));
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        const size = Math.round(wheelSize ?? current());
        wheelSize = undefined;
        commit(size);
      }, WHEEL_IDLE_MS);
    };

    root.addEventListener('pointerdown', onDown, { passive: true });
    root.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      root.removeEventListener('wheel', onWheel);
      clearTimeout(wheelTimer);
      // flush an interrupted gesture so the preview value and the persisted setting never disagree
      const pending = wheelSize ?? pinched;
      commit(pending === undefined ? current() : Math.round(pending));
    };
  }, [rootRef, enabled, key]);
}
