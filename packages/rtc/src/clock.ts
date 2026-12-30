import type { AudioSourceHandle } from '@dc/audio';

/**
 * Epoch ms at which sample 0 of the handle was captured, as seen by this device (guest audio: when it reached the
 * host; the per-pair network skew on top of that is learned from the envelopes, see `EnvelopeBank.lag`).
 */
export function sourceOriginMs(handle: AudioSourceHandle, now = Date.now()): number {
  const cursor = handle.ring?.writeCursor?.() ?? 0;
  return now - cursor / 16;
}
