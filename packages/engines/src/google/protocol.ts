/**
 * Result mapping shared by both Google transports: the relay's `/proxy/google` WebSocket (`{"type":"result",…}`
 * frames) and the native `GoogleStt` Capacitor plugin (`result` events) deliver the same shape.
 */
import type { SttEvent } from '../types';
import type { ConnectionClock } from '../cloud/pcm';

export type GoogleResult = {
  text: string;
  isFinal: boolean;
  stability?: number;
  /** ms from the start of the stream */
  startMs?: number;
  endMs?: number;
  speakerLabel?: string;
};

/**
 * Google marks finished text with `is_final`; everything else replaces the previous interim. Segments are numbered:
 * interims share the open segment's key, a final closes it.
 */
export class GoogleResultMapper {
  private segment = 0;

  constructor(private readonly clock: ConnectionClock) {}

  map(r: GoogleResult): SttEvent[] {
    const segKey = `r${this.segment}`;
    if (r.isFinal) this.segment++;
    const text = r.text.trim();
    if (text === '') return [];
    const common = {
      segKey,
      text,
      ...(typeof r.startMs === 'number' ? { t0: this.clock.toSourceMs(r.startMs) } : {}),
      ...(typeof r.endMs === 'number' ? { t1: this.clock.toSourceMs(r.endMs) } : {}),
      ...(r.speakerLabel && r.speakerLabel !== '' ? { providerSpeaker: r.speakerLabel } : {}),
    };
    return [r.isFinal ? { type: 'final', ...common } : { type: 'interim', ...common }];
  }
}

export type ProxyFrame =
  | { type: 'ready' }
  | ({ type: 'result' } & GoogleResult)
  | { type: 'error'; message: string; code: string; fatal: boolean };

export function parseProxyFrame(raw: string): ProxyFrame | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof v !== 'object' || v === null || !('type' in v)) return undefined;
  const f = v as Record<string, unknown>;
  if (f.type === 'ready') return { type: 'ready' };
  if (f.type === 'error') {
    return {
      type: 'error',
      message: typeof f.message === 'string' ? f.message : 'Google Speech-to-Text failed',
      code: typeof f.code === 'string' ? f.code : 'unknown',
      fatal: f.fatal === true,
    };
  }
  if (f.type === 'result' && typeof f.text === 'string') {
    return {
      type: 'result',
      text: f.text,
      isFinal: f.isFinal === true,
      ...(typeof f.stability === 'number' ? { stability: f.stability } : {}),
      ...(typeof f.startMs === 'number' ? { startMs: f.startMs } : {}),
      ...(typeof f.endMs === 'number' ? { endMs: f.endMs } : {}),
      ...(typeof f.speakerLabel === 'string' ? { speakerLabel: f.speakerLabel } : {}),
    };
  }
  return undefined;
}
