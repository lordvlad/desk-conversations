import { describe, expect, test } from 'bun:test';
import type { Credential } from '@dc/core';
import { SttError } from '../errors';
import { collect, FakeClock, flush, statuses } from '../testing';
import type { OpenOptions, SttEvent } from '../types';
import { toAzurePhraseList } from '../vocabulary';
import {
  AZURE_SCOPE,
  azureAuthority,
  azureRedirectUri,
  azureRedirectUris,
  buildAzureMsalConfig,
  createAzureTokenProvider,
  isTokenFresh,
  missingOAuthFields,
  signInRequired,
  tokenFromCredential,
  TOKEN_MIN_VALIDITY_MS,
  type AzureAccessToken,
} from './auth';
import {
  azurePricing,
  azurePrivacyParams,
  azureRegionEndpoint,
  formatAadToken,
  isAzureResourceId,
  normalizeRegion,
  parseAzureConfig,
  resolveAzureTarget,
} from './config';
import { classifyCancellation, createAzureEngine, type AzureDeps } from './index';
import type {
  SdkAudioConfig,
  SdkCancellationEvent,
  SdkConversationTranscriber,
  SdkPushStream,
  SdkRecognitionEvent,
  SdkResult,
  SdkSpeechConfig,
  SdkSpeechRecognizer,
  SdkTokenCredential,
  SpeechSdk,
} from './sdk';

// ───────────────────────── config helpers ─────────────────────────

