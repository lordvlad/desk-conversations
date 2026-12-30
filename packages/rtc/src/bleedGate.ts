import type { AudioSourceHandle, PcmConsumer } from '@dc/audio';
import type { EnvelopeBank } from './envelope';
import type { DedupStrength } from './dedup';

/**
 * Audio gating before the engine: while another source is clearly louder AND its envelope moves with ours
 * (we are hearing the same voice, just quieter), the engine of this source is fed digital silence. Genuine
 * overlapping speech has an independent envelope, so the gate stays open for it. Engines that read the microphone
 * track themselves (Web Speech) cannot be gated; they are covered by the text-level filter.
 */

export type BleedGateOptions = {
  /** the bank may not exist yet (no room open): the gate then stays open */
  bank: () => EnvelopeBank | undefined;
  strength: () => DedupStrength;
  /** epoch ms at which sample 0 of the handle was captured */
  originMs: number;
  /** keep the gate closed this long after the condition ends (word tails) */
  hangoverMs?: number;
  onChange?: (closed: boolean) => void;
};

const FRAME_SAMPLES_MS = 1 / 16;
/** how much louder (linear) another source must be, per strength */
const RATIO = { normal: 2, strict: 1.4 } as const;

export type BleedGate = {
  handle: AudioSourceHandle;
  /** milliseconds of audio replaced by silence so far */
  mutedMs(): number;
};

export function gateSource(handle: AudioSourceHandle, o: BleedGateOptions): BleedGate {
  const hangover = o.hangoverMs ?? 250;
  let closedUntil = 0;
  let closed = false;
  let muted = 0;
  let silence = new Float32Array(0);
  let lastCheck = -Infinity;

  const shouldClose = (tMs: number): boolean => {
    const s = o.strength();
    const bank = o.bank();
    if (s === 'off' || !bank) return false;
    const ratio = RATIO[s];
    const own = bank.peak(handle.id, tMs - 300, tMs);
    const win0 = tMs - 1200;
    for (const other of bank.sources()) {
      if (other === handle.id) continue;
      const theirs = bank.peak(other, tMs - 300, tMs);
      if (theirs < 0.01 || theirs < own * ratio) continue;
      const ac = bank.compare(handle.id, other, win0, tMs, 500);
      // need history to claim "same voice"; a fresh start of bleed leaks through to the text filter instead
      if (ac.voiced >= 6 && ac.corr >= (s === 'strict' ? 0.45 : 0.6) && ac.shareB - ac.shareA >= 0.4) return true;
    }
    return false;
  };

  const wrapped: AudioSourceHandle = new Proxy(handle, {
    get(target, prop) {
      if (prop === 'subscribe') {
        return (consumer: PcmConsumer) =>
          target.subscribe((frame, startSample) => {
            const tMs = o.originMs + startSample * FRAME_SAMPLES_MS;
            // the correlation is evaluated at most every 60 ms of audio
            if (tMs - lastCheck >= 60) {
              lastCheck = tMs;
              if (shouldClose(tMs)) closedUntil = tMs + hangover;
            }
            const nowClosed = tMs < closedUntil;
            if (nowClosed !== closed) {
              closed = nowClosed;
              o.onChange?.(closed);
            }
            if (!nowClosed) return consumer(frame, startSample);
            muted += frame.length / 16;
            if (silence.length !== frame.length) silence = new Float32Array(frame.length);
            consumer(silence, startSample);
          });
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { handle: wrapped, mutedMs: () => muted };
}
