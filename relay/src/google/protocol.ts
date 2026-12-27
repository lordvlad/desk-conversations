/**
 * Pure mapping helpers for the Google STT v2 proxy: wire messages (browser <-> relay JSON) and the gRPC
 * request/response shapes produced by `@grpc/proto-loader` (`keepCase: false`, `longs: String`, `enums: String`,
 * `defaults: false`, `oneofs: true`). No I/O, no logging.
 */

/** Hard limit of the API is 25 KB per request; stay well below it. Even, so PCM16 samples are never split. */
export const MAX_AUDIO_CHUNK_BYTES = 15_000;
/** Boost applied to every adaptation phrase (the API accepts 0..20; Google recommends starting around 10). */
export const PHRASE_BOOST = 10;
const MAX_PHRASES = 1000;
const MAX_LANGUAGE_CODES = 20;

// ---------------------------------------------------------------- client -> relay

export type StartMessage = {
  accessToken: string;
  projectId: string;
  location: string;
  recognizer: string;
  languageCodes: string[];
  model: string;
  sampleRateHertz: number;
  interimResults: boolean;
  phrases: string[];
  voiceActivityEvents: boolean;
};

export type ParsedStart = { ok: true; start: StartMessage } | { ok: false; message: string };

const LOCATION = /^[a-z][a-z0-9-]{0,30}$/;
const RECOGNIZER = /^[A-Za-z0-9_-]{1,63}$/;
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MODEL = /^[A-Za-z0-9_.-]{1,64}$/;
const LANGUAGE = /^[A-Za-z0-9-]{2,20}$/;
const TOKEN = /^[\x21-\x7e]{1,4096}$/;

/**
 * Validate the first client frame. `location`, `projectId` and `recognizer` end up in the gRPC host name and
 * the recognizer resource path, so they are checked against strict patterns (no host/path injection).
 */
export function parseStartMessage(text: string): ParsedStart {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: 'first frame must be a JSON start message' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('first frame must be a JSON object');
  const o = raw as Record<string, unknown>;
  if (o.type !== 'start') return bad('first frame must have type "start"');

  const accessToken = o.accessToken;
  if (typeof accessToken !== 'string' || !TOKEN.test(accessToken)) return bad('accessToken is missing or malformed');
  const projectId = o.projectId;
  if (typeof projectId !== 'string' || !PROJECT.test(projectId)) return bad('projectId is missing or malformed');
  const location = o.location;
  if (typeof location !== 'string' || !LOCATION.test(location)) return bad('location is missing or malformed');
  const recognizer = o.recognizer === undefined || o.recognizer === '' ? '_' : o.recognizer;
  if (typeof recognizer !== 'string' || !RECOGNIZER.test(recognizer)) return bad('recognizer is malformed');

  const languageCodes = o.languageCodes;
  if (
    !Array.isArray(languageCodes) ||
    languageCodes.length === 0 ||
    languageCodes.length > MAX_LANGUAGE_CODES ||
    !languageCodes.every((l): l is string => typeof l === 'string' && LANGUAGE.test(l))
  ) {
    return bad('languageCodes must be a non-empty array of language codes');
  }
  const model = o.model;
  if (typeof model !== 'string' || !MODEL.test(model)) return bad('model is missing or malformed');

  const sampleRateHertz = o.sampleRateHertz === undefined ? 16000 : o.sampleRateHertz;
  if (typeof sampleRateHertz !== 'number' || !Number.isInteger(sampleRateHertz) || sampleRateHertz < 8000 || sampleRateHertz > 48000) {
    return bad('sampleRateHertz must be an integer between 8000 and 48000');
  }

  const interimResults = optionalBoolean(o.interimResults, true);
  const voiceActivityEvents = optionalBoolean(o.voiceActivityEvents, false);
  if (interimResults === undefined || voiceActivityEvents === undefined) return bad('interimResults/voiceActivityEvents must be booleans');

  let phrases: string[] = [];
  if (o.phrases !== undefined) {
    if (!Array.isArray(o.phrases) || !o.phrases.every((p) => typeof p === 'string')) return bad('phrases must be an array of strings');
    phrases = (o.phrases as string[]).map((p) => p.trim()).filter((p) => p.length > 0 && p.length <= 100).slice(0, MAX_PHRASES);
  }

  return {
    ok: true,
    start: { accessToken, projectId, location, recognizer, languageCodes, model, sampleRateHertz, interimResults, phrases, voiceActivityEvents },
  };
}

function bad(message: string): ParsedStart {
  return { ok: false, message };
}

function optionalBoolean(v: unknown, fallback: boolean): boolean | undefined {
  if (v === undefined) return fallback;
  return typeof v === 'boolean' ? v : undefined;
}