describe('azure config helpers', () => {
  test('parseAzureConfig defaults and trimming', () => {
    const d = parseAzureConfig(undefined);
    expect(d).toMatchObject({ authMode: 'key', diarize: true, region: '', endpoint: '', segmentationSilenceMs: undefined });
    const c = parseAzureConfig({ authMode: 'entra', region: ' westeurope ', diarize: false, endpoint: ' https://x.cognitiveservices.azure.com/ ', segmentationSilenceMs: 500.4 });
    expect(c).toMatchObject({ authMode: 'entra', region: 'westeurope', diarize: false, endpoint: 'https://x.cognitiveservices.azure.com/', segmentationSilenceMs: 500 });
    expect(parseAzureConfig({ authMode: 'bogus', segmentationSilenceMs: -3 })).toMatchObject({ authMode: 'key', segmentationSilenceMs: undefined });
  });

  test('aad token format and resource id shape', () => {
    expect(formatAadToken('/subscriptions/s/resourceGroups/rg/providers/Microsoft.CognitiveServices/accounts/n', 'tok')).toBe(
      'aad#/subscriptions/s/resourceGroups/rg/providers/Microsoft.CognitiveServices/accounts/n#tok',
    );
    expect(isAzureResourceId('/subscriptions/0000/resourceGroups/rg/providers/Microsoft.CognitiveServices/accounts/speech1')).toBe(true);
    expect(isAzureResourceId('speech1')).toBe(false);
    expect(isAzureResourceId('/subscriptions/0000/resourceGroups/rg/providers/Microsoft.Storage/accounts/x')).toBe(false);
  });

  test('region endpoint resolution (incl. sovereign clouds)', () => {
    expect(azureRegionEndpoint('westeurope')).toEqual({ region: 'westeurope', host: 'westeurope.stt.speech.microsoft.com', url: 'wss://westeurope.stt.speech.microsoft.com' });
    expect(azureRegionEndpoint('West Europe')?.host).toBe('westeurope.stt.speech.microsoft.com');
    expect(azureRegionEndpoint('chinaeast2')?.host).toBe('chinaeast2.stt.speech.azure.cn');
    expect(azureRegionEndpoint('usgovvirginia')?.host).toBe('usgovvirginia.stt.speech.azure.us');
    expect(azureRegionEndpoint('')).toBeUndefined();
    expect(azureRegionEndpoint('evil.example.com/')).toBeUndefined();
    expect(normalizeRegion('  East US 2 ')).toBe('eastus2');
  });

  test('resolveAzureTarget: region, endpoint override, and fatal bad-config', () => {
    expect(resolveAzureTarget(parseAzureConfig({ region: 'westeurope' }))).toEqual({ kind: 'region', region: 'westeurope' });
    const t = resolveAzureTarget(parseAzureConfig({ region: 'westeurope', endpoint: 'ws://127.0.0.1:1234/stt' }));
    expect(t.kind === 'endpoint' && t.url.href).toBe('ws://127.0.0.1:1234/stt');
    for (const bad of [{}, { endpoint: 'not a url' }, { endpoint: 'ftp://x/' }, { authMode: 'entra', region: 'westeurope' }]) {
      let err: unknown;
      try {
        resolveAzureTarget(parseAzureConfig(bad));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(SttError);
      expect(err).toMatchObject({ code: 'bad-config', fatal: true });
    }
  });

  test('privacy params and pricing', () => {
    expect(azurePrivacyParams(parseAzureConfig({ region: 'westeurope' }))).toEqual({ host: 'westeurope.stt.speech.microsoft.com', region: 'westeurope' });
    expect(azurePrivacyParams(parseAzureConfig({ authMode: 'entra', endpoint: 'https://my.cognitiveservices.azure.com/' }))).toEqual({ host: 'my.cognitiveservices.azure.com', region: '—' });
    expect(azurePrivacyParams(parseAzureConfig({}))).toEqual({ host: 'speech.microsoft.com', region: '—' });
    expect(azurePricing(parseAzureConfig({ diarize: false })).perMinuteUsd).toBeCloseTo(1 / 60, 8);
    expect(azurePricing(parseAzureConfig({})).perMinuteUsd).toBeCloseTo(1.3 / 60, 8);
    expect(azurePricing(parseAzureConfig({})).noteKey).toBe('azure:pricing.note');
  });
});

// ───────────────────────── auth helpers ─────────────────────────

describe('azure auth helpers', () => {
  test('redirect URI is the page without hash/query, with trailing slash', () => {
    expect(azureRedirectUri({ origin: 'https://lordvlad.github.io', pathname: '/desk-conversations/' })).toBe('https://lordvlad.github.io/desk-conversations/');
    expect(azureRedirectUri({ origin: 'https://lordvlad.github.io', pathname: '/desk-conversations/index.html' })).toBe('https://lordvlad.github.io/desk-conversations/');
    expect(azureRedirectUri({ origin: 'https://lordvlad.github.io', pathname: '/desk-conversations' })).toBe('https://lordvlad.github.io/desk-conversations/');
    expect(azureRedirectUri({ origin: 'http://localhost:3000', pathname: '/' })).toBe('http://localhost:3000/');
    expect(azureRedirectUris({ origin: 'http://localhost:4000', pathname: '/' })).toEqual([
      'http://localhost:4000/',
      'https://lordvlad.github.io/desk-conversations/',
      'http://localhost:3000/',
    ]);
    expect(azureRedirectUris({ origin: 'http://localhost:3000', pathname: '/' })).toHaveLength(2);
  });

  test('MSAL config: authority, redirect URI, scope, response mode, memory cache', () => {
    const cfg = parseAzureConfig({ authMode: 'entra', tenantId: 'contoso.onmicrosoft.com', clientId: 'cid-123', endpoint: 'https://my.cognitiveservices.azure.com/' });
    const setup = buildAzureMsalConfig(cfg, { origin: 'https://lordvlad.github.io', pathname: '/desk-conversations/' });
    expect(setup.scopes).toEqual(['https://cognitiveservices.azure.com/.default']);
    expect(setup.scopes).toEqual([AZURE_SCOPE]);
    expect(setup.authority).toBe('https://login.microsoftonline.com/contoso.onmicrosoft.com');
    expect(setup.redirectUri).toBe('https://lordvlad.github.io/desk-conversations/');
    expect(setup.configuration.auth).toEqual({
      clientId: 'cid-123',
      authority: 'https://login.microsoftonline.com/contoso.onmicrosoft.com',
      redirectUri: 'https://lordvlad.github.io/desk-conversations/',
      postLogoutRedirectUri: 'https://lordvlad.github.io/desk-conversations/',
      OIDCOptions: { responseMode: 'query' },
    });
    expect(setup.configuration.cache.cacheLocation).toBe('sessionStorage');
    expect(setup.configuration.system.allowPlatformBroker).toBe(false);
  });

  test('MSAL config: authority override adds its host to knownAuthorities; validation', () => {
    const cfg = parseAzureConfig({ clientId: 'cid', authority: 'https://127.0.0.1:9443/tenant-x/' });
    const setup = buildAzureMsalConfig(cfg, { origin: 'http://localhost:3000', pathname: '/' });
    expect(azureAuthority(cfg)).toBe('https://127.0.0.1:9443/tenant-x');
    expect(setup.configuration.auth.authority).toBe('https://127.0.0.1:9443/tenant-x');
    expect(setup.configuration.auth.knownAuthorities).toEqual(['127.0.0.1:9443']);
    expect(() => buildAzureMsalConfig(parseAzureConfig({ tenantId: 't' }), { origin: 'http://x', pathname: '/' })).toThrow(/client/i);
    expect(() => buildAzureMsalConfig(parseAzureConfig({ clientId: 'c' }), { origin: 'http://x', pathname: '/' })).toThrow(/tenant/i);
    expect(() => buildAzureMsalConfig(parseAzureConfig({ clientId: 'c', authority: 'not a url' }), { origin: 'http://x', pathname: '/' })).toThrow(/authority/i);
    expect(missingOAuthFields(parseAzureConfig({}))).toEqual(['tenantId', 'clientId', 'endpoint']);
    expect(missingOAuthFields(parseAzureConfig({ clientId: 'c', authority: 'https://a/b', endpoint: 'https://e/' }))).toEqual([]);
  });

  test('tokenFromCredential and freshness', () => {
    expect(tokenFromCredential({ kind: 'apiKey', apiKey: 'k' })).toBeUndefined();
    expect(tokenFromCredential({ kind: 'oauth', accessToken: 't' })).toBeUndefined();
    expect(tokenFromCredential({ kind: 'oauth', accessToken: 't', expiresAt: 5 })).toEqual({ token: 't', expiresAt: 5 });
    const t: AzureAccessToken = { token: 't', expiresAt: 1_000_000 };
    expect(isTokenFresh(t, 1_000_000 - TOKEN_MIN_VALIDITY_MS)).toBe(true);
    expect(isTokenFresh(t, 1_000_000 - TOKEN_MIN_VALIDITY_MS + 1)).toBe(false);
  });

  describe('token source order', () => {
    const NOW = 10_000_000;
    const fresh: AzureAccessToken = { token: 'stored', expiresAt: NOW + TOKEN_MIN_VALIDITY_MS + 1000 };
    const stale: AzureAccessToken = { token: 'stale', expiresAt: NOW + TOKEN_MIN_VALIDITY_MS - 1000 };
    const silentTok: AzureAccessToken = { token: 'silent', expiresAt: NOW + 3_600_000 };

    function make(stored: () => Promise<AzureAccessToken | undefined>, silent: () => Promise<AzureAccessToken | undefined>) {
      const calls: string[] = [];
      const provider = createAzureTokenProvider({
        stored: () => (calls.push('stored'), stored()),
        silent: () => (calls.push('silent'), silent()),
        now: () => NOW,
      });
      return { provider, calls };
    }

    test('a vault token with more than 5 minutes left wins and skips the silent refresh', async () => {
      const { provider, calls } = make(async () => fresh, async () => silentTok);
      expect(await provider.getAccessToken()).toEqual(fresh);
      expect(calls).toEqual(['stored']);
    });

    test('a vault token with less than 5 minutes left falls through to acquireTokenSilent', async () => {
      const { provider, calls } = make(async () => stale, async () => silentTok);
      expect(await provider.getAccessToken()).toEqual(silentTok);
      expect(calls).toEqual(['stored', 'silent']);
    });

    test('no vault token / vault error → silent', async () => {
      expect((await make(async () => undefined, async () => silentTok).provider.getAccessToken()).token).toBe('silent');
      expect((await make(() => Promise.reject(new Error('vault locked')), async () => silentTok).provider.getAccessToken()).token).toBe('silent');
    });

    test('silent missing, failing or already expired → fatal oauth-signin-required', async () => {
      const cases: (() => Promise<AzureAccessToken | undefined>)[] = [
        async () => undefined,
        () => Promise.reject(new Error('no_account_error')),
        async () => ({ token: 'old', expiresAt: NOW - 1 }),
        async () => ({ token: '', expiresAt: NOW + 10_000_000 }),
      ];
      for (const silent of cases) {
        const err = await make(async () => stale, silent).provider.getAccessToken().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SttError);
        expect(err).toMatchObject({ code: 'oauth-signin-required', fatal: true });
      }
      expect(signInRequired()).toMatchObject({ code: 'oauth-signin-required', fatal: true });
    });
  });
});

