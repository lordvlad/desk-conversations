/**
 * Speechmatics Realtime engine (DESIGN §3/§4): temporary key from `POST mp.speechmatics.com/v1/jwts?type=rt`,
 * WebSocket `wss://<region>.rt.speechmatics.com/v2?jwt=<key>`, `StartRecognition` then binary `AddAudio` frames.
 *
 * The key endpoint answers the browser's preflight but its *error* responses carry no CORS headers (DESIGN §3 table),
 * so a failed browser request is ambiguous: bad key or blocked. {@link mintToken} then falls back to the relay.
 */
import { platform } from '@dc/platform';
import { SttError } from '../errors';
import { classifyStatus, mintToken, MintHttpError, type DirectMinter, type HttpFetch, type KeyTestable, type MintParams } from '../cloud/mint';
import { ConnectionClock, floatToPcm16, SAMPLE_RATE } from '../cloud/pcm';
import { closed as socketClosed, frameText, openSocket, type WebSocketCtor } from '../cloud/ws';
import { createResilientSession } from '../resilient';
import { lookupPrice } from '../pricing';
import type { Capability, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { toSpeechmaticsAdditionalVocab } from '../vocabulary';
import { SpeechmaticsMapper } from './protocol';

const LANGUAGES = [
  'ar', 'ba', 'be', 'bg', 'bn', 'ca', 'cmn', 'cs', 'cy', 'da', 'de', 'el', 'en', 'eo', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'ga', 'gl',
  'he', 'hi', 'hr', 'hu', 'ia', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'mn', 'mr', 'ms', 'mt', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk',
  'sl', 'sv', 'sw', 'ta', 'th', 'tl', 'tr', 'ug', 'uk', 'ur', 'vi', 'yue',
];

const REGIONS = ['global', 'eu', 'us', 'au'] as const;

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    model: {
      type: 'string',
      enum: ['enhanced', 'standard'],
      default: 'enhanced',
      title: 'Model',
      titleKey: 'engines:speechmatics.config.model',
      descriptionKey: 'engines:speechmatics.config.modelHint',
    },
    diarization: {
      type: 'boolean',
      default: true,
      title: 'Speaker labels',
      titleKey: 'engines:speechmatics.config.diarization',
      descriptionKey: 'engines:speechmatics.config.diarizationHint',
    },
    maxSpeakers: {
      type: 'integer',
      minimum: 2,
      maximum: 20,
      title: 'Maximum number of speakers',
      titleKey: 'engines:speechmatics.config.maxSpeakers',
    },
    maxDelay: {
      type: 'number',
      minimum: 0.7,
      maximum: 4,
      default: 1.5,
      title: 'Maximum delay (seconds)',
      titleKey: 'engines:speechmatics.config.maxDelay',
      descriptionKey: 'engines:speechmatics.config.maxDelayHint',
    },
    region: {
      type: 'string',
      enum: [...REGIONS],
      default: 'global',
      title: 'Data region',
      titleKey: 'engines:speechmatics.config.region',
      descriptionKey: 'engines:speechmatics.config.regionHint',
    },
    concurrentSessions: {
      type: 'integer',
      minimum: 1,
      maximum: 50,
      default: 2,
      title: 'Parallel sessions of your plan',
      titleKey: 'engines:speechmatics.config.concurrentSessions',
      descriptionKey: 'engines:speechmatics.config.concurrentSessionsHint',
    },
  },
};

export type SpeechmaticsDeps = {
  http?: HttpFetch;
  isNative?: () => boolean;
  WebSocketCtor?: WebSocketCtor;
  /** key endpoint, default `https://mp.speechmatics.com/v1/jwts?type=rt` */
  keyUrl?: string;
  /** WebSocket base per region, default `wss://<region>.rt.speechmatics.com/v2` */
  wsUrl?: (region: string) => string;
  relayUrl?: () => string | undefined;
  now?: () => number;
};

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

/** `de-DE` → `de`, `zh-CN` → `cmn`, `nb` → `no`. */
export function speechmaticsLanguage(tag: string): string {
  const primary = tag.toLowerCase().split(/[-_]/)[0] ?? 'en';
  if (primary === 'zh') return 'cmn';
  if (primary === 'nb' || primary === 'nn') return 'no';
  return primary;
}

