/**
 * Gladia live v2 engine (DESIGN §3/§4): `POST api.gladia.io/v2/live` with the key in `x-gladia-key` returns a
 * ready-to-connect WebSocket URL that already carries a session token — the "token mint" and the session init are the
 * same call. The endpoint is CORS-open (verified, DESIGN §3), the relay (`POST /token/gladia`) is the fallback.
 */
import { platform } from '@dc/platform';
import { SttError } from '../errors';
import { classifyStatus, mintToken, MintHttpError, type DirectMinter, type HttpFetch, type KeyTestable, type MintParams } from '../cloud/mint';
import { ConnectionClock, PcmChunker, SAMPLE_RATE } from '../cloud/pcm';
import { closed as socketClosed, frameText, openSocket, type WebSocketCtor } from '../cloud/ws';
import { createResilientSession } from '../resilient';
import type { Capability, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { mapGladiaMessage } from './protocol';

/** Gladia language codes (ISO 639-1 plus a few extras) accepted by `language_config.languages`. */
const LANGUAGES = [
  'af', 'sq', 'am', 'ar', 'hy', 'as', 'az', 'ba', 'eu', 'be', 'bn', 'bs', 'br', 'bg', 'ca', 'zh', 'hr', 'cs', 'da', 'nl', 'en', 'et',
  'fo', 'fi', 'fr', 'gl', 'ka', 'de', 'el', 'gu', 'ht', 'ha', 'haw', 'he', 'hi', 'hu', 'is', 'id', 'it', 'ja', 'jv', 'kn', 'kk', 'km',
  'ko', 'lo', 'la', 'lv', 'ln', 'lt', 'lb', 'mk', 'mg', 'ms', 'ml', 'mt', 'mi', 'mr', 'mn', 'my', 'ne', 'no', 'nn', 'oc', 'ps', 'fa',
  'pl', 'pt', 'pa', 'ro', 'ru', 'sa', 'sr', 'sn', 'sd', 'si', 'sk', 'sl', 'so', 'es', 'su', 'sw', 'sv', 'tl', 'tg', 'ta', 'tt', 'te',
  'th', 'bo', 'tr', 'tk', 'uk', 'ur', 'uz', 'vi', 'cy', 'yi', 'yo',
];

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    endpointing: {
      type: 'number',
      minimum: 0.01,
      maximum: 2,
      default: 0.3,
      title: 'Pause that ends a sentence (seconds)',
      titleKey: 'engines:gladia.config.endpointing',
      descriptionKey: 'engines:gladia.config.endpointingHint',
    },
    concurrentSessions: {
      type: 'integer',
      minimum: 1,
      maximum: 30,
      default: 1,
      title: 'Parallel sessions of your plan',
      titleKey: 'engines:gladia.config.concurrentSessions',
      descriptionKey: 'engines:gladia.config.concurrentSessionsHint',
    },
  },
};

export type GladiaDeps = {
  http?: HttpFetch;
  isNative?: () => boolean;
  WebSocketCtor?: WebSocketCtor;
  /** default `https://api.gladia.io/v2/live` */
  initUrl?: string;
  relayUrl?: () => string | undefined;
  now?: () => number;
};

/** The `POST /v2/live` body for a captioning session. */
export function buildGladiaConfig(o: { language: string; vocabulary?: string[]; endpointing: number }): Record<string, unknown> {
  const primary = o.language.toLowerCase().split(/[-_]/)[0] ?? 'en';
  const config: Record<string, unknown> = {
    model: 'solaria-1',
    encoding: 'wav/pcm',
    sample_rate: SAMPLE_RATE,
    bit_depth: 16,
    channels: 1,
    endpointing: o.endpointing,
    language_config: { languages: [primary], code_switching: false },
    messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true },
  };
  if (o.vocabulary && o.vocabulary.length > 0) {
    config.realtime_processing = { custom_vocabulary: true, custom_vocabulary_config: { vocabulary: o.vocabulary.slice(0, 100) } };
  }
  return config;
}