// ───────────────────────── fake Speech SDK ─────────────────────────

const CODES = { AuthenticationFailure: 1, BadRequestParameters: 2, TooManyRequests: 3, ConnectionFailure: 4, ServiceTimeout: 5, ServiceError: 6, RuntimeError: 7, Forbidden: 8 };
const REASON = { Error: 0, EndOfStream: 1 };
const PROP = { SpeechServiceResponse_DiarizeIntermediateResults: 48, Speech_SegmentationSilenceTimeoutMs: 31 };

class FakePush implements SdkPushStream {
  readonly chunks: ArrayBuffer[] = [];
  closed = false;
  order: string[] | undefined;
  write(data: ArrayBuffer): void {
    this.chunks.push(data);
  }
  close(): void {
    this.closed = true;
    this.order?.push('push.close');
  }
  /** all bytes as little-endian int16 samples */
  get samples(): number[] {
    const out: number[] = [];
    for (const c of this.chunks) {
      const v = new DataView(c);
      for (let i = 0; i + 1 < c.byteLength; i += 2) out.push(v.getInt16(i, true));
    }
    return out;
  }
}

class FakeConfig implements SdkSpeechConfig {
  speechRecognitionLanguage = '';
  authorizationToken = '';
  readonly props = new Map<number | string, string>();
  wordTimestamps = false;
  closed = false;
  constructor(readonly how: { kind: 'subscription'; key: string; region: string } | { kind: 'endpoint'; url: string; key?: string; credential?: SdkTokenCredential }) {}
  setProperty(name: number | string, value: string): void {
    this.props.set(name, value);
  }
  requestWordLevelTimestamps(): void {
    this.wordTimestamps = true;
  }
  close(): void {
    this.closed = true;
  }
}

class FakeAudio implements SdkAudioConfig {
  closed = false;
  constructor(readonly stream: FakePush) {}
  close(): void {
    this.closed = true;
  }
}

type Handlers = {
  canceled?: (s: unknown, e: SdkCancellationEvent) => void;
  sessionStopped?: (s: unknown, e: unknown) => void;
};

abstract class FakeRecoBase {
  authorizationToken = '';
  readonly phrases: string[] = [];
  started = false;
  stopped = false;
  closed = false;
  stopOrder: string[] | undefined;
  /** emitted while stop is in flight (the service flushing the open phrase) */
  onStop: (() => void) | undefined;
  canceled: Handlers['canceled'];
  sessionStopped: Handlers['sessionStopped'];
  constructor(readonly config: FakeConfig, readonly audio: FakeAudio) {}
  protected doStart(cb?: () => void): void {
    this.started = true;
    cb?.();
  }
  protected doStop(cb?: () => void): void {
    this.stopped = true;
    this.stopOrder?.push('stop');
    this.onStop?.();
    cb?.();
  }
  close(cb?: () => void): void {
    this.closed = true;
    cb?.();
  }
  cancel(errorCode: number, details = 'boom', reason = REASON.Error): void {
    this.canceled?.(this, { reason, errorCode, errorDetails: details });
  }
}

class FakeRecognizer extends FakeRecoBase implements SdkSpeechRecognizer {
  recognizing?: (s: unknown, e: SdkRecognitionEvent) => void;
  recognized?: (s: unknown, e: SdkRecognitionEvent) => void;
  readonly kind = 'recognizer';
  startContinuousRecognitionAsync(cb?: () => void): void {
    this.doStart(cb);
  }
  stopContinuousRecognitionAsync(cb?: () => void): void {
    this.doStop(cb);
  }
  interim(result: Partial<SdkResult> & { text: string }): void {
    this.recognizing?.(this, { result: { offset: 0, duration: 0, ...result } });
  }
  final(result: Partial<SdkResult> & { text: string }): void {
    this.recognized?.(this, { result: { offset: 0, duration: 0, ...result } });
  }
}

class FakeTranscriber extends FakeRecoBase implements SdkConversationTranscriber {
  transcribing?: (s: unknown, e: SdkRecognitionEvent) => void;
  transcribed?: (s: unknown, e: SdkRecognitionEvent) => void;
  readonly kind = 'transcriber';
  startTranscribingAsync(cb?: () => void): void {
    this.doStart(cb);
  }
  stopTranscribingAsync(cb?: () => void): void {
    this.doStop(cb);
  }
  interim(result: Partial<SdkResult> & { text: string }): void {
    this.transcribing?.(this, { result: { offset: 0, duration: 0, ...result } });
  }
  final(result: Partial<SdkResult> & { text: string }): void {
    this.transcribed?.(this, { result: { offset: 0, duration: 0, ...result } });
  }
}

type AnyReco = FakeRecognizer | FakeTranscriber;

