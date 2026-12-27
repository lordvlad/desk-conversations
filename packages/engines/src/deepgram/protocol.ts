/**
 * Deepgram live-transcription wire protocol (`wss://api.deepgram.com/v1/listen`), pure functions only.
 *
 * Sources (checked 2026-12):
 * - https://developers.deepgram.com/reference/speech-to-text/listen-streaming (query parameters, message shapes)
 * - https://developers.deepgram.com/docs/using-the-sec-websocket-protocol (browser auth: `Sec-WebSocket-Protocol: token, <key>`)
 * - https://developers.deepgram.com/docs/diarization (`diarize_model`; `diarize` is deprecated)
 * - https://developers.deepgram.com/docs/keyterm (repeat `keyterm`; 500-token limit per request)
 * - https://developers.deepgram.com/docs/models-languages-overview#nova-3 (language codes)
 */
import { toDeepgramKeyterms } from '../vocabulary';
import { SttError } from '../errors';

export const DEEPGRAM_HOST_US = 'api.deepgram.com';
export const DEEPGRAM_HOST_EU = 'api.eu.deepgram.com';

/** Nova-3 monolingual language codes (docs table "Nova-3 → Monolingual"). */
export const NOVA3_LANGUAGES: readonly string[] = [
  ...new Set(
    (
      'ab ady af af-ZA ak sq am ar ar-AE ar-SA ar-QA ar-KW ar-SY ar-LB ar-PS ar-JO ar-EG ar-SD ar-TD ar-MA ar-DZ ar-TN ' +
      'ar-IQ ar-IR hy as as-IN az eu be bn brx bs bg ca ckb zh-HK zh zh-CN zh-Hans zh-TW zh-Hant hr cs cs-CZ da da-DK ' +
      'dv nl mhr en en-US en-AU en-GB en-IN en-NZ et fi nl-BE fr fr-CA gl ka ka-GE de de-DE de-AT de-CH el gu gu-IN ha ' +
      'he hi hu is is-IS id it ja kbd kab kln kn ks kk kk-KZ rw kok ko ko-KR ky lv lt lg luo mk ms ml mr mn ne kmr no ' +
      'or ps ps-AF fa pl pt pt-BR pt-PT pa pa-IN ro ru sat sr sd si sk sl nr es es-419 sw sv sv-SE tl dav ta te th ' +
      'th-TH tn tr tr-TR uk ur ug uz uz-UZ ve vi cy fy yo zu'
    ).split(' '),
  ),
];

/** App/ISO codes that Deepgram spells differently. */
const LANGUAGE_ALIASES: Record<string, string> = { nb: 'no', nn: 'no', iw: 'he', fil: 'tl', in: 'id' };

const byLowercase = new Map(NOVA3_LANGUAGES.map((code) => [code.toLowerCase(), code]));

/**
 * Maps a BCP-47 tag to the code Deepgram expects: an exact (case-insensitive) match keeps its region variant
 * (`de-DE`, `en-US`, `pt-BR`), otherwise the base language is used (`de-LI` → `de`). `undefined` = not supported.
 */
export function toDeepgramLanguage(tag: string): string | undefined {
  const normalized = tag.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return undefined;
  const exact = byLowercase.get(normalized);
  if (exact) return exact;
  const base = normalized.split('-')[0] ?? '';
  const aliased = LANGUAGE_ALIASES[base] ?? base;
  return byLowercase.get(aliased);
}

// ───────────────────────── config ─────────────────────────

export type DeepgramConfig = {
  model: 'nova-3' | 'nova-2';
  multilingual: boolean;
  diarize: boolean;
  smartFormat: boolean;
  endpointingMs: number;
  region: 'us' | 'eu';
  endpoint: string;
};

export const ENDPOINTING_MIN_MS = 10;
export const ENDPOINTING_MAX_MS = 2000;

/** Reads the free-form engine config defensively (it is user-editable JSON). */
export function readConfig(raw: Record<string, unknown> | undefined): DeepgramConfig {
  const c = raw ?? {};
  const ms = typeof c.endpointingMs === 'number' && Number.isFinite(c.endpointingMs) ? Math.round(c.endpointingMs) : 300;
  return {
    model: c.model === 'nova-2' ? 'nova-2' : 'nova-3',
    multilingual: c.multilingual === true,
    diarize: c.diarize !== false,
    smartFormat: c.smartFormat !== false,
    endpointingMs: Math.min(ENDPOINTING_MAX_MS, Math.max(ENDPOINTING_MIN_MS, ms)),
    region: c.region === 'eu' ? 'eu' : 'us',
    endpoint: typeof c.endpoint === 'string' ? c.endpoint.trim() : '',
  };
}

