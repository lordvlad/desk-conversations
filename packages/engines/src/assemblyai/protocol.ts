/**
 * AssemblyAI Universal/Realtime streaming (v3) message mapping. Docs: https://www.assemblyai.com/docs/streaming
 * (message sequence, close codes). Turn timestamps are ms relative to the first audio byte of the connection.
 */
import type { Word } from '@dc/core';
import type { SttEvent } from '../types';
import type { ConnectionClock } from '../cloud/pcm';

type AaiWord = { text?: string; start?: number; end?: number; confidence?: number; word_is_final?: boolean };

type AaiMessage =
  | { type: 'Begin'; id?: string; expires_at?: number }
  | {
      type: 'Turn';
      turn_order: number;
      transcript?: string;
      end_of_turn?: boolean;
      turn_is_formatted?: boolean;
      end_of_turn_confidence?: number;
      speaker_label?: string;
      words?: AaiWord[];
    }
  | { type: 'Termination'; audio_duration_seconds?: number; session_duration_seconds?: number }
  | { type: 'Error'; error_code?: number; error?: string }
  | { type: 'SpeechStarted' | 'Heartbeat' };

export type MappedMessage = {
  events: SttEvent[];
  /** the server announced the end of the session */
  terminated?: boolean;
  /** an `Error` frame: the close that follows carries `code` */
  error?: { code: number | undefined; message: string; fatal: boolean };
};

/**
 * 1008 covers both rate limiting and credential problems; only "Too many concurrent sessions" is worth retrying.
 * 3005 (server error), 3006 (protocol; ours to fix), 3007 (audio pacing) and 3008 (max duration → rollover) retry.
 */
export function classifyError(code: number | undefined, message: string): boolean {
  if (code === 1008) return !/too many concurrent sessions/i.test(message);
  return false;
}

function words(list: AaiWord[] | undefined, clock: ConnectionClock): Word[] | undefined {
  if (!list || list.length === 0) return undefined;
  return list
    .filter((w) => typeof w.text === 'string' && w.text !== '')
    .map((w) => ({
      text: w.text!,
      ...(typeof w.start === 'number' ? { t0: clock.toSourceMs(w.start) } : {}),
      ...(typeof w.end === 'number' ? { t1: clock.toSourceMs(w.end) } : {}),
      ...(typeof w.confidence === 'number' ? { confidence: w.confidence } : {}),
    }));
}

function meanConfidence(list: AaiWord[] | undefined): number | undefined {
  const c = (list ?? []).map((w) => w.confidence).filter((v): v is number => typeof v === 'number');
  return c.length === 0 ? undefined : c.reduce((a, b) => a + b, 0) / c.length;
}

export function mapAssemblyAiMessage(raw: string, clock: ConnectionClock): MappedMessage {
  let msg: AaiMessage;
  try {
    msg = JSON.parse(raw) as AaiMessage;
  } catch {
    return { events: [] };
  }
  switch (msg.type) {
    case 'Turn': {
      const text = (msg.transcript ?? '').trim();
      if (text === '') return { events: [] };
      const ws = msg.words;
      const t0 = ws?.[0]?.start;
      const t1 = ws?.[ws.length - 1]?.end;
      const common = {
        segKey: `t${msg.turn_order}`,
        text,
        ...(typeof t0 === 'number' ? { t0: clock.toSourceMs(t0) } : {}),
        ...(typeof t1 === 'number' ? { t1: clock.toSourceMs(t1) } : {}),
        // `PENDING` = too little audio to tell; absent = diarization is off
        ...(msg.speaker_label && msg.speaker_label !== 'PENDING' ? { providerSpeaker: msg.speaker_label } : {}),
      };
      // `end_of_turn` without formatting means the formatted version of the same turn follows
      if (msg.end_of_turn && msg.turn_is_formatted !== false) {
        const w = words(ws, clock);
        const confidence = meanConfidence(ws);
        return {
          events: [
            {
              type: 'final',
              ...common,
              ...(w ? { words: w } : {}),
              ...(confidence !== undefined ? { confidence } : {}),
            },
          ],
        };
      }
      return { events: [{ type: 'interim', ...common }] };
    }
    case 'Termination':
      return { events: [], terminated: true };
    case 'Error': {
      const message = msg.error ?? 'AssemblyAI closed the session';
      return { events: [], error: { code: msg.error_code, message, fatal: classifyError(msg.error_code, message) } };
    }
    default:
      return { events: [] };
  }
}