function createFakeSdk() {
  const configs: FakeConfig[] = [];
  const streams: FakePush[] = [];
  const recos: AnyReco[] = [];
  const formats: [number, number, number][] = [];
  const sdk: SpeechSdk = {
    SpeechConfig: {
      fromSubscription(key, region) {
        const c = new FakeConfig({ kind: 'subscription', key, region });
        configs.push(c);
        return c;
      },
      fromEndpoint(endpoint, auth) {
        const c = new FakeConfig({
          kind: 'endpoint',
          url: endpoint.href,
          ...(typeof auth === 'string' ? { key: auth } : {}),
          ...(auth && typeof auth !== 'string' ? { credential: auth } : {}),
        });
        configs.push(c);
        return c;
      },
    },
    AudioStreamFormat: {
      getWaveFormatPCM(rate, bits, channels) {
        formats.push([rate, bits, channels]);
        return { rate, bits, channels };
      },
    },
    AudioInputStream: {
      createPushStream() {
        const p = new FakePush();
        streams.push(p);
        return p;
      },
    },
    AudioConfig: { fromStreamInput: (stream) => new FakeAudio(stream as FakePush) },
    SpeechRecognizer: class extends FakeRecognizer {
      constructor(config: SdkSpeechConfig, audio: SdkAudioConfig) {
        super(config as FakeConfig, audio as FakeAudio);
        recos.push(this);
      }
    },
    ConversationTranscriber: class extends FakeTranscriber {
      constructor(config: SdkSpeechConfig, audio: SdkAudioConfig) {
        super(config as FakeConfig, audio as FakeAudio);
        recos.push(this);
      }
    },
    PhraseListGrammar: {
      fromRecognizer(r) {
        return {
          addPhrases(p: string[]) {
            (r as unknown as AnyReco).phrases.push(...p);
          },
        };
      },
    },
    PropertyId: PROP,
    CancellationReason: REASON,
    CancellationErrorCode: CODES,
  };
  return { sdk, configs, streams, recos, formats };
}

// ───────────────────────── harness ─────────────────────────

const RID = '/subscriptions/0000/resourceGroups/rg/providers/Microsoft.CognitiveServices/accounts/speech1';
const ENDPOINT = 'https://speech1.cognitiveservices.azure.com/';

