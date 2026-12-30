/**
 * AssemblyAI streaming engine (v3 WebSocket, temporary token in `?token=`). DESIGN §3/§4.
 *
 * Token: `POST token.assemblyai.com/v1/token` with the key in `Authorization` — CORS-open for browsers (verified, see
 * DESIGN §3), so it is minted directly; the relay (`POST /token/assemblyai`) is the automatic fallback.
 */
import { platform } from '@dc/platform';
import { SttError } from '../errors';
import { ConnectionClock, PcmChunker, SAMPLE_RATE } from '../cloud/pcm';
import { classifyStatus, mintToken, MintHttpError, type DirectMinter, type HttpFetch, type KeyTestable, type MintParams } from '../cloud/mint';
import { closed as socketClosed, frameText, openSocket, type WebSocketCtor } from '../cloud/ws';
import { createResilientSession } from '../resilient';
import { lookupPrice } from '../pricing';
import type { Capability, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { toAssemblyAiKeytermsPrompt } from '../vocabulary';
import { mapAssemblyAiMessage } from './protocol';

export const ASSEMBLYAI_MODELS = ['assemblyai-stt-3-7-realtime', 'assemblyai-stt-3-7-realtime-agent', 'universal-3-6-pro'] as const;

/** Languages of the streaming models (primary subtags; docs → "Streaming WebSocket API"). */
const LANGUAGES = [
  'af', 'ar', 'yue', 'ca', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'gl', 'de', 'he', 'hi', 'it', 'ja', 'ko', 'zh', 'mr', 'no',
  'nn', 'fa', 'pt', 'ro', 'ru', 'es', 'sv', 'tr', 'ur', 'vi', 'xh', 'zu',
];

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    model: {
      type: 'string',
      enum: [...ASSEMBLYAI_MODELS],
      default: 'assemblyai-stt-3-7-realtime',
      title: 'Model',
      titleKey: 'engines:assemblyai.config.model',
      descriptionKey: 'engines:assemblyai.config.modelHint',
    },
    diarization: {
      type: 'boolean',
      default: true,
      title: 'Speaker labels',
      titleKey: 'engines:assemblyai.config.diarization',
      descriptionKey: 'engines:assemblyai.config.diarizationHint',
    },
    maxSpeakers: {
      type: 'integer',
      minimum: 1,
      maximum: 10,
      title: 'Maximum number of speakers',
      titleKey: 'engines:assemblyai.config.maxSpeakers',
      descriptionKey: 'engines:assemblyai.config.maxSpeakersHint',
    },
    mode: {
      type: 'string',
      enum: ['min_latency', 'balanced', 'max_accuracy'],
      default: 'balanced',
      title: 'Latency / accuracy',
      titleKey: 'engines:assemblyai.config.mode',
      descriptionKey: 'engines:assemblyai.config.modeHint',
    },
    region: {
      type: 'string',
      enum: ['global', 'us', 'eu'],
      default: 'global',
      title: 'Data region',
      titleKey: 'engines:assemblyai.config.region',
      descriptionKey: 'engines:assemblyai.config.regionHint',
    },
  },
};

export type AssemblyAiDeps = {
  http?: HttpFetch;
  isNative?: () => boolean;
  WebSocketCtor?: WebSocketCtor;
  /** `https://token{.us|.eu}.assemblyai.com` and the WebSocket host, overridable for tests */
  tokenBase?: (region: string) => string;
  wsUrl?: (region: string) => string;
  relayUrl?: () => string | undefined;
  now?: () => number;
};

type Region = 'global' | 'us' | 'eu';

const regionSuffix = (region: string): string => (region === 'us' ? '.us' : region === 'eu' ? '.eu' : '');
const defaultTokenBase = (region: string): string => `https://token${regionSuffix(region)}.assemblyai.com`;
const wsBase = (region: string): string => `wss://streaming${regionSuffix(region)}.assemblyai.com/v3/ws`;

