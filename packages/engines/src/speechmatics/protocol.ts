/**
 * Speechmatics Realtime (v2 WebSocket) message mapping. Docs: https://docs.speechmatics.com/api-ref/realtime-transcription-websocket
 *
 * Finals are *incremental*: every `AddTranscript` covers new audio, and the `AddPartialTranscript` that follows holds
 * the not-yet-final remainder. The mapper therefore numbers segments: partials of the open segment share its segKey,
 * the final closes it and the next partial starts a new one.
 */
import type { Word } from '@dc/core';
import type { SttEvent } from '../types';
import type { ConnectionClock } from '../cloud/pcm';

type SmResult = {
  type?: 'word' | 'punctuation' | 'entity';
  start_time?: number;
  end_time?: number;
  alternatives?: { content?: string; confidence?: number; speaker?: string }[];
};

type SmMessage = {
  message: string;
  metadata?: { start_time?: number; end_time?: number; transcript?: string };
  results?: SmResult[];
  type?: string;
  reason?: string;
  code?: number;
  seq_no?: number;
};

export type SpeechmaticsMapped = {
  events: SttEvent[];
  recognitionStarted?: boolean;
  endOfTranscript?: boolean;
  error?: { type: string; reason: string; fatal: boolean; code: string };
};

/** `Error.type` values that retrying cannot fix. */
const FATAL_ERRORS: Record<string, string> = {
  not_authorised: 'invalid-key',
  not_allowed: 'not-allowed',
  invalid_model: 'invalid-language',
  invalid_language: 'invalid-language',
  invalid_config: 'invalid-config',
  invalid_audio_type: 'invalid-config',
  invalid_output_format: 'invalid-config',
  invalid_message: 'protocol',
  protocol_error: 'protocol',
  timelimit_exceeded: 'quota',
};

export class SpeechmaticsMapper {
  private segment = 0;

  constructor(private readonly clock: ConnectionClock) {}

  map(raw: string): SpeechmaticsMapped {
    let msg: SmMessage;
    try {
      msg = JSON.parse(raw) as SmMessage;
    } catch {
      return { events: [] };
    }
    switch (msg.message) {
      case 'RecognitionStarted':
        return { events: [], recognitionStarted: true };
      case 'EndOfTranscript':
        return { events: [], endOfTranscript: true };
      case 'Error': {
        const type = msg.type ?? 'unknown_error';
        const code = FATAL_ERRORS[type];
        return { events: [], error: { type, reason: msg.reason ?? type, fatal: code !== undefined, code: code ?? type.replace(/_/g, '-') } };
      }
      case 'AddPartialTranscript':
      case 'AddTranscript': {
        const final = msg.message === 'AddTranscript';
        const text = (msg.metadata?.transcript ?? '').trim();
        const segKey = `s${this.segment}`;
        if (final) this.segment++;
        if (text === '') return { events: [] };
        const results = msg.results ?? [];
        const timed = results.filter((r) => typeof r.start_time === 'number' && typeof r.end_time === 'number');
        const t0 = msg.metadata?.start_time ?? timed[0]?.start_time;
        const t1 = msg.metadata?.end_time ?? timed[timed.length - 1]?.end_time;
        const speaker = dominantSpeaker(results);
        const common = {
          segKey,
          text,
          ...(typeof t0 === 'number' ? { t0: this.clock.toSourceMs(t0 * 1000) } : {}),
          ...(typeof t1 === 'number' ? { t1: this.clock.toSourceMs(t1 * 1000) } : {}),
          ...(speaker ? { providerSpeaker: speaker } : {}),
        };
        if (!final) return { events: [{ type: 'interim', ...common }] };
        const words = this.words(results);
        const conf = confidences(results);
        return {
          events: [
            {
              type: 'final',
              ...common,
              ...(words.length > 0 ? { words } : {}),
              ...(conf !== undefined ? { confidence: conf } : {}),
            },
          ],
        };
      }
      default:
        return { events: [] };
    }
  }

  private words(results: SmResult[]): Word[] {
    const out: Word[] = [];
    for (const r of results) {
      const alt = r.alternatives?.[0];
      if (!alt?.content) continue;
      if (r.type === 'punctuation') {
        const prev = out[out.length - 1];
        if (prev) prev.text += alt.content;
        continue;
      }
      out.push({
        text: alt.content,
        ...(typeof r.start_time === 'number' ? { t0: this.clock.toSourceMs(r.start_time * 1000) } : {}),
        ...(typeof r.end_time === 'number' ? { t1: this.clock.toSourceMs(r.end_time * 1000) } : {}),
        ...(typeof alt.confidence === 'number' ? { confidence: alt.confidence } : {}),
      });
    }
    return out;
  }
}

/** Most frequent speaker label among the words (`UU` = unknown is ignored). */
function dominantSpeaker(results: SmResult[]): string | undefined {
  const counts: Record<string, number> = {};
  for (const r of results) {
    const s = r.alternatives?.[0]?.speaker;
    if (s && s !== 'UU') counts[s] = (counts[s] ?? 0) + 1;
  }
  let best: string | undefined;
  for (const [k, n] of Object.entries(counts)) if (best === undefined || n > counts[best]!) best = k;
  return best;
}

function confidences(results: SmResult[]): number | undefined {
  const c = results
    .filter((r) => r.type !== 'punctuation')
    .map((r) => r.alternatives?.[0]?.confidence)
    .filter((v): v is number => typeof v === 'number');
  return c.length === 0 ? undefined : c.reduce((a, b) => a + b, 0) / c.length;
}