class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void): (() => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  get subscribers(): number {
    return this.consumers.size;
  }
  /** 20 ms frames filled with `value` */
  feed(ms: number, value = 0): void {
    for (let n = 0; n < ms / 20; n++) {
      const frame = new Float32Array(320).fill(value);
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

function harness(opts: { config?: Record<string, unknown>; credentials?: Credential; deps?: Partial<AzureDeps>; vocabulary?: string[]; language?: string } = {}) {
  const clock = new FakeClock();
  const fake = createFakeSdk();
  const source = new FakeSource();
  const abort = new AbortController();
  const engine = createAzureEngine({
    loadSdk: async () => fake.sdk,
    now: clock.now,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
    resilient: { backoff: { jitter: 0 }, now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout },
    ...opts.deps,
  });
  const open = (over: Partial<OpenOptions> = {}) =>
    engine.open({
      source: source as unknown as OpenOptions['source'],
      language: opts.language ?? 'en-US',
      credentials: opts.credentials ?? { kind: 'apiKey', apiKey: 'KEY-1' },
      signal: abort.signal,
      config: { region: 'westeurope', ...opts.config },
      ...(opts.vocabulary ? { vocabulary: opts.vocabulary } : {}),
      ...over,
    });
  return { clock, fake, source, abort, engine, open };
}

const lastReco = (h: { fake: { recos: AnyReco[] } }): AnyReco => h.fake.recos[h.fake.recos.length - 1]!;
const finals = (events: SttEvent[]) => events.filter((e): e is Extract<SttEvent, { type: 'final' }> => e.type === 'final');
const interims = (events: SttEvent[]) => events.filter((e): e is Extract<SttEvent, { type: 'interim' }> => e.type === 'interim');

// ───────────────────────── engine surface ─────────────────────────

describe('azure engine surface', () => {
  const { engine } = harness();

  test('identity, credential field, loopback, pricing, privacy', () => {
    expect(engine.id).toBe('azure');
    expect(engine.label).toBe('Azure Speech');
    expect(engine.loopbackTest).toBe(true);
    expect(engine.credentialFields).toEqual([{ key: 'apiKey', kind: 'secret', labelKey: 'azure:credentials.apiKey', descriptionKey: 'azure:credentials.apiKeyHint' }]);
    // Entra sign-in uses no stored key: the card hides the key editor
    expect(engine.usesStoredKey?.({ authMode: 'entra' })).toBe(false);
    expect(engine.usesStoredKey?.({ authMode: 'key' })).toBe(true);
    expect(engine.usesStoredKey?.({})).toBe(true);
    expect(engine.pricing?.({ diarize: false })?.perMinuteUsd).toBeCloseTo(1 / 60, 8);
    expect(engine.privacy?.({ region: 'westeurope' })).toEqual({ key: 'azure:privacy', params: { host: 'westeurope.stt.speech.microsoft.com', region: 'westeurope' } });
  });

  test('capabilities follow the diarize switch', () => {
    const env = {} as never;
    const on = engine.capabilities(env, {});
    expect(on).toMatchObject({ streaming: true, interim: true, diarization: 'streaming', wordTimestamps: true, trackInput: true, maxConcurrentSessions: 4, maxSessionMinutes: 240, auth: ['apiKey', 'oauth'], backend: 'never', offline: false });
    expect(on.platforms).toEqual(['web', 'android', 'ios']);
    expect(on.languages).toContain('de-DE');
    const off = engine.capabilities(env, { diarize: false });
    expect(off.diarization).toBe('none');
    expect(off.maxSessionMinutes).toBeUndefined();
  });

  test('config schema declares every title/description key in the azure namespace', () => {
    for (const [key, prop] of Object.entries(engine.configSchema.properties)) {
      expect(prop.titleKey).toBe(`azure:config.${key}`);
      expect(prop.descriptionKey).toBe(`azure:config.${key}Hint`);
    }
    expect(Object.keys(engine.configSchema.properties)).toEqual(['authMode', 'region', 'diarize', 'endpoint', 'tenantId', 'clientId', 'resourceId', 'authority', 'segmentationSilenceMs']);
  });
});

describe('cancellation classification', () => {
  const ctx0 = { attempt: 0, tokenExpired: false };
  const cls = (errorCode: number, ctx = ctx0) => classifyCancellation({ CancellationErrorCode: CODES }, { errorCode, errorDetails: 'x' }, ctx);
  test('auth/forbidden/bad request are fatal; connection problems are not', () => {
    expect(cls(CODES.AuthenticationFailure)).toMatchObject({ fatal: true, code: 'auth' });
    expect(cls(CODES.Forbidden)).toMatchObject({ fatal: true, code: 'forbidden' });
    expect(cls(CODES.BadRequestParameters)).toMatchObject({ fatal: true, code: 'bad-request' });
    for (const c of [CODES.ConnectionFailure, CODES.ServiceTimeout, CODES.ServiceError, CODES.RuntimeError]) {
      expect(cls(c)).toMatchObject({ fatal: false, code: 'connection-failed' });
    }
  });
  test('429 is retried a few times (service autoscaling) before it is a fatal quota error', () => {
    expect(cls(CODES.TooManyRequests, { attempt: 2, tokenExpired: false })).toMatchObject({ fatal: false, code: 'quota' });
    expect(cls(CODES.TooManyRequests, { attempt: 3, tokenExpired: false })).toMatchObject({ fatal: true, code: 'quota' });
  });
  test('a rejected token that has expired just needs a fresh one', () => {
    expect(cls(CODES.AuthenticationFailure, { attempt: 0, tokenExpired: true })).toMatchObject({ fatal: false, code: 'oauth-expired' });
  });
});

// ───────────────────────── adapter against the fake SDK ─────────────────────────

describe('azure adapter: key mode', () => {
  test('region key: fromSubscription, language, PCM16 push stream, transcriber with diarize defaults', async () => {
    const h = harness();
    const session = await h.open();
    await flush();
    expect(h.fake.configs).toHaveLength(1);
    const cfg = h.fake.configs[0]!;
    expect(cfg.how).toEqual({ kind: 'subscription', key: 'KEY-1', region: 'westeurope' });
    expect(cfg.speechRecognitionLanguage).toBe('en-US');
    expect(cfg.wordTimestamps).toBe(true);
    expect(cfg.props.get(PROP.SpeechServiceResponse_DiarizeIntermediateResults)).toBe('true');
    expect(cfg.props.has(PROP.Speech_SegmentationSilenceTimeoutMs)).toBe(false);
    expect(h.fake.formats).toEqual([[16000, 16, 1]]);
    const reco = lastReco(h);
    expect(reco.kind).toBe('transcriber');
    expect(reco.started).toBe(true);
    // 0.5 → 16384, -1 → -32768, 1 → 32767, little endian
    h.source.feed(20, 0.5);
    h.source.feed(20, -1);
    h.source.feed(20, 1);
    const samples = h.fake.streams[0]!.samples;
    expect(samples.slice(0, 320).every((s) => s === 16384)).toBe(true);
    expect(samples.slice(320, 640).every((s) => s === -32768)).toBe(true);
    expect(samples.slice(640, 960).every((s) => s === 32767)).toBe(true);
    expect(h.fake.streams[0]!.chunks.every((c) => c.byteLength === 640)).toBe(true);
    await session.close();
  });

  test('endpoint override uses fromEndpoint(url, key); segmentation silence is passed on', async () => {
    const h = harness({ config: { endpoint: 'ws://127.0.0.1:5555/stt/speech/universal/v2', segmentationSilenceMs: 700, diarize: false } });
    const session = await h.open();
    await flush();
    const cfg = h.fake.configs[0]!;
    expect(cfg.how).toEqual({ kind: 'endpoint', url: 'ws://127.0.0.1:5555/stt/speech/universal/v2', key: 'KEY-1' });
    expect(cfg.props.get(PROP.Speech_SegmentationSilenceTimeoutMs)).toBe('700');
    expect(cfg.props.has(PROP.SpeechServiceResponse_DiarizeIntermediateResults)).toBe(false);
    expect(lastReco(h).kind).toBe('recognizer');
    await session.close();
  });

  test('diarize on/off chooses ConversationTranscriber vs SpeechRecognizer', async () => {
    for (const [diarize, kind] of [[true, 'transcriber'], [false, 'recognizer']] as const) {
      const h = harness({ config: { diarize } });
      const s = await h.open();
      await flush();
      expect(lastReco(h).kind).toBe(kind);
      await s.close();
    }
  });

  test('phrase list: vocabulary reaches the recognizer through PhraseListGrammar (both recognizers)', async () => {
    for (const diarize of [true, false]) {
      const vocabulary = ['Anna Müller', 'Anna', '  anna ', 'Kubernetes'];
      const h = harness({ vocabulary, config: { diarize } });
      const s = await h.open();
      await flush();
      expect(lastReco(h).phrases).toEqual(toAzurePhraseList(vocabulary));
      expect(lastReco(h).phrases).toEqual(['Anna Müller', 'Anna', 'Kubernetes']);
      await s.close();
    }
  });

  test('missing/wrong credentials and bad config reject open() with fatal SttErrors', async () => {
    const cases: [Partial<Parameters<typeof harness>[0]>, string][] = [
      [{ credentials: { kind: 'none' } }, 'no-credentials'],
      [{ credentials: { kind: 'oauth', accessToken: 'x', expiresAt: 1 } }, 'no-credentials'],
      [{ credentials: { kind: 'apiKey', apiKey: '  ' } }, 'no-credentials'],
      [{ config: { region: '' } }, 'bad-config'],
    ];
    for (const [over, code] of cases) {
      const h = harness(over);
      const err = await h.open().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SttError);
      expect(err).toMatchObject({ code, fatal: true });
    }
  });
});

describe('azure adapter: events', () => {
  test('interim → final share one segKey, carry speaker labels and times on the source timeline', async () => {
    const h = harness();
    h.source.cursor = 16000 * 10; // the session starts 10 s into the source timeline
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(100);
    const reco = lastReco(h);
    // 100-ns ticks: 1.5 s offset, 0.6 s duration
    reco.interim({ text: 'hello wor', offset: 15_000_000, duration: 6_000_000, speakerId: 'Unknown' });
    reco.interim({ text: 'hello world', offset: 15_000_000, duration: 9_000_000, speakerId: 'Guest-1' });
    reco.final({
      text: 'Hello world.',
      offset: 15_000_000,
      duration: 12_000_000,
      speakerId: 'Guest-1',
      json: JSON.stringify({
        NBest: [{ Display: 'Hello world.', Words: [{ Word: 'hello', Offset: 15_000_000, Duration: 4_000_000, Confidence: 0.9 }, { Word: 'world', Offset: 20_000_000, Duration: 7_000_000 }] }],
      }),
    });
    reco.interim({ text: 'second', offset: 40_000_000, duration: 1_000_000, speakerId: 'Guest-2' });
    reco.final({ text: 'Second one.', offset: 40_000_000, duration: 5_000_000, speakerId: 'Guest-2' });
    await session.close();
    await out.done;

    const i = interims(out.items);
    const f = finals(out.items);
    expect(i.map((e) => e.text)).toEqual(['hello wor', 'hello world', 'second']);
    expect(i[0]!.providerSpeaker).toBeUndefined();
    expect(i[1]!.providerSpeaker).toBe('Guest-1');
    expect(f.map((e) => e.text)).toEqual(['Hello world.', 'Second one.']);
    // one bubble: both interims and the final of the first phrase share a segKey; the second phrase has its own
    expect(new Set([i[0]!.segKey, i[1]!.segKey, f[0]!.segKey]).size).toBe(1);
    expect(i[2]!.segKey).toBe(f[1]!.segKey);
    expect(f[0]!.segKey).not.toBe(f[1]!.segKey);
    expect(f[0]!.segKey.startsWith('g0:')).toBe(true);
    // the link's first sample is source sample 160000 = 10 000 ms
    expect(f[0]).toMatchObject({ providerSpeaker: 'Guest-1', t0: 10_000 + 1500, t1: 10_000 + 1500 + 1200 });
    expect(f[0]!.words).toEqual([
      { text: 'hello', t0: 11_500, t1: 11_900, confidence: 0.9 },
      { text: 'world', t0: 12_000, t1: 12_700 },
    ]);
    expect(f[1]!.words).toBeUndefined();
    expect(f[1]).toMatchObject({ providerSpeaker: 'Guest-2', t0: 14_000 });
  });

  test('plain SpeechRecognizer has no speaker labels', async () => {
    const h = harness({ config: { diarize: false } });
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    const reco = lastReco(h) as FakeRecognizer;
    reco.interim({ text: 'hi' });
    reco.final({ text: 'Hi.' });
    await session.close();
    await out.done;
    expect(finals(out.items)[0]).toMatchObject({ text: 'Hi.' });
    expect(finals(out.items)[0]!.providerSpeaker).toBeUndefined();
  });

  test('a NoMatch result retracts the dangling interim (empty final, same segKey)', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    const reco = lastReco(h);
    reco.interim({ text: 'mmm' });
    reco.final({ text: '' });
    reco.final({ text: '' }); // never shown → skipped
    await session.close();
    await out.done;
    const f = finals(out.items);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ text: '' });
    expect(f[0]!.segKey).toBe(interims(out.items)[0]!.segKey);
  });

  test('status sequence: connecting → live → closed', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    await session.close();
    await out.done;
    expect(statuses(out.items)).toEqual(['connecting', 'live', 'closed']);
  });
});

