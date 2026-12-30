/**
 * Google Cloud Speech-to-Text v2 (Chirp) engine (DESIGN §3, §8).
 *
 * Streaming is gRPC-only, so there are two transports behind one engine:
 * - **web**: the relay's `WS /proxy/google` bridge (Bun relay only). The OAuth access token travels in the first
 *   frame, never in the URL.
 * - **Android app**: the `GoogleStt` Capacitor plugin (P8) when `runtimeEnv.extra.nativeGoogleStt === true`.
 *
 * Auth is an OAuth access token (`cloud-platform` scope) held in the `oauth` credential; when it has expired the
 * installed {@link setGoogleTokenProvider} is asked for a fresh one.
 */
import { getRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { SttError, toError } from '../errors';
import { ConnectionClock, PcmChunker, SAMPLE_RATE } from '../cloud/pcm';
import { getRelayUrl, relayWsUrl } from '../cloud/relay';
import { closed as socketClosed, frameText, openSocket, type WebSocketCtor } from '../cloud/ws';
import { createResilientSession, type Link, type LinkHandlers } from '../resilient';
import { lookupPrice } from '../pricing';
import type { Capability, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { getGoogleTokenProvider, type GoogleToken } from './oauth';
import { GoogleResultMapper, parseProxyFrame, type GoogleResult } from './protocol';

export * from './oauth';
export { GoogleResultMapper, parseProxyFrame } from './protocol';

export const GOOGLE_MODELS = ['chirp_3', 'chirp_2', 'long'] as const;
/** Chirp 3 has no `global` endpoint; Chirp 2 lives in us-central1, europe-west4, asia-southeast1. */
export const GOOGLE_LOCATIONS = ['us', 'eu', 'us-central1', 'europe-west4', 'asia-southeast1', 'asia-northeast1', 'global'] as const;

/** A stream is limited to 5 minutes; rolling over 15 s early keeps a safety margin (the resilient layer overlaps 2 s). */
const STREAM_MINUTES = 4.75;
const READY_TIMEOUT_MS = 10_000;

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    clientId: {
      type: 'string',
      title: 'OAuth client ID',
      titleKey: 'engines:google.config.clientId',
      descriptionKey: 'engines:google.config.clientIdHint',
    },
    projectId: {
      type: 'string',
      title: 'Google Cloud project ID',
      titleKey: 'engines:google.config.projectId',
      descriptionKey: 'engines:google.config.projectIdHint',
    },
    location: {
      type: 'string',
      enum: [...GOOGLE_LOCATIONS],
      default: 'us',
      title: 'Location',
      titleKey: 'engines:google.config.location',
      descriptionKey: 'engines:google.config.locationHint',
    },
    model: {
      type: 'string',
      enum: [...GOOGLE_MODELS],
      default: 'chirp_3',
      title: 'Model',
      titleKey: 'engines:google.config.model',
      descriptionKey: 'engines:google.config.modelHint',
    },
    recognizer: {
      type: 'string',
      default: '_',
      title: 'Recognizer',
      titleKey: 'engines:google.config.recognizer',
      descriptionKey: 'engines:google.config.recognizerHint',
    },
  },
  required: ['projectId'],
};

