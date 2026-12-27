/**
 * Azure Speech engine (DESIGN §3, §4, §8) on the official `microsoft-cognitiveservices-speech-sdk`.
 *
 * - **Audio**: a push stream (16 kHz / 16 bit / mono PCM) fed from `Link.send`.
 * - **Recognizer**: `ConversationTranscriber` (real-time diarization, speaker labels, `transcribing`/`transcribed`)
 *   when `diarize` is on, otherwise the plain `SpeechRecognizer` (`recognizing`/`recognized`). Word timestamps are
 *   requested (detailed output) and read from the result JSON.
 * - **Auth**: `key` → `fromSubscription(key, region)` (or `fromEndpoint(url, key)` with an endpoint override).
 *   `entra` → custom-domain endpoint plus an Entra access token from the injected {@link AzureTokenProvider}:
 *   with a `resourceId` as `speechConfig.authorizationToken = 'aad#<resourceId>#<token>'` (refreshed on a timer, 5 min
 *   before expiry, on the live recognizer); without one through a `TokenCredential` that the SDK calls on every
 *   (re)connection (Microsoft's current recommendation for SpeechRecognizer/ConversationTranscriber).
 * - **Resilience**: `createResilientSession` (reconnect + ≤10 s replay + rollover at the documented 240 min
 *   diarization limit). The SDK reconnects *within* a recognizer by itself; when it gives up (`canceled` with an error
 *   code) the link ends: auth/forbidden/bad-request → fatal, connection problems → non-fatal (fresh recognizer + replay).
 *
 * Test knobs (all optional): config `endpoint` points the SDK at any (mock) server — a path other than `/` skips the
 * SDK's redirect lookup, `ws://` is accepted; config `authority` redirects MSAL (see `buildAzureMsalConfig`).
 */
import type { Credential } from '@dc/core';
import { SttError, toError } from '../errors';
import { floatToPcm16, pcm16Bytes } from '../pcm';
import { createResilientSession, type Link, type LinkHandlers, type ResilientOptions } from '../resilient';
import { OpenSegments } from '../segments';
import type { Capability, EnginePricing, EnginePrivacy, OpenOptions, SttEngine, SttSession } from '../types';
import { toAzurePhraseList } from '../vocabulary';
import {
  createAzureTokenProvider,
  isTokenFresh,
  signInRequired,
  tokenFromCredential,
  TOKEN_MIN_VALIDITY_MS,
  type AzureAccessToken,
  type AzureTokenProvider,
} from './auth';
import {
  AZURE_DIARIZATION_MAX_MINUTES,
  AZURE_LANGUAGES,
  azureConfigSchema,
  azurePricing,
  azureProbeUrl,
  azurePrivacyParams,
  formatAadToken,
  parseAzureConfig,
  resolveAzureTarget,
  type AzureConfig,
  type AzureTarget,
} from './config';
import {
  loadSpeechSdk,
  type SdkAudioConfig,
  type SdkCancellationEvent,
  type SdkConversationTranscriber,
  type SdkPushStream,
  type SdkRecognitionEvent,
  type SdkSpeechConfig,
  type SdkSpeechRecognizer,
  type SdkTokenCredential,
  type SpeechSdk,
} from './sdk';

export * from './auth';
export * from './config';
export type { SpeechSdk } from './sdk';

const TICKS_PER_MS = 10_000;
const SAMPLES_PER_MS = 16;
/** do not refresh more often than this, even for a token that is nearly expired */
const MIN_REFRESH_DELAY_MS = 30_000;
const REFRESH_RETRY_MS = 60_000;
/** how long `close()` waits for the service to finish the open phrase (the session allows 5 s) */
const DEFAULT_FLUSH_TIMEOUT_MS = 3_000;
/** HTTP 429 can be the service scaling up (the docs say: retry); only a 429 that survives this many retries is a quota problem */
const QUOTA_RETRIES = 3;

