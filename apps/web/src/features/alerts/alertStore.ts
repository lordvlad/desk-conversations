import { createStore } from 'zustand/vanilla';
import { platform } from '@dc/platform';
import { getFlashConfig } from './config';
import { MIN_FLASH_GAP_MS, planFlash, type FlashPlan } from './flash';

export type ActiveAlert = {
  /** increments per alert so the overlay restarts its animation */
  seq: number;
  kind: 'name' | 'sound';
  /** text announced to screen readers and shown on the frame, e.g. "Anna, you were called" / "Alarm" */
  label: string;
  color: string;
  plan: FlashPlan;
};

export type AlertState = { current?: ActiveAlert };

export const alertStore = createStore<AlertState>(() => ({}));

let seq = 0;
let clearTimer: ReturnType<typeof setTimeout> | undefined;
let lastFlashAt = Number.NEGATIVE_INFINITY;

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export type TriggerOptions = {
  kind: ActiveAlert['kind'];
  label: string;
  flash: boolean;
  vibrate: readonly number[] | false;
};

/**
 * Fires an alert: coloured full-screen frame (never faster than 3 Hz, steady frame under reduced motion; two alerts
 * closer than MIN_FLASH_GAP_MS share one flash) and a vibration through the platform haptics. The overlay announces `label`.
 */
export function triggerAlert(o: TriggerOptions): void {
  const now = Date.now();
  if (o.vibrate && platform.haptics.supported) platform.haptics.vibrate([...o.vibrate]);
  if (!o.flash) return;
  const gap = now - lastFlashAt;
  if (gap < MIN_FLASH_GAP_MS) {
    // update the label of the running flash without restarting its animation
    const cur = alertStore.getState().current;
    if (cur) alertStore.setState({ current: { ...cur, label: o.label } });
    return;
  }
  lastFlashAt = now;
  const cfg = getFlashConfig();
  const plan = planFlash(cfg.mode, prefersReducedMotion());
  alertStore.setState({ current: { seq: ++seq, kind: o.kind, label: o.label, color: cfg.color, plan } });
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => alertStore.setState({ current: undefined }), plan.durationMs + 250);
}

export function dismissAlert(): void {
  if (clearTimer) clearTimeout(clearTimer);
  alertStore.setState({ current: undefined });
}

/** Test/preview helper: forget the flash rate limiter. */
export function resetFlashLimiter(): void {
  lastFlashAt = Number.NEGATIVE_INFINITY;
}
