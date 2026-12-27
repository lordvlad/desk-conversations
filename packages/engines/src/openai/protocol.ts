/**
 * OpenAI Realtime *transcription* protocol: configuration, `session.update` payloads, server event parsing,
 * error classification and the client-secret mint. Pure functions + one fetch; no sockets.
 *
 * Sources (verified 2026-12):
 * - https://developers.openai.com/api/docs/guides/realtime-transcription (session shape, append/commit, events)
 * - https://developers.openai.com/api/reference/resources/realtime/client-events (transcription fields per model)
 * - https://developers.openai.com/api/docs/guides/realtime-websocket (browser subprotocols `realtime`,
 *   `openai-insecure-api-key.<client secret>`)
 * - https://developers.openai.com/api/docs/pricing (per-minute prices)
 */
import { SttError } from '../errors';
import { toDeepgramKeyterms, toOpenAiPrompt } from '../vocabulary';

export const OPENAI_MODELS = ['gpt-live-transcribe', 'gpt-transcribe', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'] as const;
export type OpenAiModel = (typeof OPENAI_MODELS)[number];
export const DELAYS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type OpenAiDelay = (typeof DELAYS)[number];
export const AUTH_MODES = ['ephemeral', 'direct'] as const;
export type OpenAiAuthMode = (typeof AUTH_MODES)[number];

export const DEFAULT_MODEL: OpenAiModel = 'gpt-live-transcribe';
export const DEFAULT_DELAY: OpenAiDelay = 'low';
export const DEFAULT_ENDPOINT = 'wss://api.openai.com/v1/realtime';
export const SILENCE_MS = { min: 300, max: 3000, default: 700 } as const;
export const MAX_TURN_SECONDS = { min: 5, max: 60, default: 25 } as const;

/** The realtime API only accepts 24 kHz PCM16 (`audio/pcm`). */
export const OPENAI_SAMPLE_RATE = 24000;

export type OpenAiConfig = {
  model: OpenAiModel;
  delay: OpenAiDelay;
  authMode: OpenAiAuthMode;
  silenceMs: number;
  maxTurnSeconds: number;
  /** `ws(s)://…/realtime` without query and trailing slash */
  endpoint: string;
};

/**
 * `client`: the client appends audio and commits each turn itself (`gpt-live-transcribe`, `gpt-transcribe`: no
 * server VAD). `server`: legacy `gpt-4o*` models with `server_vad` — the server cuts the turns.
 */
export function commitMode(model: OpenAiModel): 'client' | 'server' {
  return model === 'gpt-live-transcribe' || model === 'gpt-transcribe' ? 'client' : 'server';
}

/** Models with `languages` (array) + `keywords`; the legacy ones take a single `language` + `prompt`. */
const usesKeywords = (model: OpenAiModel): boolean => commitMode(model) === 'client';

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function clampNumber(value: unknown, range: { min: number; max: number; default: number }): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.round(n)));
}

/** Validates the raw settings; a malformed `endpoint` is a fatal configuration error. */
export function parseConfig(raw?: Record<string, unknown>): OpenAiConfig {
  const endpointRaw = typeof raw?.endpoint === 'string' ? raw.endpoint.trim() : '';
  const endpoint = (endpointRaw === '' ? DEFAULT_ENDPOINT : endpointRaw).replace(/\/+$/, '');
  if (!/^wss?:\/\/[^\s?#/][^\s?#]*$/i.test(endpoint)) {
    throw new SttError('invalid-endpoint', `Invalid OpenAI endpoint "${endpointRaw}": expected a ws:// or wss:// URL`, { fatal: true });
  }
  return {
    model: pick(OPENAI_MODELS, raw?.model, DEFAULT_MODEL),
    delay: pick(DELAYS, raw?.delay, DEFAULT_DELAY),
    authMode: pick(AUTH_MODES, raw?.authMode, 'ephemeral'),
    silenceMs: clampNumber(raw?.silenceMs, SILENCE_MS),
    maxTurnSeconds: clampNumber(raw?.maxTurnSeconds, MAX_TURN_SECONDS),
    endpoint,
  };
}

/** WebSocket URL of a transcription session (no `model` in the URL, that would create a conversation session). */
export const realtimeUrl = (endpoint: string): string => `${endpoint}?intent=transcription`;

/** `wss://api.openai.com/v1/realtime` → `https://api.openai.com/v1` (REST base for the client-secret mint and the key probe). */
export function apiBase(endpoint: string): string {
  return endpoint.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/realtime$/i, '');
}