/** The `GoogleStt` Capacitor plugin contract (DESIGN §9; implemented by P8). */
export interface GoogleSttPlugin {
  start(opts: {
    accessToken: string;
    projectId: string;
    location: string;
    recognizer: string;
    languageCode: string;
    model: string;
    sampleRateHertz: number;
  }): Promise<void>;
  writeAudio(opts: { pcm16Base64: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'result', cb: (r: GoogleResult) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'error', cb: (e: { message: string; fatal: boolean }) => void): Promise<{ remove(): Promise<void> }>;
}

export type GoogleDeps = {
  env?: () => RuntimeEnv;
  WebSocketCtor?: WebSocketCtor;
  relayUrl?: () => string | undefined;
  nativePlugin?: () => GoogleSttPlugin | undefined;
  now?: () => number;
};

type CapacitorGlobal = { Plugins?: { GoogleStt?: GoogleSttPlugin }; registerPlugin?: (name: string) => GoogleSttPlugin };

function defaultNativePlugin(): GoogleSttPlugin | undefined {
  // P8 registers the plugin in JS; `Plugins.GoogleStt` is populated by that registration
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  return cap?.Plugins?.GoogleStt ?? cap?.registerPlugin?.('GoogleStt');
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback);

export function createGoogleEngine(deps: GoogleDeps = {}): SttEngine {
  const envOf = deps.env ?? getRuntimeEnv;
  const now = deps.now ?? Date.now;
  const native = (env: RuntimeEnv): boolean => env.extra.nativeGoogleStt === true;

  return {
    id: 'google',
    label: 'Google Cloud Speech-to-Text',
    privacyKey: 'google.privacy',
    pricing: (config) => lookupPrice('google', config),
    capabilities(env): Capability {
      return {
        streaming: true,
        interim: true,
        diarization: 'none',
        wordTimestamps: true,
        trackInput: true,
        // the native plugin drives one global stream
        maxConcurrentSessions: native(env) ? 1 : 8,
        maxSessionMinutes: native(env) ? undefined : STREAM_MINUTES,
        auth: ['oauth'],
        backend: 'proxy',
        platforms: ['web', 'android'],
        offline: false,
        languages: 'dynamic',
      };
    },
    configSchema,
    async open(o: OpenOptions): Promise<SttSession> {
      const env = envOf();
      const cfg = o.config ?? {};
      const projectId = str(cfg.projectId, '');
      if (projectId === '') throw new SttError('missing-project', 'Enter your Google Cloud project ID (Settings → Engines → Google)', { fatal: true });
      const location = str(cfg.location, 'us');
      const model = str(cfg.model, 'chirp_3');
      const recognizer = str(cfg.recognizer, '_');
      const useNative = native(env);
      const relay = deps.relayUrl ? deps.relayUrl() : getRelayUrl();
      if (!useNative && !relay) {
        throw new SttError('relay-required', 'Google Speech-to-Text needs the relay (Settings → Advanced → Relay) in the browser', { fatal: true });
      }
      let token: GoogleToken | undefined =
        o.credentials.kind === 'oauth' && o.credentials.accessToken
          ? { accessToken: o.credentials.accessToken, expiresAt: o.credentials.expiresAt ?? Number.POSITIVE_INFINITY }
          : undefined;
      if (!token) await refreshToken();

      async function refreshToken(): Promise<GoogleToken> {
        const fresh = await getGoogleTokenProvider()?.().catch(() => undefined);
        if (!fresh) throw new SttError('auth-expired', 'Sign in to Google again (Settings → Engines → Google)', { fatal: true });
        token = fresh;
        return fresh;
      }
      /** valid for at least one more minute, refreshed through the provider otherwise */
      async function validToken(): Promise<string> {
        if (token && token.expiresAt - 60_000 > now()) return token.accessToken;
        return (await refreshToken()).accessToken;
      }

      const phrases = o.vocabulary?.slice(0, 100) ?? [];

      const connectProxy = async ({ emit, closed }: LinkHandlers): Promise<Link> => {
        const accessToken = await validToken();
        const ws = await openSocket(relayWsUrl(relay!, '/proxy/google'), {
          ...(deps.WebSocketCtor ? { WebSocketCtor: deps.WebSocketCtor } : {}),
          signal: o.signal,
        });
        const clock = new ConnectionClock();
        const mapper = new GoogleResultMapper(clock);
        const ready = Promise.withResolvers<void>();
        const timer = setTimeout(() => ready.reject(new SttError('connect-failed', 'The relay did not open the Google stream')), READY_TIMEOUT_MS);
        let fatal: SttError | undefined;
        ws.onmessage = (ev) => {
          const text = frameText(ev.data);
          const f = text === undefined ? undefined : parseProxyFrame(text);
          if (!f) return;
          if (f.type === 'ready') ready.resolve();
          else if (f.type === 'result') for (const e of mapper.map(f)) emit(e);
          else {
            const err = new SttError(f.code, f.message, { fatal: f.fatal });
            if (f.fatal) fatal = err;
            ready.reject(err);
          }
        };
        ws.onclose = () => {
          if (fatal) closed({ fatal: true, error: fatal });
          else closed();
          ready.reject(new SttError('connect-failed', 'The relay closed the Google stream'));
        };
        ws.send(
          JSON.stringify({
            type: 'start',
            accessToken,
            projectId,
            location,
            recognizer,
            languageCodes: [o.language],
            model,
            sampleRateHertz: SAMPLE_RATE,
            interimResults: true,
            ...(phrases.length > 0 ? { phrases } : {}),
          }),
        );
        try {
          await ready.promise;
        } catch (e) {
          ws.onclose = null;
          ws.close();
          throw e;
        } finally {
          clearTimeout(timer);
        }
        const chunker = new PcmChunker(1600, (bytes) => {
          if (ws.readyState === 1) ws.send(bytes);
        });
        return {
          send(pcm, startSample) {
            clock.mark(startSample);
            chunker.push(pcm, startSample);
          },
          async close() {
            chunker.flush();
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'stop' }));
              await socketClosed(ws, 6000);
            }
            if (ws.readyState < 2) ws.close(1000);
          },
        };
      };

      const connectNative = async ({ emit, closed }: LinkHandlers): Promise<Link> => {
        const plugin = (deps.nativePlugin ?? defaultNativePlugin)();
        if (!plugin) throw new SttError('native-unavailable', 'The native Google speech plugin is not available', { fatal: true });
        const accessToken = await validToken();
        const clock = new ConnectionClock();
        const mapper = new GoogleResultMapper(clock);
        let down = false;
        const handles: { remove(): Promise<void> }[] = [];
        const dispose = async (): Promise<void> => {
          await Promise.all(handles.splice(0).map((h) => h.remove().catch(() => undefined)));
        };
        handles.push(
          await plugin.addListener('result', (r) => {
            for (const e of mapper.map(r)) emit(e);
          }),
          await plugin.addListener('error', (e) => {
            if (down) return;
            down = true;
            // a non-fatal error is also how the 5-minute stream limit shows up → reconnect with replay
            closed(e.fatal ? { fatal: true, error: new SttError('provider-error', e.message, { fatal: true }) } : { error: new Error(e.message) });
          }),
        );
        try {
          await plugin.start({ accessToken, projectId, location, recognizer, languageCode: o.language, model, sampleRateHertz: SAMPLE_RATE });
        } catch (e) {
          await dispose();
          throw new SttError('connect-failed', toError(e).message, { cause: e });
        }
        const chunker = new PcmChunker(1600, (bytes) => {
          if (!down) void plugin.writeAudio({ pcm16Base64: toBase64(bytes) }).catch(() => undefined);
        });
        return {
          send(pcm, startSample) {
            clock.mark(startSample);
            chunker.push(pcm, startSample);
          },
          async close() {
            chunker.flush();
            down = true;
            try {
              await plugin.stop();
            } finally {
              await dispose();
            }
          },
        };
      };

      return createResilientSession({
        source: o.source,
        signal: o.signal,
        ...(useNative ? {} : { maxSessionMinutes: STREAM_MINUTES }),
        connect: (handlers) => (useNative ? connectNative(handlers) : connectProxy(handlers)),
      });
    },
  };
}

export const googleEngine: SttEngine = createGoogleEngine();
