/**
 * Gladia live v2 message mapping. Docs: https://docs.gladia.io/chapters/live-stt/quickstart and the Live WebSocket
 * reference. Partial and final `transcript` messages of one utterance share `data.id`; times are seconds since the
 * start of the session's audio.
 */
import type { Word } from '@dc/core';
import type { SttEvent } from '../types';
import type { ConnectionClock } from '../cloud/pcm';

type GladiaMessage = {
  type?: string;
  data?: {
    id?: string;
    is_final?: boolean;
    utterance?: {
      start?: number;
      end?: number;
      confidence?: number;
      text?: string;
      language?: string;
      words?: { word?: string; start?: number; end?: number; confidence?: number }[];
    };
  };
  error?: string;
  message?: string;
};

export type GladiaMapped = { events: SttEvent[]; error?: string; ended?: boolean };

export function mapGladiaMessage(raw: string, clock: ConnectionClock): GladiaMapped {
  let msg: GladiaMessage;
  try {
    msg = JSON.parse(raw) as GladiaMessage;
  } catch {
    return { events: [] };
  }
  if (msg.type === 'error') return { events: [], error: msg.error ?? msg.message ?? 'Gladia reported an error' };
  if (msg.type === 'end_session' || msg.type === 'post_final_transcript') return { events: [], ended: true };
  if (msg.type !== 'transcript' || !msg.data?.utterance) return { events: [] };
  const u = msg.data.utterance;
  const text = (u.text ?? '').trim();
  if (text === '') return { events: [] };
  const segKey = msg.data.id ?? `u${Math.round((u.start ?? 0) * 1000)}`;
  const common = {
    segKey,
    text,
    ...(typeof u.start === 'number' ? { t0: clock.toSourceMs(u.start * 1000) } : {}),
    ...(typeof u.end === 'number' ? { t1: clock.toSourceMs(u.end * 1000) } : {}),
  };
  if (!msg.data.is_final) return { events: [{ type: 'interim', ...common }] };
  const words: Word[] = (u.words ?? [])
    .filter((w) => typeof w.word === 'string' && w.word.trim() !== '')
    .map((w) => ({
      text: w.word!.trim(),
      ...(typeof w.start === 'number' ? { t0: clock.toSourceMs(w.start * 1000) } : {}),
      ...(typeof w.end === 'number' ? { t1: clock.toSourceMs(w.end * 1000) } : {}),
      ...(typeof w.confidence === 'number' ? { confidence: w.confidence } : {}),
    }));
  return {
    events: [
      {
        type: 'final',
        ...common,
        ...(words.length > 0 ? { words } : {}),
        ...(typeof u.confidence === 'number' ? { confidence: u.confidence } : {}),
      },
    ],
  };
}