export type AzureDeps = {
  /** default: lazy `import('microsoft-cognitiveservices-speech-sdk')` */
  loadSdk?: () => Promise<SpeechSdk>;
  /** Entra tokens beyond the one in the vault credential (web: silent MSAL refresh); without it only a fresh vault token works */
  tokenProvider?: AzureTokenProvider;
  /** wall clock, epoch ms (token expiry); default `Date.now` */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  flushTimeoutMs?: number;
  /** key probe (see `azureProbeUrl`); default `globalThis.fetch` */
  fetch?: (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{ status: number }>;
  /** forwarded to `createResilientSession` (clock/backoff injection in tests) */
  resilient?: Partial<Pick<ResilientOptions, 'backoff' | 'now' | 'setTimeoutFn' | 'clearTimeoutFn' | 'random' | 'stableMs' | 'closeTimeoutMs' | 'rolloverOverlapMs' | 'replaySeconds'>>;
};

export type CancellationClass = { fatal: boolean; code: string; message: string };

/**
 * Maps `CancellationErrorCode` to our stable error codes. `attempt` = retries so far in this outage; `tokenExpired`
 * = the Entra token this link used has run out (a rejected token then simply needs a fresh one → reconnect).
 */
export function classifyCancellation(
  sdk: Pick<SpeechSdk, 'CancellationErrorCode'>,
  e: Pick<SdkCancellationEvent, 'errorCode' | 'errorDetails'>,
  ctx: { attempt: number; tokenExpired: boolean },
): CancellationClass {
  const c = sdk.CancellationErrorCode;
  const details = e.errorDetails ? `: ${e.errorDetails}` : '';
  let errorCode = e.errorCode;
  if (errorCode === c.ConnectionFailure) {
    // outside browsers the refused upgrade names its HTTP status ("Expected 101 status code: 401")
    const status = Number(/(?:status code|StatusCode)\D{0,3}(\d{3})\b/i.exec(e.errorDetails)?.[1]);
    if (status === 401) errorCode = c.AuthenticationFailure;
    else if (status === 403) errorCode = c.Forbidden;
    else if (status === 400) errorCode = c.BadRequestParameters;
    else if (status === 429) errorCode = c.TooManyRequests;
  }
  switch (errorCode) {
    case c.AuthenticationFailure:
      if (ctx.tokenExpired) return { fatal: false, code: 'oauth-expired', message: `The Microsoft sign-in token expired${details}` };
      return { fatal: true, code: 'auth', message: `Azure Speech rejected the credentials${details}` };
    case c.Forbidden:
      return { fatal: true, code: 'forbidden', message: `Azure Speech denied access${details}` };
    case c.BadRequestParameters:
      return { fatal: true, code: 'bad-request', message: `Azure Speech rejected the request${details}` };
    case c.TooManyRequests:
      return ctx.attempt >= QUOTA_RETRIES
        ? { fatal: true, code: 'quota', message: `Azure Speech quota or concurrency limit reached${details}` }
        : { fatal: false, code: 'quota', message: `Azure Speech is throttling requests${details}` };
    default:
      return { fatal: false, code: 'connection-failed', message: `Azure Speech connection failed${details}` };
  }
}

/** Entra token supply shared by all links of one session. */
type EntraTokens = {
  /** the cached token while it has > 5 min left, otherwise a new one from the provider */
  get(): Promise<AzureAccessToken>;
  /** asks the provider unconditionally (the refresh timer fires when the cached token is about to count as stale) */
  refresh(): Promise<AzureAccessToken>;
  current(): AzureAccessToken | undefined;
};

function createEntraTokens(credentials: Credential, deps: AzureDeps, now: () => number): EntraTokens {
  const provider: AzureTokenProvider =
    deps.tokenProvider ??
    createAzureTokenProvider({
      stored: () => Promise.resolve(tokenFromCredential(credentials)),
      silent: () => Promise.resolve(undefined),
      now,
    });
  let current = tokenFromCredential(credentials);
  const refresh = async (): Promise<AzureAccessToken> => {
    current = await provider.getAccessToken();
    return current;
  };
  return {
    get: () => (current && isTokenFresh(current, now()) ? Promise.resolve(current) : refresh()),
    refresh,
    current: () => current,
  };
}

type Recognizer = SdkSpeechRecognizer | SdkConversationTranscriber;

function isTranscriber(r: Recognizer): r is SdkConversationTranscriber {
  return 'startTranscribingAsync' in r;
}

/** Offsets of each word relative to the link's audio, from the detailed phrase JSON (`NBest[0].Words`, ticks). */
function parseWords(json: string | undefined, baseMs: number): { text: string; t0: number; t1: number; confidence?: number }[] | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as { NBest?: { Words?: { Word?: unknown; Offset?: unknown; Duration?: unknown; Confidence?: unknown }[] }[] };
    const words = parsed.NBest?.[0]?.Words;
    if (!Array.isArray(words) || words.length === 0) return undefined;
    const out: { text: string; t0: number; t1: number; confidence?: number }[] = [];
    for (const w of words) {
      if (typeof w.Word !== 'string' || typeof w.Offset !== 'number' || typeof w.Duration !== 'number') continue;
      const t0 = baseMs + w.Offset / TICKS_PER_MS;
      out.push({ text: w.Word, t0, t1: t0 + w.Duration / TICKS_PER_MS, ...(typeof w.Confidence === 'number' ? { confidence: w.Confidence } : {}) });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function speakerOf(id: string | undefined): string | undefined {
  return id === undefined || id === '' || id === 'Unknown' ? undefined : id;
}

function sdkCall(start: (cb: () => void, err: (e: string) => void) => void): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  try {
    start(resolve, (e) => reject(new Error(e)));
  } catch (e) {
    reject(toError(e));
  }
  return promise;
}

function timeoutAfter(ms: number, setT: (fn: () => void, ms: number) => unknown, clearT: (h: unknown) => void): { promise: Promise<'timeout'>; cancel(): void } {
  const { promise, resolve } = Promise.withResolvers<'timeout'>();
  const handle = setT(() => resolve('timeout'), ms);
  return { promise, cancel: () => clearT(handle) };
}

export function createAzureEngine(deps: AzureDeps = {}): SttEngine {
  const loadSdk = deps.loadSdk ?? loadSpeechSdk;
  const now = deps.now ?? (() => Date.now());
  const setT = deps.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT = deps.clearTimeoutFn ?? ((h: unknown) => clearTimeout(h as Parameters<typeof clearTimeout>[0]));
  const flushTimeoutMs = deps.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  const doFetch = deps.fetch ?? ((url: string, init: { method: string; headers: Record<string, string> }) => fetch(url, init));

  function capabilities(_env: unknown, config?: Record<string, unknown>): Capability {
    const cfg = parseAzureConfig(config);
    return {
      streaming: true,
      interim: true,
      diarization: cfg.diarize ? 'streaming' : 'none',
      // detailed output + word-level timestamps are requested and parsed from the result JSON
      wordTimestamps: true,
      trackInput: true,
      // Azure S0 allows 100 concurrent requests (F0: 1). The app caps a session at a handful of sources (mic, tab, guests).
      maxConcurrentSessions: 4,
      // real-time diarization sessions end after 240 min (speech-services-quotas-and-limits); plain recognition has no documented hard limit
      ...(cfg.diarize ? { maxSessionMinutes: AZURE_DIARIZATION_MAX_MINUTES } : {}),
      auth: ['apiKey', 'oauth'],
      backend: 'never',
      platforms: ['web', 'android', 'ios'],
      offline: false,
      languages: AZURE_LANGUAGES,
    };
  }

  async function open(opts: OpenOptions): Promise<SttSession> {
    const cfg = parseAzureConfig(opts.config);
    const target = resolveAzureTarget(cfg);

    let apiKey = '';
    let entra: EntraTokens | undefined;
    if (cfg.authMode === 'key') {
      if (opts.credentials.kind !== 'apiKey' || opts.credentials.apiKey.trim() === '') {
        throw new SttError('no-credentials', 'No Azure Speech key is saved', { fatal: true });
      }
      apiKey = opts.credentials.apiKey.trim();
    } else {
      if (opts.credentials.kind !== 'oauth' && !deps.tokenProvider) throw new SttError('no-credentials', 'Not signed in with Microsoft', { fatal: true });
      entra = createEntraTokens(opts.credentials, deps, now);
      await entra.get(); // fail fast with `oauth-signin-required` instead of a silent reconnect loop
    }
    const phrases = toAzurePhraseList(opts.vocabulary ?? []);
    const probe =
      cfg.authMode === 'key'
        ? async (): Promise<'ok' | 'unauthorized' | 'unreachable'> => {
            try {
              const res = await doFetch(azureProbeUrl(target), { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': apiKey } });
              if (res.status === 401 || res.status === 403) return 'unauthorized';
              return res.status >= 200 && res.status < 300 ? 'ok' : 'unreachable';
            } catch {
              return 'unreachable';
            }
          }
        : undefined;

    return createResilientSession({
      source: opts.source,
      signal: opts.signal,
      ...(cfg.diarize ? { maxSessionMinutes: AZURE_DIARIZATION_MAX_MINUTES } : {}),
      ...deps.resilient,
      async connect(handlers, ctx) {
        let sdk: SpeechSdk;
        try {
          sdk = await loadSdk();
        } catch (e) {
          throw new SttError('sdk-load-failed', 'The Azure Speech SDK could not be loaded', { cause: e });
        }
        const token = entra ? await entra.get() : undefined;

        let speechConfig: SdkSpeechConfig | undefined;
        let audioConfig: SdkAudioConfig | undefined;
        try {
          speechConfig = buildSpeechConfig(sdk, cfg, target, apiKey, token, entra);
          speechConfig.speechRecognitionLanguage = opts.language;
          speechConfig.requestWordLevelTimestamps();
          if (cfg.diarize) speechConfig.setProperty(sdk.PropertyId.SpeechServiceResponse_DiarizeIntermediateResults, 'true');
          if (cfg.segmentationSilenceMs !== undefined) {
            speechConfig.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, String(cfg.segmentationSilenceMs));
          }
          const pushStream = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
          audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
          const recognizer = cfg.diarize ? new sdk.ConversationTranscriber(speechConfig, audioConfig) : new sdk.SpeechRecognizer(speechConfig, audioConfig);
          if (phrases.length > 0) sdk.PhraseListGrammar.fromRecognizer(recognizer).addPhrases(phrases);
          return await startLink({ sdk, cfg, recognizer, pushStream, speechConfig, audioConfig, handlers, attempt: ctx.attempt, token, entra, probe });
        } catch (e) {
          audioConfig?.close();
          speechConfig?.close();
          throw e instanceof SttError ? e : new SttError('connect-failed', toError(e).message, { cause: e });
        }
      },
    });
  }

  function buildSpeechConfig(
    sdk: SpeechSdk,
    cfg: AzureConfig,
    target: AzureTarget,
    apiKey: string,
    token: AzureAccessToken | undefined,
    entra: EntraTokens | undefined,
  ): SdkSpeechConfig {
    if (!entra || !token) {
      return target.kind === 'endpoint' ? sdk.SpeechConfig.fromEndpoint(target.url, apiKey) : sdk.SpeechConfig.fromSubscription(apiKey, target.region);
    }
    if (target.kind !== 'endpoint') throw new SttError('bad-config', 'Microsoft Entra sign-in needs the custom-domain endpoint', { fatal: true });
    if (cfg.resourceId !== '') {
      const config = sdk.SpeechConfig.fromEndpoint(target.url);
      config.authorizationToken = formatAadToken(cfg.resourceId, token.token);
      return config;
    }
    const credential: SdkTokenCredential = {
      async getToken() {
        const t = await entra.get();
        return { token: t.token, expiresOnTimestamp: t.expiresAt };
      },
    };
    return sdk.SpeechConfig.fromEndpoint(target.url, credential);
  }

  type LinkInit = {
    sdk: SpeechSdk;
    cfg: AzureConfig;
    recognizer: Recognizer;
    pushStream: SdkPushStream;
    speechConfig: SdkSpeechConfig;
    audioConfig: SdkAudioConfig;
    handlers: LinkHandlers;
    attempt: number;
    token: AzureAccessToken | undefined;
    entra: EntraTokens | undefined;
    probe: (() => Promise<'ok' | 'unauthorized' | 'unreachable'>) | undefined;
  };

  async function startLink(init: LinkInit): Promise<Link> {
    const { sdk, cfg, recognizer, pushStream, speechConfig, audioConfig, handlers, entra } = init;
    const segments = new OpenSegments(handlers.emit);
    let closing = false;
    let dead = false;
    let settling = false;
    /** the service has sent us at least one recognition result */
    let gotData = false;
    let baseMs: number | undefined;
    let openKey: string | undefined;
    let nextSeg = 0;
    let refreshTimer: unknown;
    const { promise: stoppedPromise, resolve: stopped } = Promise.withResolvers<void>();

    const time = (r: { offset: number; duration: number }): { t0: number; t1: number } => {
      const t0 = (baseMs ?? 0) + r.offset / TICKS_PER_MS;
      return { t0, t1: t0 + r.duration / TICKS_PER_MS };
    };

    const onInterim = (e: SdkRecognitionEvent): void => {
      if (dead) return;
      gotData = true;
      const text = e.result.text;
      if (text.trim() === '') return;
      openKey ??= `s${nextSeg++}`;
      const speaker = speakerOf(e.result.speakerId);
      segments.interim(openKey, text, { ...time(e.result), ...(speaker ? { providerSpeaker: speaker } : {}) });
    };

    const onFinal = (e: SdkRecognitionEvent): void => {
      if (dead) return;
      gotData = true;
      const key = openKey ?? `s${nextSeg++}`;
      openKey = undefined;
      const text = e.result.text;
      if (text.trim() === '') {
        segments.retract(key); // NoMatch / silence: the interim (if any) never became a phrase
        return;
      }
      const speaker = speakerOf(e.result.speakerId);
      const words = parseWords(e.result.json, baseMs ?? 0);
      segments.final(key, text, { ...time(e.result), ...(speaker ? { providerSpeaker: speaker } : {}), ...(words ? { words } : {}) });
    };

    const fail = (error: SttError): void => {
      if (dead || closing) return;
      dead = true;
      if (refreshTimer !== undefined) clearT(refreshTimer);
      segments.retractAll(); // the replay re-transcribes the audio under a new generation namespace
      handlers.closed({ error, fatal: error.fatal });
    };

    if (isTranscriber(recognizer)) {
      recognizer.transcribing = (_s, e) => onInterim(e);
      recognizer.transcribed = (_s, e) => onFinal(e);
    } else {
      recognizer.recognizing = (_s, e) => onInterim(e);
      recognizer.recognized = (_s, e) => onFinal(e);
    }
    recognizer.canceled = (_s, e) => {
      stopped();
      if (e.reason !== sdk.CancellationReason.Error || settling) return;
      settling = true;
      const cur = entra?.current();
      let c = classifyCancellation(sdk, e, { attempt: init.attempt, tokenExpired: !!cur && cur.expiresAt <= now() });
      void (async () => {
        // a connection that never worked: browsers report a refused upgrade (bad key) like a network error, so ask the key endpoint
        if (!c.fatal && c.code === 'connection-failed' && !gotData && init.probe && (await init.probe()) === 'unauthorized') {
          c = { fatal: true, code: 'auth', message: 'Azure Speech rejected the key' };
        }
        fail(new SttError(c.code, c.message, { fatal: c.fatal }));
      })();
    };
    recognizer.sessionStopped = () => {
      stopped();
      if (!closing && !settling) fail(new SttError('connection-failed', 'The Azure Speech session ended unexpectedly'));
    };

    // Entra + `aad#` format: swap the token on the live recognizer 5 minutes before it expires. (The TokenCredential
    // path needs no timer: the SDK asks for a token whenever it connects.)
    if (entra && cfg.resourceId !== '' && init.token) {
      let failed = false;
      // +1 s: at exactly "5 min left" a vault/cached token still counts as fresh and would be handed back unchanged
      const refreshDelay = (t: AzureAccessToken): number => Math.max(MIN_REFRESH_DELAY_MS, t.expiresAt - TOKEN_MIN_VALIDITY_MS + 1000 - now());
      const arm = (delay: number): void => {
        refreshTimer = setT(() => void refresh(), delay);
      };
      const refresh = async (): Promise<void> => {
        if (closing || dead) return;
        try {
          const t = await entra.refresh();
          if (closing || dead) return;
          recognizer.authorizationToken = formatAadToken(cfg.resourceId, t.token);
          failed = false;
          arm(refreshDelay(t));
        } catch (e) {
          if (closing || dead) return;
          if (!failed) {
            handlers.emit({ type: 'error', fatal: false, code: 'oauth-expired', message: toError(e).message });
          }
          failed = true;
          arm(REFRESH_RETRY_MS);
        }
      };
      arm(refreshDelay(init.token));
    }

    const stop = (): Promise<void> =>
      isTranscriber(recognizer) ? sdkCall((cb, err) => recognizer.stopTranscribingAsync(cb, err)) : sdkCall((cb, err) => recognizer.stopContinuousRecognitionAsync(cb, err));
    const dispose = (): void => {
      try {
        recognizer.close();
      } catch {
        /* already disposed */
      }
      speechConfig.close();
      audioConfig.close();
    };

    try {
      await (isTranscriber(recognizer)
        ? sdkCall((cb, err) => recognizer.startTranscribingAsync(cb, err))
        : sdkCall((cb, err) => recognizer.startContinuousRecognitionAsync(cb, err)));
    } catch (e) {
      dead = true;
      if (refreshTimer !== undefined) clearT(refreshTimer);
      dispose();
      throw new SttError('connect-failed', toError(e).message, { cause: e });
    }

    return {
      send(pcm, startSample) {
        if (closing || dead) return;
        baseMs ??= startSample === undefined ? 0 : startSample / SAMPLES_PER_MS;
        const bytes = pcm16Bytes(floatToPcm16(pcm));
        pushStream.write(bytes.buffer as ArrayBuffer);
      },
      async close() {
        if (closing) return;
        closing = true;
        if (refreshTimer !== undefined) clearT(refreshTimer);
        if (!dead) {
          // end of audio → the service finishes the open phrase → `stop` resolves after the turn ended
          pushStream.close();
          const limit = timeoutAfter(flushTimeoutMs, setT, clearT);
          try {
            await Promise.race([stop().catch(() => undefined), stoppedPromise, limit.promise]);
          } finally {
            limit.cancel();
          }
        }
        dead = true;
        segments.retractAll();
        dispose();
      },
    };
  }

  return {
    id: 'azure',
    label: 'Azure Speech',
    credentialFields: [
      // key mode only: in Entra mode nothing is stored here (the vault holds the sign-in token instead)
      { key: 'apiKey', kind: 'secret', labelKey: 'azure:credentials.apiKey', descriptionKey: 'azure:credentials.apiKeyHint', required: false },
    ],
    loopbackTest: true,
    pricing: (config): EnginePricing => azurePricing(parseAzureConfig(config)),
    privacy: (config): EnginePrivacy => ({ key: 'azure:privacy', params: azurePrivacyParams(parseAzureConfig(config)) }),
    capabilities,
    configSchema: azureConfigSchema,
    open,
  };
}

/** Registered by `apps/web/src/features/engine-azure` with the MSAL-backed token provider. */
export const azureEngine: SttEngine = createAzureEngine();