/** Host part of the endpoint, shown in the privacy statement. */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(apiBase(endpoint)).host;
  } catch {
    return endpoint;
  }
}

const NO_HINT = new Set(['', 'auto', 'und', 'mul', 'multi']);

/**
 * BCP-47 → language hint. `gpt-live-transcribe`/`gpt-transcribe` accept ISO 639-1 codes, some ISO 639-3 codes and the
 * regional Chinese codes `zh-cn`/`zh-tw`/`zh-hk`; the legacy models only ISO 639-1. `undefined` = send no hint.
 */
export function toLanguageHint(language: string, model: OpenAiModel): string | undefined {
  const parts = language.trim().toLowerCase().replace(/_/g, '-').split('-');
  const primary = parts[0] ?? '';
  if (NO_HINT.has(primary)) return undefined;
  if (!usesKeywords(model)) return /^[a-z]{2}$/.test(primary) ? primary : undefined;
  if (primary === 'zh') {
    const rest = parts.slice(1);
    if (rest.includes('hant') || rest.includes('tw')) return 'zh-tw';
    if (rest.includes('hk')) return 'zh-hk';
    if (rest.includes('hans') || rest.includes('cn')) return 'zh-cn';
  }
  return /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

/** The API rejects the whole `session.update` for a keyword with `<`, `>`, CR or LF: replace them, then dedupe and cap. */
export function toKeywords(terms: readonly string[]): string[] {
  return toDeepgramKeyterms(terms.map((t) => t.replace(/[<>\r\n]+/g, ' ')));
}

/** The `session.update` that configures a transcription session. */
export function buildSessionUpdate(cfg: OpenAiConfig, language: string, vocabulary: readonly string[] = []): Record<string, unknown> {
  const transcription: Record<string, unknown> = { model: cfg.model };
  const hint = toLanguageHint(language, cfg.model);
  let turnDetection: Record<string, unknown> | null = null;
  if (usesKeywords(cfg.model)) {
    if (hint) transcription.languages = [hint];
    const keywords = toKeywords(vocabulary);
    if (keywords.length > 0) transcription.keywords = keywords;
    if (cfg.model === 'gpt-live-transcribe') transcription.delay = cfg.delay;
  } else {
    if (hint) transcription.language = hint;
    const prompt = toOpenAiPrompt(vocabulary, language);
    if (prompt !== '') transcription.prompt = prompt;
    turnDetection = { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: cfg.silenceMs };
  }
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: { input: { format: { type: 'audio/pcm', rate: OPENAI_SAMPLE_RATE }, transcription, turn_detection: turnDetection } },
    },
  };
}

// ───────────────────────── server events ─────────────────────────

export type ProviderError = { type?: string; code?: string; message?: string };

export type ServerEvent =
  | { type: 'session.created' }
  | { type: 'session.updated' }
  | { type: 'committed'; itemId: string }
  | { type: 'delta'; itemId: string; delta: string }
  | { type: 'completed'; itemId: string; transcript: string }
  | { type: 'failed'; itemId: string; error: ProviderError }
  | { type: 'speech.started'; itemId?: string; audioStartMs?: number }
  | { type: 'speech.stopped'; itemId?: string; audioEndMs?: number }
  | { type: 'error'; error: ProviderError }
  | { type: 'other' };

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function providerError(v: unknown): ProviderError {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const out: ProviderError = {};
  const type = str(o.type);
  const code = str(o.code);
  const message = str(o.message);
  if (type !== undefined) out.type = type;
  if (code !== undefined) out.code = code;
  if (message !== undefined) out.message = message;
  return out;
}

