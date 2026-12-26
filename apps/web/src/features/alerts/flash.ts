import type { FlashMode } from './config';

/** WCAG 2.3.1 "three flashes or below threshold": we stay at or under 3 Hz, and flashes are soft fades (see alerts.css). */
export const MAX_FLASH_HZ = 3;

export type FlashPlan =
  /** pulsing colour layer: `pulses` fades, one every `periodMs` */
  | { kind: 'flash'; pulses: number; periodMs: number; durationMs: number }
  /** no animation: a steady coloured frame (reduced motion / photosensitivity) */
  | { kind: 'steady'; durationMs: number };

const FLASH_PULSES = 3;
/** 2 Hz — comfortably below the 3 Hz limit */
const FLASH_PERIOD_MS = 500;
const STEADY_MS = 3000;

export function planFlash(mode: FlashMode, prefersReducedMotion: boolean): FlashPlan {
  if (mode === 'steady' || (mode === 'auto' && prefersReducedMotion)) return { kind: 'steady', durationMs: STEADY_MS };
  return { kind: 'flash', pulses: FLASH_PULSES, periodMs: FLASH_PERIOD_MS, durationMs: FLASH_PULSES * FLASH_PERIOD_MS };
}

export const flashRateHz = (plan: FlashPlan): number => (plan.kind === 'flash' ? 1000 / plan.periodMs : 0);

/** Vibration patterns (ms on/off/on…). */
export const VIBRATE_NAME = [200, 100, 200];
export const VIBRATE_URGENT = [400, 150, 400, 150, 400];

/** Minimum time between two flashes of any kind, so overlapping alerts can never exceed the flash-rate limit. */
export const MIN_FLASH_GAP_MS = 1500;