export function createSpeechmaticsEngine(deps: SpeechmaticsDeps = {}): SttEngine & KeyTestable {
  const http: HttpFetch = deps.http ?? ((input, init) => platform.http.fetch(input, init));
  const isNative = deps.isNative ?? (() => platform.isNative);
  const wsUrlFor = deps.wsUrl ?? ((region: string) => `wss://${region}.rt.speechmatics.com/v2`);

  const direct: DirectMinter = async ({ apiKey, params, http: f, signal }) => {
    const ttl = typeof params.ttl === 'number' ? params.ttl : 60;
    const region = pick(params.region, REGIONS, 'global');
    const res = await f(deps.keyUrl ?? 'https://mp.speechmatics.com/v1/jwts?type=rt', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl }),
      ...(signal ? { signal } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new MintHttpError(res.status, text.slice(0, 200), classifyStatus(res.status));
    const json = JSON.parse(text) as { key_value: string };
    return { token: json.key_value, expiresAt: (deps.now ?? Date.now)() + ttl * 1000, url: wsUrlFor(region) };
  };

  const mint = (apiKey: string, params: MintParams, signal?: AbortSignal) =>
    mintToken({
      provider: 'speechmatics',
      providerLabel: 'Speechmatics',
      apiKey,
      params,
      direct,
      corsReadableErrors: false,
      http,
      isNative: isNative(),
      ...(deps.relayUrl ? { relayUrl: deps.relayUrl() } : {}),
      ...(signal ? { signal } : {}),
    });

  return {
    testKey: (apiKey, signal) => mint(apiKey, { region: 'global', ttl: 60 }, signal),
    id: 'speechmatics',
    label: 'Speechmatics',
    privacyKey: 'speechmatics.privacy',
    pricing: (config) => lookupPrice('speechmatics', config),
    capabilities(_env, config): Capability {
      const n = typeof config?.concurrentSessions === 'number' ? Math.max(1, Math.floor(config.concurrentSessions)) : 2;
      return {
        streaming: true,
        interim: true,
        diarization: config?.diarization === false ? 'none' : 'streaming',
        wordTimestamps: true,
        trackInput: true,
        maxConcurrentSessions: n,
        // sessions end after 48 h; nothing to roll over in practice
        auth: ['apiKey'],
        backend: 'tokenMint',
        platforms: ['web', 'android'],
        offline: false,
        languages: LANGUAGES,
      };
    },
    configSchema,
    async open(o: OpenOptions): Promise<SttSession> {
      if (o.credentials.kind !== 'apiKey' || o.credentials.apiKey.trim() === '') {
        throw new SttError('no-credentials', 'Speechmatics needs an API key (Settings → Engines)', { fatal: true });
      }
      const apiKey = o.credentials.apiKey.trim();
      const cfg = o.config ?? {};
      const region = pick(cfg.region, REGIONS, 'global');
      const diarize = cfg.diarization !== false;
      const maxSpeakers = typeof cfg.maxSpeakers === 'number' && cfg.maxSpeakers >= 2 ? Math.floor(cfg.maxSpeakers) : undefined;
      const maxDelay = typeof cfg.maxDelay === 'number' ? Math.min(4, Math.max(0.7, cfg.maxDelay)) : 1.5;
      const vocab = o.vocabulary && o.vocabulary.length > 0 ? toSpeechmaticsAdditionalVocab(o.vocabulary) : [];

      const transcriptionConfig: Record<string, unknown> = {
        language: speechmaticsLanguage(o.language),
        model: pick(cfg.model, ['enhanced', 'standard'] as const, 'enhanced'),
        enable_partials: true,
        max_delay: maxDelay,
        max_delay_mode: 'flexible',
      };
      if (diarize) {
        transcriptionConfig.diarization = 'speaker';
        if (maxSpeakers !== undefined) transcriptionConfig.speaker_diarization_config = { max_speakers: maxSpeakers };
      }
      if (vocab.length > 0) transcriptionConfig.additional_vocab = vocab;

      return createResilientSession({
        source: o.source,
        signal: o.signal,
        async connect({ emit, closed }) {
          const minted = await mint(apiKey, { region, ttl: 60 }, o.signal);
          const base = minted.url ?? wsUrlFor(region);
          const ws = await openSocket(`${base}${base.includes('?') ? '&' : '?'}jwt=${encodeURIComponent(minted.token)}`, {
            ...(deps.WebSocketCtor ? { WebSocketCtor: deps.WebSocketCtor } : {}),
            signal: o.signal,
          });
          const clock = new ConnectionClock();
          const mapper = new SpeechmaticsMapper(clock);
          let seqNo = 0;
          let fatal: { code: string; reason: string } | undefined;
          let ended = false;

          const started = Promise.withResolvers<void>();
          const startTimer = setTimeout(() => started.reject(new SttError('connect-failed', 'Speechmatics did not acknowledge the session')), 10_000);
          ws.onmessage = (ev) => {
            const text = frameText(ev.data);
            if (text === undefined) return;
            const m = mapper.map(text);
            if (m.recognitionStarted) started.resolve();
            for (const e of m.events) emit(e);
            if (m.endOfTranscript) ended = true;
            if (m.error) {
              if (m.error.fatal) fatal = { code: m.error.code, reason: m.error.reason };
              started.reject(new SttError(m.error.code, m.error.reason, { fatal: m.error.fatal }));
            }
          };
          ws.onclose = () => {
            if (fatal) closed({ fatal: true, error: new SttError(fatal.code, fatal.reason, { fatal: true }) });
            else closed();
            started.reject(new SttError('connect-failed', 'Speechmatics closed the connection'));
          };
          ws.send(
            JSON.stringify({
              message: 'StartRecognition',
              audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
              transcription_config: transcriptionConfig,
            }),
          );
          try {
            await started.promise;
          } catch (e) {
            ws.onclose = null;
            ws.close();
            throw e;
          } finally {
            clearTimeout(startTimer);
          }

          return {
            send(pcm, startSample) {
              if (ws.readyState !== 1) return;
              clock.mark(startSample);
              ws.send(floatToPcm16(pcm));
              seqNo++;
            },
            async close() {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ message: 'EndOfStream', last_seq_no: seqNo }));
                await socketClosed(ws, ended ? 500 : 4000);
              }
              if (ws.readyState < 2) ws.close(1000);
            },
          };
        },
      });
    },
  };
}

export const speechmaticsEngine = createSpeechmaticsEngine();
export { SpeechmaticsMapper } from './protocol';