export function createGladiaEngine(deps: GladiaDeps = {}): SttEngine & KeyTestable {
  const http: HttpFetch = deps.http ?? ((input, init) => platform.http.fetch(input, init));
  const isNative = deps.isNative ?? (() => platform.isNative);

  const direct: DirectMinter = async ({ apiKey, params, http: f, signal }) => {
    const res = await f(deps.initUrl ?? 'https://api.gladia.io/v2/live', {
      method: 'POST',
      headers: { 'x-gladia-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(params.config ?? {}),
      ...(signal ? { signal } : {}),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { message?: string; validation_errors?: string[] };
        message = [j.message, ...(j.validation_errors ?? [])].filter(Boolean).join('; ') || message;
      } catch {
        /* plain text */
      }
      throw new MintHttpError(res.status, message, classifyStatus(res.status));
    }
    const json = JSON.parse(text) as { id: string; url: string };
    // the session URL stays connectable for a short while after init; Gladia does not document the window
    return { token: json.id, url: json.url, expiresAt: (deps.now ?? Date.now)() + 60_000 };
  };

  const mint = (apiKey: string, params: MintParams, signal?: AbortSignal) =>
    mintToken({
      provider: 'gladia',
      providerLabel: 'Gladia',
      apiKey,
      params,
      direct,
      corsReadableErrors: true,
      http,
      isNative: isNative(),
      ...(deps.relayUrl ? { relayUrl: deps.relayUrl() } : {}),
      ...(signal ? { signal } : {}),
    });

  return {
    // starts a session without connecting to it: Gladia only bills streamed audio
    testKey: (apiKey, signal) => mint(apiKey, { config: buildGladiaConfig({ language: 'en', endpointing: 0.3 }) }, signal),
    id: 'gladia',
    label: 'Gladia',
    privacyKey: 'gladia.privacy',
    capabilities(_env, config): Capability {
      const n = typeof config?.concurrentSessions === 'number' ? Math.max(1, Math.floor(config.concurrentSessions)) : 1;
      return {
        streaming: true,
        interim: true,
        diarization: 'none',
        wordTimestamps: true,
        trackInput: true,
        maxConcurrentSessions: n,
        maxSessionMinutes: 175, // 3 h per session
        auth: ['apiKey'],
        backend: 'never',
        platforms: ['web', 'android'],
        offline: false,
        languages: LANGUAGES,
      };
    },
    configSchema,
    async open(o: OpenOptions): Promise<SttSession> {
      if (o.credentials.kind !== 'apiKey' || o.credentials.apiKey.trim() === '') {
        throw new SttError('no-credentials', 'Gladia needs an API key (Settings → Engines)', { fatal: true });
      }
      const apiKey = o.credentials.apiKey.trim();
      const endpointing = typeof o.config?.endpointing === 'number' ? Math.min(2, Math.max(0.01, o.config.endpointing)) : 0.3;
      const params: MintParams = { config: buildGladiaConfig({ language: o.language, endpointing, ...(o.vocabulary ? { vocabulary: o.vocabulary } : {}) }) };

      return createResilientSession({
        source: o.source,
        signal: o.signal,
        maxSessionMinutes: 175,
        async connect({ emit, closed }) {
          const minted = await mint(apiKey, params, o.signal);
          if (!minted.url) throw new SttError('mint-failed', 'Gladia did not return a WebSocket URL');
          const ws = await openSocket(minted.url, {
            ...(deps.WebSocketCtor ? { WebSocketCtor: deps.WebSocketCtor } : {}),
            signal: o.signal,
          });
          const clock = new ConnectionClock();
          const chunker = new PcmChunker(1600, (bytes) => {
            if (ws.readyState === 1) ws.send(bytes);
          });
          let fatalMessage: string | undefined;
          ws.onmessage = (ev) => {
            const text = frameText(ev.data);
            if (text === undefined) return;
            const m = mapGladiaMessage(text, clock);
            for (const e of m.events) emit(e);
            if (m.error) fatalMessage = m.error;
          };
          ws.onclose = () => {
            if (fatalMessage) closed({ fatal: true, error: new SttError('provider-error', fatalMessage, { fatal: true }) });
            else closed();
          };
          return {
            send(pcm, startSample) {
              clock.mark(startSample);
              chunker.push(pcm, startSample);
            },
            async close() {
              chunker.flush();
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'stop_recording' }));
                // finals for the remaining audio arrive before the post-processing phase starts
                await socketClosed(ws, 3000);
              }
              if (ws.readyState < 2) ws.close(1000);
            },
          };
        },
      });
    },
  };
}

export const gladiaEngine = createGladiaEngine();
export { mapGladiaMessage } from './protocol';