function str<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function createAssemblyAiEngine(deps: AssemblyAiDeps = {}): SttEngine & KeyTestable {
  const http: HttpFetch = deps.http ?? ((input, init) => platform.http.fetch(input, init));
  const isNative = deps.isNative ?? (() => platform.isNative);
  const tokenBase = deps.tokenBase ?? defaultTokenBase;
  const wsUrlFor = deps.wsUrl ?? wsBase;

  const direct: DirectMinter = async ({ apiKey, params, http: f, signal }) => {
    const region = str(params.region, ['global', 'us', 'eu'] as const, 'global');
    const expiresIn = typeof params.expiresInSeconds === 'number' ? params.expiresInSeconds : 60;
    const body: Record<string, unknown> = { product: 'streaming', expires_in_seconds: expiresIn };
    if (typeof params.maxSessionDurationSeconds === 'number') body.max_session_duration_seconds = params.maxSessionDurationSeconds;
    const res = await f(`${tokenBase(region)}/v1/token`, {
      method: 'POST',
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    const text = await res.text();
    if (!res.ok) {
      // AssemblyAI answers a wrong key with 404 "Invalid API key" and a missing one with 422
      const invalid = res.status === 404 && /invalid api key/i.test(text);
      throw new MintHttpError(res.status, text.slice(0, 200), invalid ? 'invalid-key' : classifyStatus(res.status));
    }
    const json = JSON.parse(text) as { token: string; expires_in_seconds?: number };
    return { token: json.token, expiresAt: (deps.now ?? Date.now)() + (json.expires_in_seconds ?? expiresIn) * 1000, url: wsUrlFor(region) };
  };

  const mint = (apiKey: string, params: MintParams, signal?: AbortSignal) =>
    mintToken({
      provider: 'assemblyai',
      providerLabel: 'AssemblyAI',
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
    testKey: (apiKey, signal) => mint(apiKey, { expiresInSeconds: 60 }, signal),
    id: 'assemblyai',
    label: 'AssemblyAI',
    privacyKey: 'assemblyai.privacy',
    pricing: (config) => lookupPrice('assemblyai', config),
    capabilities(_env, config): Capability {
      return {
        streaming: true,
        interim: true,
        diarization: config?.diarization === false ? 'none' : 'streaming',
        wordTimestamps: true,
        trackInput: true,
        // limited by new sessions per minute (free 5, paid 200), not by open sessions
        maxConcurrentSessions: 8,
        maxSessionMinutes: 175,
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
        throw new SttError('no-credentials', 'AssemblyAI needs an API key (Settings → Engines)', { fatal: true });
      }
      const apiKey = o.credentials.apiKey.trim();
      const cfg = o.config ?? {};
      const model = str(cfg.model, ASSEMBLYAI_MODELS, 'assemblyai-stt-3-7-realtime');
      const region = str<Region>(cfg.region, ['global', 'us', 'eu'], 'global');
      const mode = str(cfg.mode, ['min_latency', 'balanced', 'max_accuracy'] as const, 'balanced');
      const diarize = cfg.diarization !== false;
      const maxSpeakers = typeof cfg.maxSpeakers === 'number' && cfg.maxSpeakers >= 1 ? Math.min(10, Math.floor(cfg.maxSpeakers)) : undefined;
      const keyterms = o.vocabulary && o.vocabulary.length > 0 ? toAssemblyAiKeytermsPrompt(o.vocabulary) : [];
      const primary = o.language.toLowerCase().split(/[-_]/)[0] ?? 'en';

      return createResilientSession({
        source: o.source,
        signal: o.signal,
        maxSessionMinutes: 175,
        async connect({ emit, closed }) {
          // the relay only knows the two data zones; "global" is the default and is not sent
          const minted = await mint(apiKey, { ...(region === 'global' ? {} : { region }), expiresInSeconds: 60 }, o.signal);
          const q = new URLSearchParams({
            token: minted.token,
            sample_rate: String(SAMPLE_RATE),
            encoding: 'pcm_s16le',
            speech_model: model,
            mode,
          });
          if (model === 'universal-3-6-pro' && LANGUAGES.includes(primary)) q.set('language_codes', JSON.stringify([primary]));
          if (diarize) {
            q.set('speaker_labels', 'true');
            if (maxSpeakers !== undefined) q.set('max_speakers', String(maxSpeakers));
          }
          if (keyterms.length > 0) q.set('keyterms_prompt', JSON.stringify(keyterms));
          const ws = await openSocket(`${minted.url ?? wsUrlFor(region)}?${q.toString()}`, {
            ...(deps.WebSocketCtor ? { WebSocketCtor: deps.WebSocketCtor } : {}),
            signal: o.signal,
          });

          const clock = new ConnectionClock();
          // 100 ms chunks (the API accepts 20–1000 ms; 50–100 ms recommended)
          const chunker = new PcmChunker(1600, (bytes) => {
            if (ws.readyState === 1) ws.send(bytes);
          });
          let lastError: { code: number | undefined; message: string; fatal: boolean } | undefined;
          let terminated = false; // a Termination frame arrived: the close that follows is expected

          ws.onmessage = (ev) => {
            const text = frameText(ev.data);
            if (text === undefined) return;
            const mapped = mapAssemblyAiMessage(text, clock);
            for (const e of mapped.events) emit(e);
            if (mapped.terminated) terminated = true;
            if (mapped.error) lastError = mapped.error;
          };
          ws.onclose = (ev) => {
            if (lastError?.fatal || (ev.code === 1008 && lastError === undefined && !terminated)) {
              const message = lastError?.message ?? 'AssemblyAI refused the connection';
              closed({ fatal: true, error: new SttError(authCode(message), message, { fatal: true }) });
            } else closed();
          };

          return {
            send(pcm, startSample) {
              clock.mark(startSample);
              chunker.push(pcm, startSample);
            },
            async close() {
              chunker.flush();
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'Terminate' }));
                await socketClosed(ws, 4000);
              }
              if (ws.readyState < 2) ws.close(1000);
            },
          };
        },
      });
    },
  };
}

function authCode(message: string): string {
  if (/insufficient funds|billing|metronome/i.test(message)) return 'billing';
  if (/disabled/i.test(message)) return 'key-disabled';
  return 'invalid-key';
}

export const assemblyAiEngine = createAssemblyAiEngine();
export { mapAssemblyAiMessage } from './protocol';