/** `undefined` for frames that are not JSON objects with a string `type` (binary frames, garbage). */
export function parseServerEvent(data: unknown): ServerEvent | undefined {
  if (typeof data !== 'string') return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const e = raw as Record<string, unknown>;
  const type = str(e.type);
  if (type === undefined) return undefined;
  const itemId = str(e.item_id);
  switch (type) {
    case 'session.created':
    case 'session.updated':
      return { type };
    case 'input_audio_buffer.committed':
      return itemId ? { type: 'committed', itemId } : { type: 'other' };
    case 'conversation.item.input_audio_transcription.delta':
      return itemId ? { type: 'delta', itemId, delta: str(e.delta) ?? '' } : { type: 'other' };
    case 'conversation.item.input_audio_transcription.completed':
      return itemId ? { type: 'completed', itemId, transcript: str(e.transcript) ?? '' } : { type: 'other' };
    case 'conversation.item.input_audio_transcription.failed':
      return itemId ? { type: 'failed', itemId, error: providerError(e.error) } : { type: 'other' };
    case 'input_audio_buffer.speech_started': {
      const ev: ServerEvent = { type: 'speech.started' };
      if (itemId) ev.itemId = itemId;
      const ms = num(e.audio_start_ms);
      if (ms !== undefined) ev.audioStartMs = ms;
      return ev;
    }
    case 'input_audio_buffer.speech_stopped': {
      const ev: ServerEvent = { type: 'speech.stopped' };
      if (itemId) ev.itemId = itemId;
      const ms = num(e.audio_end_ms);
      if (ms !== undefined) ev.audioEndMs = ms;
      return ev;
    }
    case 'error':
      return { type: 'error', error: providerError(e.error) };
    default:
      return { type: 'other' };
  }
}

// ───────────────────────── error classification ─────────────────────────

export type ErrorVerdict =
  | { action: 'ignore' }
  /** give up: bad key, no quota, unusable configuration */
  | { action: 'fatal'; code: string }
  /** the session is over, reconnect (and replay) */
  | { action: 'reconnect'; code: string }
  /** report to the user, keep the session */
  | { action: 'notify'; code: string };

/**
 * Maps a Realtime `error` event. The reference documents `type`/`code`/`message`/`param` but no code list, so the
 * codes below are the ones OpenAI returns in practice (`invalid_api_key`, `insufficient_quota`,
 * `rate_limit_exceeded`, `session_expired`, `input_audio_buffer_commit_empty`, `model_not_found`, `server_error`).
 * `setup` = the `session.update` has not been acknowledged yet: any other request error then means the settings
 * were rejected, which no retry fixes.
 */
export function classifyServerError(err: ProviderError, setup: boolean): ErrorVerdict {
  const code = (err.code ?? '').toLowerCase();
  const type = (err.type ?? '').toLowerCase();
  if (code === 'input_audio_buffer_commit_empty') return { action: 'ignore' };
  if (code === 'session_expired') return { action: 'reconnect', code: 'session-expired' };
  if (type === 'authentication_error' || /api_key|client_secret|authentication|unauthori[sz]ed/.test(code)) return { action: 'fatal', code: 'auth' };
  if (/insufficient_quota|billing|quota_exceeded/.test(code)) return { action: 'fatal', code: 'quota' };
  if (code === 'rate_limit_exceeded' || type === 'rate_limit_error' || type === 'tokens' || type === 'requests') return { action: 'notify', code: 'rate-limit' };
  if (/model_not_found|model_not_supported|unsupported_model|invalid_model/.test(code)) return { action: 'fatal', code: 'model-not-available' };
  if (type === 'server_error' || code === 'server_error') return { action: 'reconnect', code: 'server-error' };
  if (setup) return { action: 'fatal', code: 'invalid-request' };
  return { action: 'notify', code: 'provider-error' };
}