export type Endpoint = {
  /** WebSocket URL of the listen endpoint, without query */
  listenUrl: string;
  /** authenticated cheap GET used to tell "bad key" from "network down" after a failed handshake */
  probeUrl: string;
  host: string;
  /** which privacy statement applies */
  kind: 'us' | 'eu' | 'custom';
};

/**
 * `endpoint` (whole base, `ws://`/`wss://`/`http(s)://`, optional path) wins over `region`. A bare origin gets the
 * standard `/v1/listen` path; an explicit path (self-hosted behind a prefix) is kept.
 */
export function resolveEndpoint(cfg: Pick<DeepgramConfig, 'region' | 'endpoint'>): Endpoint {
  if (cfg.endpoint === '') {
    const host = cfg.region === 'eu' ? DEEPGRAM_HOST_EU : DEEPGRAM_HOST_US;
    return {
      listenUrl: `wss://${host}/v1/listen`,
      probeUrl: `https://${host}/v1/auth/token`,
      host,
      kind: cfg.region === 'eu' ? 'eu' : 'us',
    };
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(cfg.endpoint) ? cfg.endpoint : `wss://${cfg.endpoint}`);
  } catch (e) {
    throw new SttError('invalid-endpoint', `Invalid Deepgram endpoint "${cfg.endpoint}"`, { fatal: true, cause: e });
  }
  const secure = url.protocol === 'wss:' || url.protocol === 'https:';
  if (!secure && url.protocol !== 'ws:' && url.protocol !== 'http:') {
    throw new SttError('invalid-endpoint', `Unsupported endpoint protocol "${url.protocol}"`, { fatal: true });
  }
  const path = url.pathname.replace(/\/+$/, '');
  const listenPath = path === '' ? '/v1/listen' : path;
  const restPath = listenPath.endsWith('/listen') ? `${listenPath.slice(0, -'/listen'.length)}/auth/token` : '/v1/auth/token';
  const host = url.host;
  const kind = url.hostname === DEEPGRAM_HOST_US ? 'us' : url.hostname === DEEPGRAM_HOST_EU ? 'eu' : 'custom';
  return {
    listenUrl: `${secure ? 'wss' : 'ws'}://${host}${listenPath}`,
    probeUrl: `${secure ? 'https' : 'http'}://${host}${restPath}`,
    host,
    kind,
  };
}

// ───────────────────────── query ─────────────────────────

/**
 * Deepgram rejects a connection whose `keyterm` parameters exceed 500 tokens in total. There is no tokenizer in the
 * browser, so this is a deliberately pessimistic estimate (one token per 3 characters, at least one per term, +1
 * per term for the parameter boundary) against a 450-token budget.
 */
export const KEYTERM_TOKEN_BUDGET = 450;

export function estimateKeytermTokens(term: string): number {
  return Math.max(1, Math.ceil([...term].length / 3)) + 1;
}

export function keytermsWithinBudget(terms: readonly string[] | undefined): string[] {
  if (!terms?.length) return [];
  const out: string[] = [];
  let used = 0;
  for (const term of toDeepgramKeyterms(terms)) {
    const cost = estimateKeytermTokens(term);
    if (used + cost > KEYTERM_TOKEN_BUDGET) continue; // a shorter later term may still fit
    used += cost;
    out.push(term);
  }
  return out;
}

export type QueryInput = {
  config: DeepgramConfig;
  /** already mapped with {@link toDeepgramLanguage}, ignored with `multilingual` */
  language: string;
  vocabulary?: readonly string[];
};

/** The query string of the listen URL (without `?`). Keys and values are percent-encoded by `URLSearchParams`. */
export function buildQuery({ config, language, vocabulary }: QueryInput): string {
  const q = new URLSearchParams();
  q.set('model', config.model);
  q.set('language', config.multilingual ? 'multi' : language);
  q.set('encoding', 'linear16');
  q.set('sample_rate', '16000');
  q.set('channels', '1');
  q.set('interim_results', 'true');
  q.set('punctuate', 'true');
  q.set('smart_format', String(config.smartFormat));
  // `diarize` is deprecated and must not be combined with `diarize_model` (the request would be rejected)
  if (config.diarize) q.set('diarize_model', 'latest');
  q.set('endpointing', String(config.endpointingMs));
  q.set('utterance_end_ms', '1000');
  q.set('vad_events', 'false');
  // keyterm prompting is a Nova-3 feature (older models use the unrelated `keywords` syntax)
  if (config.model === 'nova-3') for (const term of keytermsWithinBudget(vocabulary)) q.append('keyterm', term);
  return q.toString();
}