describe('azure adapter: close and flush', () => {
  test('close() ends the audio stream, stops the recognizer and delivers the phrase the service flushes', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(60, 0.1);
    const reco = lastReco(h);
    const order: string[] = [];
    h.fake.streams[0]!.order = order;
    reco.stopOrder = order;
    reco.interim({ text: 'last wor', speakerId: 'Guest-1' });
    reco.onStop = () => reco.final({ text: 'Last word.', speakerId: 'Guest-1' });
    await session.close();
    await out.done;
    expect(order).toEqual(['push.close', 'stop']);
    expect(finals(out.items).map((e) => e.text)).toEqual(['Last word.']);
    expect(reco.closed).toBe(true);
    expect(h.fake.configs[0]!.closed).toBe(true);
    expect(h.source.subscribers).toBe(0);
    expect(h.fake.streams[0]!.closed).toBe(true);
  });

  test('an unfinished interim is retracted when the session closes', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    lastReco(h).interim({ text: 'dangling' });
    await session.close();
    await out.done;
    expect(finals(out.items).map((e) => e.text)).toEqual(['']);
  });

  test('aborting the signal closes the session', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.abort.abort();
    await out.done;
    expect(statuses(out.items).at(-1)).toBe('closed');
    expect(lastReco(h).closed).toBe(true);
  });
});