/** Close codes that mean "do not retry": policy violations and application-level 4xxx rejections. */
export function classifyClose(code: number): { fatal: boolean; code: string } | undefined {
  if (code === 4401 || code === 4403) return { fatal: true, code: 'auth' };
  if (code === 1008 || (code >= 4400 && code <= 4499)) return { fatal: true, code: 'rejected' };
  return undefined;
}

// ───────────────────────── pricing ─────────────────────────

/** USD per audio minute (https://developers.openai.com/api/docs/pricing); the `gpt-4o*` rows are OpenAI's per-minute estimates of token pricing. */
export const PRICE_PER_MINUTE: Record<OpenAiModel, number> = {
  'gpt-live-transcribe': 0.017,
  'gpt-transcribe': 0.0045,
  'gpt-4o-transcribe': 0.006,
  'gpt-4o-mini-transcribe': 0.003,
};

// ───────────────────────── client secret ─────────────────────────

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Reasons that make the caller fall back to the user's own key (the mint is merely unavailable, the key is not known to be bad). */
export const MINT_FALLBACK_CODES: ReadonlySet<string> = new Set(['mint-unreachable', 'mint-invalid']);

/**
 * `POST /v1/realtime/client_secrets` with the user's key → short-lived client secret for the WebSocket subprotocol.
 * Network/CORS failures and a missing endpoint throw a non-fatal `mint-unreachable`/`mint-invalid` error (see
 * {@link MINT_FALLBACK_CODES}); 401/403 and quota problems are fatal; other 4xx are rejected settings (fatal); 429/5xx retry.
 */
export async function mintClientSecret(opts: {
  fetch: FetchLike;
  endpoint: string;
  apiKey: string;
  model: OpenAiModel;
  signal?: AbortSignal;
}): Promise<string> {
  const url = `${apiBase(opts.endpoint)}/realtime/client_secrets`;
  let res: Response;
  try {
    res = await opts.fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: { type: 'transcription', audio: { input: { transcription: { model: opts.model } } } } }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (cause) {
    throw new SttError('mint-unreachable', 'The client-secret endpoint could not be reached', { cause });
  }
  if (res.ok) {
    let value: unknown;
    try {
      value = ((await res.json()) as { value?: unknown } | null)?.value;
    } catch {
      value = undefined;
    }
    if (typeof value !== 'string' || value === '') throw new SttError('mint-invalid', 'The client-secret response has no value');
    return value;
  }
  const body = (await res.json().catch(() => undefined)) as { error?: { code?: unknown; message?: unknown } } | undefined;
  const providerCode = typeof body?.error?.code === 'string' ? body.error.code : '';
  const message = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${res.status}`;
  if (res.status === 401 || res.status === 403) throw new SttError('auth', message, { fatal: true });
  if (res.status === 404 || res.status === 405) throw new SttError('mint-invalid', `The endpoint has no client-secret route (HTTP ${res.status})`);
  if (res.status === 429) {
    if (providerCode === 'insufficient_quota') throw new SttError('quota', message, { fatal: true });
    throw new SttError('rate-limit', message);
  }
  if (res.status >= 500) throw new SttError('connect-failed', message);
  throw new SttError('invalid-request', message, { fatal: true });
}

/** Authenticated probe used to tell a rejected key from a network problem after a failed handshake. */
export async function probeKey(fetchFn: FetchLike, endpoint: string, apiKey: string, signal?: AbortSignal): Promise<'ok' | 'unauthorized' | 'unreachable'> {
  try {
    const res = await fetchFn(`${apiBase(endpoint)}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      ...(signal ? { signal } : {}),
    });
    if (res.status === 401 || res.status === 403) return 'unauthorized';
    return res.ok ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}