/** Sec-WebSocket-Protocol tokens must be RFC 7230 `token`s; anything else makes `new WebSocket` throw a SyntaxError. */
export function isValidApiKey(key: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key);
}

// ───────────────────────── messages ─────────────────────────

export type DgWord = {
  word: string;
  start: number;
  end: number;
  confidence?: number;
  punctuated_word?: string;
  speaker?: number;
};

export type DgResults = {
  type: 'Results';
  /** seconds since the start of the stream: start of the audio chunk this result covers */
  start: number;
  duration: number;
  isFinal: boolean;
  speechFinal: boolean;
  transcript: string;
  confidence?: number;
  words: DgWord[];
};

export type DgMessage =
  | DgResults
  | { type: 'Error'; variant: string; description: string }
  | { type: 'Ignored'; kind: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function parseWord(raw: unknown): DgWord | undefined {
  if (!isRecord(raw) || typeof raw.word !== 'string') return undefined;
  const w: DgWord = { word: raw.word, start: num(raw.start), end: num(raw.end) };
  if (typeof raw.confidence === 'number') w.confidence = raw.confidence;
  if (typeof raw.punctuated_word === 'string' && raw.punctuated_word !== '') w.punctuated_word = raw.punctuated_word;
  if (typeof raw.speaker === 'number' && Number.isInteger(raw.speaker)) w.speaker = raw.speaker;
  return w;
}

/**
 * Parses one text frame. `Metadata`, `UtteranceEnd`, `SpeechStarted`, `Warning`, `ConfigureSuccess/Failure` and
 * unknown types are `Ignored` (the adapter does not use them: finals come from `is_final`, and `UtteranceEnd`
 * only repeats what `is_final` already delivered). Unparsable frames are `Ignored` too.
 */
export function parseMessage(text: string): DgMessage {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { type: 'Ignored', kind: 'unparsable' };
  }
  if (!isRecord(raw) || typeof raw.type !== 'string') return { type: 'Ignored', kind: 'unknown' };
  if (raw.type === 'Error') {
    const description = typeof raw.description === 'string' ? raw.description : typeof raw.message === 'string' ? raw.message : 'Deepgram reported an error';
    return { type: 'Error', variant: typeof raw.variant === 'string' ? raw.variant : 'Unknown', description };
  }
  if (raw.type !== 'Results') return { type: 'Ignored', kind: raw.type };
  const channel = isRecord(raw.channel) ? raw.channel : undefined;
  const alternatives = channel && Array.isArray(channel.alternatives) ? channel.alternatives : [];
  const alt = isRecord(alternatives[0]) ? alternatives[0] : undefined;
  const words = (alt && Array.isArray(alt.words) ? alt.words : []).map(parseWord).filter((w): w is DgWord => w !== undefined);
  const results: DgResults = {
    type: 'Results',
    start: num(raw.start),
    duration: num(raw.duration),
    isFinal: raw.is_final === true,
    speechFinal: raw.speech_final === true,
    transcript: typeof alt?.transcript === 'string' ? alt.transcript : '',
    words,
  };
  if (typeof alt?.confidence === 'number') results.confidence = alt.confidence;
  return results;
}

// ───────────────────────── speaker runs ─────────────────────────

export type Run = { speaker: number | undefined; words: DgWord[] };

/** Contiguous runs of words by `speaker`; without speaker labels (or without words) a single run. */
export function speakerRuns(words: readonly DgWord[]): Run[] {
  const runs: Run[] = [];
  for (const w of words) {
    const last = runs[runs.length - 1];
    if (last && last.speaker === w.speaker) last.words.push(w);
    else runs.push({ speaker: w.speaker, words: [w] });
  }
  return runs;
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

export const wordText = (w: DgWord): string => w.punctuated_word ?? w.word;

/** Words → text; scripts written without spaces (Chinese, Japanese, Thai) are not separated. */
export function joinWords(words: readonly DgWord[]): string {
  let out = '';
  let prev = '';
  for (const w of words) {
    const t = wordText(w);
    if (out !== '' && !(UNSPACED.test(prev.slice(-1)) && UNSPACED.test(t.charAt(0)))) out += ' ';
    out += t;
    prev = t;
  }
  return out;
}

/** segKey of run `k` of the chunk starting at `startMs` (run 0 keeps the plain key so interim and final always match). */
export const runKey = (startMs: number, k: number): string => (k === 0 ? `${startMs}` : `${startMs}.${k}`);