describe('azure adapter: errors and reconnect', () => {
  test('authentication failure is fatal: error event with code, then closed, no retry', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    lastReco(h).cancel(CODES.AuthenticationFailure, 'Authentication error (401)');
    await out.done;
    const err = out.items.find((e) => e.type === 'error');
    expect(err).toMatchObject({ type: 'error', fatal: true, code: 'auth' });
    expect(statuses(out.items).at(-1)).toBe('closed');
    await h.clock.advance(60_000);
    expect(h.fake.recos).toHaveLength(1);
  });

  test.each([
    ['BadRequestParameters', CODES.BadRequestParameters, 'bad-request'],
    ['Forbidden', CODES.Forbidden, 'forbidden'],
  ])('%s is fatal', async (_n, code, expected) => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    lastReco(h).cancel(code);
    await out.done;
    expect(out.items.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: expected });
  });

  test('a canceled EndOfStream or CancelledByUser is not an error', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    lastReco(h).cancel(CODES.AuthenticationFailure, 'x', REASON.EndOfStream);
    await flush();
    expect(out.items.some((e) => e.type === 'error')).toBe(false);
    await session.close();
    await out.done;
  });

  test('connection failure: interim retracted, fresh recognizer, audio of the gap replayed, new segKey namespace', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(200, 0.25);
    const first = lastReco(h);
    first.interim({ text: 'half a sent' });
    first.cancel(CODES.ConnectionFailure, 'ws closed');
    await flush();
    expect(first.closed).toBe(true);
    expect(statuses(out.items).at(-1)).toBe('reconnecting');
    expect(out.items.some((e) => e.type === 'error')).toBe(false);
    // the outage: 100 ms of audio the old link never got
    h.source.feed(100, 0.5);
    expect(h.fake.recos).toHaveLength(1);
    await h.clock.advance(600);
    expect(h.fake.recos).toHaveLength(2);
    const second = lastReco(h);
    expect(second).not.toBe(first);
    expect(second.started).toBe(true);
    expect(h.fake.configs).toHaveLength(2);
    const replayed = h.fake.streams[1]!.samples;
    expect(replayed).toHaveLength(1600);
    expect(replayed.every((s) => s === 16384)).toBe(true); // 0.5
    expect(statuses(out.items).at(-1)).toBe('live');
    // the dangling interim was retracted on the old namespace…
    const retract = finals(out.items).find((e) => e.text === '');
    expect(retract?.segKey.startsWith('g0:')).toBe(true);
    expect(retract?.segKey).toBe(interims(out.items)[0]!.segKey);
    // …and the new recognizer's phrases live in g1
    second.interim({ text: 'again' });
    second.final({ text: 'Again.' });
    await session.close();
    await out.done;
    expect(finals(out.items).find((e) => e.text === 'Again.')?.segKey.startsWith('g1:')).toBe(true);
  });

  test('429 is retried, and becomes a fatal quota error only after several attempts', async () => {
    const h = harness();
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    for (let attempt = 0; attempt < 3; attempt++) {
      lastReco(h).cancel(CODES.TooManyRequests, '429');
      await h.clock.advance(500 * 2 ** attempt); // backoff of that retry; the new link is cancelled right away (never "stable")
      expect(out.items.some((e) => e.type === 'error')).toBe(false);
      expect(h.fake.recos).toHaveLength(attempt + 2);
    }
    lastReco(h).cancel(CODES.TooManyRequests, '429');
    await out.done;
    expect(out.items.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'quota' });
  });

  test('SDK start failure is a non-fatal connect failure that is retried', async () => {
    const h = harness();
    let calls = 0;
    const original = h.fake.sdk.ConversationTranscriber;
    h.fake.sdk.ConversationTranscriber = class extends original {
      override startTranscribingAsync(cb?: () => void, err?: (e: string) => void): void {
        if (calls++ === 0) err?.('network down');
        else super.startTranscribingAsync(cb, err);
      }
    };
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    expect(statuses(out.items).at(-1)).toBe('reconnecting');
    await h.clock.advance(600);
    expect(statuses(out.items).at(-1)).toBe('live');
    expect(h.fake.configs[0]!.closed).toBe(true); // the failed attempt cleaned up after itself
    await session.close();
    await out.done;
  });

  test('SDK load failure is non-fatal (offline chunk fetch) and retried', async () => {
    let calls = 0;
    const fake = createFakeSdk();
    const h = harness({
      deps: {
        loadSdk: async () => {
          if (calls++ === 0) throw new Error('Failed to fetch dynamically imported module');
          return fake.sdk;
        },
      },
    });
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    expect(statuses(out.items).at(-1)).toBe('reconnecting');
    await h.clock.advance(600);
    expect(statuses(out.items).at(-1)).toBe('live');
    expect(fake.recos).toHaveLength(1);
    await session.close();
    await out.done;
  });
});

// ───────────────────────── Entra ─────────────────────────