export function isStopMessage(text: string): boolean {
  try {
    const o: unknown = JSON.parse(text);
    return typeof o === 'object' && o !== null && 'type' in o && o.type === 'stop';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- relay <-> gRPC

export type GoogleHostTarget = { address: string };

/** `speech.googleapis.com:443` for `global`, else `{location}-speech.googleapis.com:443`. */
export function googleAddress(location: string): string {
  return location === 'global' ? 'speech.googleapis.com:443' : `${location}-speech.googleapis.com:443`;
}

export function recognizerPath(start: Pick<StartMessage, 'projectId' | 'location' | 'recognizer'>): string {
  return `projects/${start.projectId}/locations/${start.location}/recognizers/${start.recognizer}`;
}

export type GrpcStreamingRequest =
  | {
      recognizer: string;
      streamingConfig: {
        config: {
          explicitDecodingConfig: { encoding: 'LINEAR16'; sampleRateHertz: number; audioChannelCount: number };
          languageCodes: string[];
          model: string;
          features: { enableAutomaticPunctuation: boolean; enableWordTimeOffsets: boolean };
          adaptation?: { phraseSets: { inlinePhraseSet: { phrases: { value: string; boost: number }[] } }[] };
        };
        streamingFeatures: { interimResults: boolean; enableVoiceActivityEvents: boolean };
      };
    }
  | { audio: Uint8Array };

/** The first gRPC request: recognizer path + streaming config (explicit LINEAR16 mono). */
export function buildConfigRequest(start: StartMessage): Extract<GrpcStreamingRequest, { recognizer: string }> {
  const config: Extract<GrpcStreamingRequest, { recognizer: string }>['streamingConfig']['config'] = {
    explicitDecodingConfig: { encoding: 'LINEAR16', sampleRateHertz: start.sampleRateHertz, audioChannelCount: 1 },
    languageCodes: start.languageCodes,
    model: start.model,
    features: { enableAutomaticPunctuation: true, enableWordTimeOffsets: true },
  };
  if (start.phrases.length > 0) {
    config.adaptation = {
      phraseSets: [{ inlinePhraseSet: { phrases: start.phrases.map((value) => ({ value, boost: PHRASE_BOOST })) } }],
    };
  }
  return {
    recognizer: recognizerPath(start),
    streamingConfig: {
      config,
      streamingFeatures: { interimResults: start.interimResults, enableVoiceActivityEvents: start.voiceActivityEvents },
    },
  };
}

/** `google.protobuf.Duration` as decoded with `longs: String`. */
export type GrpcDuration = { seconds?: string | number | { toString(): string }; nanos?: number };

export function durationToMs(d: GrpcDuration | null | undefined): number | undefined {
  if (!d) return undefined;
  const seconds = d.seconds === undefined ? 0 : Number(d.seconds);
  return Math.round(seconds * 1000 + (d.nanos ?? 0) / 1e6);
}

export type GrpcWord = { startOffset?: GrpcDuration | null; endOffset?: GrpcDuration | null; word?: string; speakerLabel?: string };
export type GrpcResult = {
  alternatives?: { transcript?: string; words?: GrpcWord[] }[];
  isFinal?: boolean;
  stability?: number;
  resultEndOffset?: GrpcDuration | null;
  channelTag?: number;
  languageCode?: string;
};
export type GrpcStreamingResponse = { results?: GrpcResult[] };

export type ResultMessage = {
  type: 'result';
  text: string;
  isFinal: boolean;
  stability?: number;
  startMs?: number;
  endMs?: number;
  speakerLabel?: string;
  languageCode?: string;
  channelTag?: number;
};

/**
 * One `result` message per StreamingRecognitionResult, using `alternatives[0]`. Results without an alternative
 * are skipped. `startMs` = first word `start_offset`, `endMs` = `result_end_offset` (falls back to the last
 * word's end), `speakerLabel` = first word's label. Optional fields are omitted when the service left them at
 * their proto3 default (stability 0, channelTag 0, empty strings).
 */
export function mapResponse(response: GrpcStreamingResponse): ResultMessage[] {
  const out: ResultMessage[] = [];
  for (const r of response.results ?? []) {
    const alt = r.alternatives?.[0];
    if (!alt) continue;
    const msg: ResultMessage = { type: 'result', text: alt.transcript ?? '', isFinal: r.isFinal === true };
    if (r.stability) msg.stability = Math.round(r.stability * 1e4) / 1e4; // float32 on the wire -> drop the noise
    const words = alt.words ?? [];
    const first = words[0];
    const last = words[words.length - 1];
    const startMs = durationToMs(first?.startOffset);
    if (startMs !== undefined) msg.startMs = startMs;
    const endMs = durationToMs(r.resultEndOffset) ?? durationToMs(last?.endOffset);
    if (endMs !== undefined) msg.endMs = endMs;
    if (first?.speakerLabel) msg.speakerLabel = first.speakerLabel;
    if (r.languageCode) msg.languageCode = r.languageCode;
    if (r.channelTag) msg.channelTag = r.channelTag;
    out.push(msg);
  }
  return out;
}

// ---------------------------------------------------------------- errors

export type ErrorMessage = { type: 'error'; message: string; code: string; fatal: boolean };

/** gRPC status codes (https://grpc.github.io/grpc/core/md_doc_statuscodes.html) -> relay error code/fatality. */
const STATUS_MAP: Record<number, { code: string; fatal: boolean }> = {
  1: { code: 'cancelled', fatal: false },
  3: { code: 'invalid-argument', fatal: true },
  4: { code: 'deadline-exceeded', fatal: false },
  5: { code: 'not-found', fatal: true },
  7: { code: 'permission-denied', fatal: true },
  8: { code: 'resource-exhausted', fatal: false },
  9: { code: 'failed-precondition', fatal: true },
  10: { code: 'aborted', fatal: false },
  11: { code: 'stream-limit', fatal: false },
  12: { code: 'unimplemented', fatal: true },
  14: { code: 'unavailable', fatal: false },
  16: { code: 'unauthenticated', fatal: true },
};

/** Error frame for a gRPC status. `secrets` (e.g. the access token) are scrubbed from the message. */
export function mapGrpcError(status: { code: number; details?: string }, secrets: readonly string[] = []): ErrorMessage {
  const { code, fatal } = STATUS_MAP[status.code] ?? { code: 'internal', fatal: false };
  let message = status.details && status.details.length > 0 ? status.details : `gRPC status ${status.code}`;
  for (const s of secrets) if (s.length > 0) message = message.split(s).join('[redacted]');
  return { type: 'error', message: message.slice(0, 500), code, fatal };
}