describe('azure adapter: Entra ID', () => {
  const config = { authMode: 'entra', endpoint: ENDPOINT, region: '', tenantId: 't', clientId: 'c', resourceId: RID };

  test('aad# token: fromEndpoint(custom domain) + authorizationToken = aad#<resourceId>#<token>, no key needed', async () => {
    const h = harness({ config, credentials: { kind: 'oauth', accessToken: 'ENTRA-1', expiresAt: 3_600_000 } });
    const session = await h.open();
    await flush();
    const cfg = h.fake.configs[0]!;
    expect(cfg.how).toEqual({ kind: 'endpoint', url: ENDPOINT });
    expect(cfg.authorizationToken).toBe(`aad#${RID}#ENTRA-1`);
    await session.close();
  });

  test('aad# token refresh: 5 min before expiry the live recognizer gets the new token (timer ticking)', async () => {
    const provided: AzureAccessToken[] = [
      { token: 'ENTRA-2', expiresAt: 7_200_000 },
      { token: 'ENTRA-3', expiresAt: 10_800_000 },
    ];
    let calls = 0;
    const h = harness({
      config,
      credentials: { kind: 'oauth', accessToken: 'ENTRA-1', expiresAt: 3_600_000 },
      deps: { tokenProvider: { getAccessToken: async () => provided[calls++]! } },
    });
    const session = await h.open();
    await flush();
    const reco = lastReco(h);
    expect(calls).toBe(0);
    await h.clock.advance(3_600_000 - TOKEN_MIN_VALIDITY_MS);
    expect(calls).toBe(0);
    expect(reco.authorizationToken).toBe('');
    await h.clock.advance(1100);
    expect(calls).toBe(1);
    expect(reco.authorizationToken).toBe(`aad#${RID}#ENTRA-2`);
    await h.clock.advance(3_600_000); // next refresh is due 5 min (+1 s) before the new token's expiry
    expect(calls).toBe(2);
    expect(reco.authorizationToken).toBe(`aad#${RID}#ENTRA-3`);
    await session.close();
    expect(h.clock.pending).toBe(0);
  });

  test('refresh failure → one non-fatal oauth-expired error, the connection stays, retry later succeeds', async () => {
    let fail = true;
    let calls = 0;
    const h = harness({
      config,
      credentials: { kind: 'oauth', accessToken: 'ENTRA-1', expiresAt: 3_600_000 },
      deps: {
        tokenProvider: {
          getAccessToken: async () => {
            calls++;
            if (fail) throw signInRequired();
            return { token: 'ENTRA-9', expiresAt: 9_000_000 };
          },
        },
      },
    });
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    const reco = lastReco(h);
    await h.clock.advance(3_600_000 - TOKEN_MIN_VALIDITY_MS + 1000);
    await h.clock.advance(61_000); // retry also fails
    expect(calls).toBe(2); // first refresh and the retry 60 s later (open() used the vault token)
    const errors = out.items.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ fatal: false, code: 'oauth-expired' });
    expect(reco.closed).toBe(false);
    expect(statuses(out.items).at(-1)).toBe('live');
    fail = false;
    await h.clock.advance(61_000);
    expect(reco.authorizationToken).toBe(`aad#${RID}#ENTRA-9`);
    await session.close();
  });

  test('without resourceId the SDK gets a TokenCredential that serves the cached token and then refreshes through the provider', async () => {
    let calls = 0;
    const h = harness({
      config: { ...config, resourceId: '' },
      credentials: { kind: 'oauth', accessToken: 'ENTRA-1', expiresAt: 3_600_000 },
      deps: { tokenProvider: { getAccessToken: async () => ({ token: `ENTRA-P${++calls}`, expiresAt: 3_600_000 + 3_600_000 }) } },
    });
    const session = await h.open();
    await flush();
    const cfg = h.fake.configs[0]!;
    expect(cfg.how.kind === 'endpoint' && cfg.how.credential).toBeTruthy();
    expect(cfg.authorizationToken).toBe('');
    const credential = (cfg.how as { credential: SdkTokenCredential }).credential;
    expect(await credential.getToken('https://cognitiveservices.azure.com/.default')).toEqual({ token: 'ENTRA-1', expiresOnTimestamp: 3_600_000 });
    expect(calls).toBe(0);
    await h.clock.advance(3_600_000 - TOKEN_MIN_VALIDITY_MS + 1);
    expect(await credential.getToken('https://cognitiveservices.azure.com/.default')).toEqual({ token: 'ENTRA-P1', expiresOnTimestamp: 7_200_000 });
    await session.close();
  });

  test('a stale vault token is replaced through the provider at open(); a failing provider rejects open() with oauth-signin-required', async () => {
    const h = harness({
      config,
      credentials: { kind: 'oauth', accessToken: 'OLD', expiresAt: TOKEN_MIN_VALIDITY_MS - 1 },
      deps: { tokenProvider: { getAccessToken: async () => ({ token: 'NEW', expiresAt: 3_600_000 }) } },
    });
    const session = await h.open();
    await flush();
    expect(h.fake.configs[0]!.authorizationToken).toBe(`aad#${RID}#NEW`);
    await session.close();

    const bad = harness({
      config,
      credentials: { kind: 'oauth', accessToken: 'OLD', expiresAt: 1 },
      deps: { tokenProvider: createAzureTokenProvider({ stored: async () => undefined, silent: async () => undefined, now: () => 0 }) },
    });
    const err = await bad.open().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'oauth-signin-required', fatal: true });
    expect(bad.fake.recos).toHaveLength(0);
  });

  test('no provider: only a fresh vault token works; otherwise sign-in required / no-credentials', async () => {
    const stale = harness({ config, credentials: { kind: 'oauth', accessToken: 'OLD', expiresAt: 1 } });
    expect(await stale.open().catch((e: unknown) => e)).toMatchObject({ code: 'oauth-signin-required', fatal: true });
    const none = harness({ config, credentials: { kind: 'none' } });
    expect(await none.open().catch((e: unknown) => e)).toMatchObject({ code: 'no-credentials', fatal: true });
    const key = harness({ config, credentials: { kind: 'apiKey', apiKey: 'k' } });
    expect(await key.open().catch((e: unknown) => e)).toMatchObject({ code: 'no-credentials', fatal: true });
    const noEndpoint = harness({ config: { ...config, endpoint: '' }, credentials: { kind: 'oauth', accessToken: 'T', expiresAt: 3_600_000 } });
    expect(await noEndpoint.open().catch((e: unknown) => e)).toMatchObject({ code: 'bad-config', fatal: true });
  });

  test('an Entra token that expired while connected: auth failure → reconnect with a new token instead of giving up', async () => {
    let tokens = 0;
    const h = harness({
      config: { ...config, resourceId: '' }, // TokenCredential path: the SDK, not our timer, fetches tokens
      credentials: { kind: 'oauth', accessToken: 'ENTRA-1', expiresAt: 3_600_000 },
      deps: { tokenProvider: { getAccessToken: async () => ({ token: `ENTRA-N${++tokens}`, expiresAt: 3_600_000 * 3 }) } },
    });
    const session = await h.open();
    const out = collect(session.events);
    await flush();
    h.source.feed(20);
    await h.clock.advance(3_700_000);
    lastReco(h).cancel(CODES.AuthenticationFailure, '401');
    await flush();
    expect(out.items.some((e) => e.type === 'error' && e.fatal)).toBe(false);
    await h.clock.advance(1000);
    expect(h.fake.recos).toHaveLength(2);
    const credential = (h.fake.configs[1]!.how as { credential: SdkTokenCredential }).credential;
    expect(await credential.getToken('s')).toEqual({ token: 'ENTRA-N1', expiresOnTimestamp: 3_600_000 * 3 });
    await session.close();
  });
});
