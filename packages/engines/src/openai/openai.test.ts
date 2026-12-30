import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AudioSourceHandle } from '@dc/audio';
import type { Server, ServerWebSocket } from 'bun';
import { collect, FakeClock, statuses } from '../testing';
import type { OpenOptions, SttEvent, SttSession } from '../types';
import { toOpenAiPrompt } from '../vocabulary';
import { createOpenAiEngine, openaiEngine, type OpenAiDeps } from './index';
import {
  apiBase,
  buildSessionUpdate,
  classifyClose,
  classifyServerError,
  endpointHost,
  mintClientSecret,
  parseConfig,
  parseServerEvent,
  toKeywords,
  toLanguageHint,
  type FetchLike,
} from './protocol';

const MS = 16;
const KEY = 'sk-user';

// ───────────────────────── synthetic audio ─────────────────────────

function noise(ms: number, seed = 1): Float32Array {
  const out = new Float32Array(ms * MS);
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 0xffffffff) * 2 - 1) * 0.002;
  }
  return out;
}

function tone(ms: number, hz = 220): Float32Array {
  const out = new Float32Array(ms * MS);
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / 16000);
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** a short utterance followed by enough silence to end the turn */
const utterance = (speechMs = 800, lead = 500, tail = 1500, seed = 1): Float32Array => concat(noise(lead, seed), tone(speechMs), noise(tail, seed + 1));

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
  /** 20 ms frames out of `signal`, reusing one buffer like the real bus */
  feed(signal: Float32Array): void {
    const frame = new Float32Array(320);
    for (let i = 0; i + 320 <= signal.length; i += 320) {
      frame.set(signal.subarray(i, i + 320));
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

async function until(cond: () => boolean, what = 'condition', ms = 4000): Promise<void> {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((r) => setTimeout(r, 4));
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── mock OpenAI Realtime server ─────────────────────────

type Commit = { itemId: string; audioMs: number; index: number };

type Conn = {
  id: number;
  ws: ServerWebSocket<{ conn: Conn }>;
  protocols: string[];
  query: URLSearchParams;
  /** `type` of every client event in order */
  log: string[];
  sessionUpdate: Record<string, unknown> | undefined;
  /** decoded sizes (bytes) of the `append` events */
  appends: number[];
  /** decoded PCM of all appended audio */
  pcm: Int16Array[];
  commits: Commit[];
  clears: number;
  bufferBytes: number;
  closed: boolean;
};

/**
 * Replays the documented transcription-session frames and enforces the documented handshake: URL
 * `/v1/realtime?intent=transcription`, subprotocols `realtime` + `openai-insecure-api-key.<key|client secret>`,
 * `session.update` first, 24 kHz PCM16 base64 `append`s, ≥ 100 ms per commit.
 */
class MockOpenAi {
  conns: Conn[] = [];
  mints: { authorization: string | null; body: Record<string, unknown> }[] = [];
  probes = 0;
  validKeys = new Set([KEY]);
  validSecrets = new Set<string>();
  /** reply to `session.update` with this error instead of `session.updated` */
  rejectSessionUpdate: { type: string; code: string; message: string } | undefined;
  /** reply to a commit; default: `committed`, two deltas, `completed` */
  onCommit: (conn: Conn, commit: Commit) => void = (conn, commit) => this.respond(conn, commit);
  script: (conn: Conn, commit: Commit) => string = (conn, commit) => `text ${conn.id}.${commit.index}`;
  private server!: Server<{ conn: Conn }>;
  private nextId = 0;
  private secretCounter = 0;

  start(): void {
    const self = this;
    this.server = Bun.serve<{ conn: Conn }>({
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        const auth = req.headers.get('authorization');
        if (url.pathname === '/v1/realtime/client_secrets' && req.method === 'POST') {
          return self.mint(req, auth);
        }
        if (url.pathname === '/v1/models') {
          self.probes++;
          return self.validKeys.has(auth?.replace(/^Bearer /, '') ?? '') ? Response.json({ data: [] }) : new Response('{}', { status: 401 });
        }
        if (url.pathname !== '/v1/realtime') return new Response('not found', { status: 404 });
        if (url.searchParams.get('intent') !== 'transcription' || url.searchParams.has('model')) return new Response('bad request', { status: 400 });
        const protocols = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim());
        const token = protocols.find((p) => p.startsWith('openai-insecure-api-key.'))?.slice('openai-insecure-api-key.'.length);
        if (!protocols.includes('realtime') || !token || !(self.validKeys.has(token) || self.validSecrets.has(token))) {
          return new Response('{"error":{"code":"invalid_api_key"}}', { status: 401 });
        }
        const conn = { id: self.nextId++, protocols, query: url.searchParams, log: [], appends: [], pcm: [], commits: [], clears: 0, bufferBytes: 0, closed: false } as unknown as Conn;
        const ok = server.upgrade(req, { data: { conn }, headers: { 'Sec-WebSocket-Protocol': 'realtime' } });
        return ok ? undefined : new Response('upgrade failed', { status: 400 });
      },
      websocket: {
        open: (ws) => {
          const conn = ws.data.conn;
          conn.ws = ws;
          this.conns.push(conn);
          this.send(conn, { type: 'session.created', session: { id: 'sess_1', type: 'transcription' } });
        },
        message: (ws, message) => {
          if (typeof message === 'string') this.onClientEvent(ws.data.conn, JSON.parse(message) as Record<string, unknown>);
        },
        close: (ws) => {
          ws.data.conn.closed = true;
        },
      },
    });
  }

  stop(): void {
    void this.server.stop(true);
  }

  get url(): string {
    return `ws://127.0.0.1:${this.server.port}/v1/realtime`;
  }

  send(conn: Conn, event: Record<string, unknown>): void {
    conn.ws.send(JSON.stringify(event));
  }

  private mint(req: Request, auth: string | null): Response | Promise<Response> {
    return req.json().then((body) => {
      this.mints.push({ authorization: auth, body: body as Record<string, unknown> });
      if (!this.validKeys.has(auth?.replace(/^Bearer /, '') ?? '')) {
        return Response.json({ error: { code: 'invalid_api_key', message: 'Incorrect API key' } }, { status: 401 });
      }
      const value = `ek_${++this.secretCounter}`;
      this.validSecrets.add(value);
      return Response.json({ value, expires_at: Math.floor(Date.now() / 1000) + 600, session: { type: 'transcription' } });
    });
  }

  private onClientEvent(conn: Conn, ev: Record<string, unknown>): void {
    const type = String(ev.type);
    conn.log.push(type);
    switch (type) {
      case 'session.update':
        conn.sessionUpdate = ev;
        if (this.rejectSessionUpdate) this.send(conn, { type: 'error', error: { ...this.rejectSessionUpdate, param: null, event_id: null } });
        else this.send(conn, { type: 'session.updated', session: (ev.session ?? {}) as Record<string, unknown> });
        break;
      case 'input_audio_buffer.append': {
        const bytes = Uint8Array.from(atob(String(ev.audio)), (c) => c.charCodeAt(0));
        conn.appends.push(bytes.length);
        conn.bufferBytes += bytes.length;
        conn.pcm.push(new Int16Array(bytes.buffer.slice(0)));
        break;
      }
      case 'input_audio_buffer.clear':
        conn.clears++;
        conn.bufferBytes = 0;
        this.send(conn, { type: 'input_audio_buffer.cleared' });
        break;
      case 'input_audio_buffer.commit': {
        const audioMs = conn.bufferBytes / 48; // 24 kHz · 2 bytes
        conn.bufferBytes = 0;
        if (audioMs < 100) {
          this.send(conn, {
            type: 'error',
            error: { type: 'invalid_request_error', code: 'input_audio_buffer_commit_empty', message: `Expected at least 100ms of audio, but buffer only has ${audioMs.toFixed(2)}ms of audio.` },
          });
          break;
        }
        const commit = { itemId: `item_${conn.commits.length + 1}`, audioMs, index: conn.commits.length + 1 };
        conn.commits.push(commit);
        this.onCommit(conn, commit);
        break;
      }
      default:
        break;
    }
  }

  committed(conn: Conn, itemId: string): void {
    this.send(conn, { type: 'input_audio_buffer.committed', item_id: itemId, previous_item_id: null });
  }
  delta(conn: Conn, itemId: string, delta: string): void {
    this.send(conn, { type: 'conversation.item.input_audio_transcription.delta', item_id: itemId, content_index: 0, delta });
  }
  completed(conn: Conn, itemId: string, transcript: string): void {
    this.send(conn, { type: 'conversation.item.input_audio_transcription.completed', item_id: itemId, content_index: 0, transcript });
  }
  failed(conn: Conn, itemId: string, message = 'The audio could not be transcribed.'): void {
    this.send(conn, {
      type: 'conversation.item.input_audio_transcription.failed',
      item_id: itemId,
      content_index: 0,
      error: { type: 'transcription_error', code: 'audio_unintelligible', message, param: null },
    });
  }

  /** the documented happy path for one commit */
  respond(conn: Conn, commit: Commit): void {
    const text = this.script(conn, commit);
    this.committed(conn, commit.itemId);
    const [first = '', ...rest] = text.split(' ');
    this.delta(conn, commit.itemId, first);
    if (rest.length > 0) this.delta(conn, commit.itemId, ` ${rest.join(' ')}`);
    this.completed(conn, commit.itemId, text);
  }
}

// ───────────────────────── harness ─────────────────────────

type Harness = {
  mock: MockOpenAi;
  clock: FakeClock;
  source: FakeSource;
  abort: AbortController;
  session: SttSession;
  events: SttEvent[];
  done: Promise<void>;
};

const mocks: MockOpenAi[] = [];
const sessions: SttSession[] = [];

beforeEach(() => {
  mocks.length = 0;
  sessions.length = 0;
});

afterEach(async () => {
  for (const s of sessions) await s.close().catch(() => undefined);
  for (const m of mocks) m.stop();
});

function newMock(): MockOpenAi {
  const mock = new MockOpenAi();
  mock.start();
  mocks.push(mock);
  return mock;
}

type StartOptions = {
  config?: Record<string, unknown>;
  deps?: OpenAiDeps;
  language?: string;
  vocabulary?: string[];
  credentials?: OpenOptions['credentials'];
};

async function start(mock: MockOpenAi, o: StartOptions = {}): Promise<Harness> {
  const clock = new FakeClock();
  const source = new FakeSource();
  const abort = new AbortController();
  const engine = createOpenAiEngine({
    fetch: (input, init) => fetch(input, init),
    ...o.deps,
    resilient: {
      backoff: { jitter: 0 },
      now: clock.now,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      ...o.deps?.resilient,
    },
  });
  const session = await engine.open({
    source: source as unknown as AudioSourceHandle,
    language: o.language ?? 'en-US',
    ...(o.vocabulary ? { vocabulary: o.vocabulary } : {}),
    credentials: o.credentials ?? { kind: 'apiKey', apiKey: KEY },
    signal: abort.signal,
    config: { endpoint: mock.url, authMode: 'direct', ...o.config },
  });
  sessions.push(session);
  const { items: events, done } = collect(session.events);
  return { mock, clock, source, abort, session, events, done };
}

/** starts a session and waits until the first link acknowledged the session settings (status `live`) */
async function startLive(mock: MockOpenAi, o: StartOptions = {}): Promise<Harness> {
  const h = await start(mock, o);
  await until(() => statuses(h.events).includes('live'), 'status live');
  return h;
}

const finals = (events: SttEvent[]): Extract<SttEvent, { type: 'final' }>[] => events.filter((e): e is Extract<SttEvent, { type: 'final' }> => e.type === 'final');
const interims = (events: SttEvent[]): Extract<SttEvent, { type: 'interim' }>[] => events.filter((e): e is Extract<SttEvent, { type: 'interim' }> => e.type === 'interim');
const errors = (events: SttEvent[]): Extract<SttEvent, { type: 'error' }>[] => events.filter((e): e is Extract<SttEvent, { type: 'error' }> => e.type === 'error');

// ───────────────────────── tests ─────────────────────────

describe('authentication', () => {
  test('ephemeral: mints a client secret with the user key and connects with realtime + openai-insecure-api-key.<secret>', async () => {
    const mock = newMock();
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const stub: FetchLike = async (url, init) => {
      calls.push({ url: String(url), init });
      mock.validSecrets.add('ek_stub');
      return new Response(JSON.stringify({ value: 'ek_stub', expires_at: 1_900_000_000 }), { status: 200 });
    };
    await startLive(mock, { config: { authMode: 'ephemeral', model: 'gpt-transcribe' }, deps: { fetch: stub } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${mock.url.replace('ws://', 'http://').replace(/\/realtime$/, '')}/realtime/client_secrets`);
    expect(calls[0]!.init?.method).toBe('POST');
    expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      session: { type: 'transcription', audio: { input: { transcription: { model: 'gpt-transcribe' } } } },
    });
    expect(mock.conns[0]!.protocols).toEqual(['realtime', 'openai-insecure-api-key.ek_stub']);
    expect(mock.conns[0]!.query.get('intent')).toBe('transcription');
  });

  test('ephemeral: every connection mints a fresh secret (real HTTP mint)', async () => {
    const mock = newMock();
    const h = await startLive(mock, { config: { authMode: 'ephemeral' } });
    expect(mock.mints).toHaveLength(1);
    expect(mock.mints[0]!.authorization).toBe(`Bearer ${KEY}`);
    expect(mock.conns[0]!.protocols[1]).toBe('openai-insecure-api-key.ek_1');
    // drop the link: the reconnect mints again
    mock.conns[0]!.ws.close(1011, 'boom');
    await until(() => statuses(h.events).includes('reconnecting'), 'reconnecting');
    await h.clock.advance(500);
    await until(() => mock.conns.length === 2, 'second connection');
    expect(mock.mints).toHaveLength(2);
    expect(mock.conns[1]!.protocols[1]).toBe('openai-insecure-api-key.ek_2');
  });

  test('ephemeral: an unreachable mint (network/CORS) falls back to the user key in the subprotocol', async () => {
    const mock = newMock();
    const stub: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    await startLive(mock, { config: { authMode: 'ephemeral' }, deps: { fetch: stub } });
    expect(mock.conns[0]!.protocols).toEqual(['realtime', `openai-insecure-api-key.${KEY}`]);
  });

  test('ephemeral: a mint endpoint that does not exist (404) also falls back to the key', async () => {
    const mock = newMock();
    const stub: FetchLike = async () => new Response('nope', { status: 404 });
    await startLive(mock, { config: { authMode: 'ephemeral' }, deps: { fetch: stub } });
    expect(mock.conns[0]!.protocols[1]).toBe(`openai-insecure-api-key.${KEY}`);
  });

  test('ephemeral: 401 from the mint is a fatal auth error and no socket is opened', async () => {
    const mock = newMock();
    const h = await start(mock, { config: { authMode: 'ephemeral' }, credentials: { kind: 'apiKey', apiKey: 'sk-wrong' } });
    await h.done;
    const err = errors(h.events);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatchObject({ fatal: true, code: 'auth' });
    expect(statuses(h.events).at(-1)).toBe('closed');
    expect(mock.conns).toHaveLength(0);
  });

  test('ephemeral: quota (429 insufficient_quota) is fatal, plain 429 retries', async () => {
    const mock = newMock();
    const quota: FetchLike = async () => Response.json({ error: { code: 'insufficient_quota', message: 'no credit' } }, { status: 429 });
    const h = await start(mock, { config: { authMode: 'ephemeral' }, deps: { fetch: quota } });
    await h.done;
    expect(errors(h.events)[0]).toMatchObject({ fatal: true, code: 'quota' });

    const retry: FetchLike = async () => Response.json({ error: { code: 'rate_limit_exceeded', message: 'slow down' } }, { status: 429 });
    await expect(mintClientSecret({ fetch: retry, endpoint: mock.url, apiKey: KEY, model: 'gpt-live-transcribe' })).rejects.toMatchObject({ code: 'rate-limit', fatal: false });
    const bad: FetchLike = async () => Response.json({ error: { message: 'unknown model' } }, { status: 400 });
    await expect(mintClientSecret({ fetch: bad, endpoint: mock.url, apiKey: KEY, model: 'gpt-live-transcribe' })).rejects.toMatchObject({ code: 'invalid-request', fatal: true });
  });

  test('direct: the user key is the subprotocol token and nothing is minted', async () => {
    const mock = newMock();
    await startLive(mock, { config: { authMode: 'direct' } });
    expect(mock.conns[0]!.protocols).toEqual(['realtime', `openai-insecure-api-key.${KEY}`]);
    expect(mock.mints).toHaveLength(0);
  });

  test('a rejected handshake is probed and becomes a fatal auth error for a bad key', async () => {
    const mock = newMock();
    const h = await start(mock, { credentials: { kind: 'apiKey', apiKey: 'sk-wrong' } });
    await h.done;
    expect(errors(h.events)[0]).toMatchObject({ fatal: true, code: 'auth' });
    expect(mock.probes).toBe(1);
    expect(mock.conns).toHaveLength(0);
  });

  test('missing or wrong credential kind is a fatal no-credentials error from open()', async () => {
    const engine = createOpenAiEngine();
    const base = { source: new FakeSource() as unknown as AudioSourceHandle, language: 'en', signal: new AbortController().signal };
    for (const credentials of [{ kind: 'none' }, { kind: 'oauth', accessToken: 't' }, { kind: 'apiKey', apiKey: '  ' }] as const) {
      await expect(engine.open({ ...base, credentials })).rejects.toMatchObject({ code: 'no-credentials', fatal: true });
    }
  });

  test('an invalid endpoint is a fatal invalid-endpoint error from open()', async () => {
    const engine = createOpenAiEngine();
    await expect(
      engine.open({
        source: new FakeSource() as unknown as AudioSourceHandle,
        language: 'en',
        signal: new AbortController().signal,
        credentials: { kind: 'apiKey', apiKey: KEY },
        config: { endpoint: 'https://api.openai.com/v1/realtime' },
      }),
    ).rejects.toMatchObject({ code: 'invalid-endpoint', fatal: true });
  });
});

describe('session.update per model family', () => {
  const vocabulary = ['Ada Lovelace', 'Bad<Term>\nX', 'ada lovelace'];

  test('gpt-live-transcribe: languages, keywords, delay, turn_detection null, 24 kHz PCM, no prompt', async () => {
    const mock = newMock();
    await startLive(mock, { config: { model: 'gpt-live-transcribe', delay: 'medium' }, language: 'de-DE', vocabulary });
    expect(mock.conns[0]!.sessionUpdate).toEqual({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: { model: 'gpt-live-transcribe', languages: ['de'], keywords: ['Ada Lovelace', 'Bad Term X'], delay: 'medium' },
            turn_detection: null,
          },
        },
      },
    });
    // the first client event of a link is the session update
    expect(mock.conns[0]!.log[0]).toBe('session.update');
  });

  test('gpt-transcribe: languages and keywords, no delay, turn_detection null', async () => {
    const mock = newMock();
    await startLive(mock, { config: { model: 'gpt-transcribe' }, language: 'fr-CA', vocabulary });
    const input = (mock.conns[0]!.sessionUpdate as { session: { audio: { input: Record<string, unknown> } } }).session.audio.input;
    expect(input.transcription).toEqual({ model: 'gpt-transcribe', languages: ['fr'], keywords: ['Ada Lovelace', 'Bad Term X'] });
    expect(input.turn_detection).toBeNull();
  });

  test('gpt-4o-transcribe: singular language + prompt and server VAD with the configured silence', async () => {
    const mock = newMock();
    await startLive(mock, { config: { model: 'gpt-4o-transcribe', silenceMs: 900 }, language: 'de-DE', vocabulary });
    const input = (mock.conns[0]!.sessionUpdate as { session: { audio: { input: Record<string, unknown> } } }).session.audio.input;
    expect(input.transcription).toEqual({ model: 'gpt-4o-transcribe', language: 'de', prompt: toOpenAiPrompt(vocabulary, 'de-DE') });
    expect(input.turn_detection).toEqual({ type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 900 });
  });

  test('no language hint for auto/unknown tags, no keywords without vocabulary', () => {
    const cfg = parseConfig({});
    const input = (buildSessionUpdate(cfg, 'auto') as { session: { audio: { input: { transcription: Record<string, unknown> } } } }).session.audio.input.transcription;
    expect(input).toEqual({ model: 'gpt-live-transcribe', delay: 'low' });
  });
});

describe('protocol helpers', () => {
  test('toLanguageHint maps BCP-47 per model family', () => {
    expect(toLanguageHint('de-DE', 'gpt-live-transcribe')).toBe('de');
    expect(toLanguageHint('en_US', 'gpt-4o-transcribe')).toBe('en');
    expect(toLanguageHint('zh-CN', 'gpt-live-transcribe')).toBe('zh-cn');
    expect(toLanguageHint('zh-Hant-TW', 'gpt-transcribe')).toBe('zh-tw');
    expect(toLanguageHint('zh-HK', 'gpt-live-transcribe')).toBe('zh-hk');
    expect(toLanguageHint('zh-CN', 'gpt-4o-transcribe')).toBe('zh');
    expect(toLanguageHint('yue', 'gpt-live-transcribe')).toBe('yue');
    expect(toLanguageHint('yue', 'gpt-4o-transcribe')).toBeUndefined();
    expect(toLanguageHint('auto', 'gpt-live-transcribe')).toBeUndefined();
    expect(toLanguageHint('', 'gpt-live-transcribe')).toBeUndefined();
  });

  test('toKeywords strips the characters the API rejects and dedupes', () => {
    expect(toKeywords(['a<b>c', 'line1\r\nline2', ' x ', 'X'])).toEqual(['a b c', 'line1 line2', 'x']);
    for (const k of toKeywords(['<>', '\n', 'ok'])) expect(k).not.toMatch(/[<>\r\n]/);
  });

  test('parseConfig clamps and defaults', () => {
    expect(parseConfig({})).toEqual({
      model: 'gpt-live-transcribe',
      delay: 'low',
      authMode: 'ephemeral',
      silenceMs: 700,
      maxTurnSeconds: 25,
      endpoint: 'wss://api.openai.com/v1/realtime',
    });
    expect(parseConfig({ silenceMs: 10, maxTurnSeconds: 999, model: 'nope', delay: 'x', authMode: 'y', endpoint: 'ws://gw.local/v1/realtime/' })).toEqual({
      model: 'gpt-live-transcribe',
      delay: 'low',
      authMode: 'ephemeral',
      silenceMs: 300,
      maxTurnSeconds: 60,
      endpoint: 'ws://gw.local/v1/realtime',
    });
    expect(apiBase('wss://api.openai.com/v1/realtime')).toBe('https://api.openai.com/v1');
    expect(apiBase('ws://gw.local:8080/openai/v1/realtime')).toBe('http://gw.local:8080/openai/v1');
    expect(endpointHost('wss://api.openai.com/v1/realtime')).toBe('api.openai.com');
  });

  test('parseServerEvent understands the documented frames and ignores the rest', () => {
    expect(parseServerEvent('{"type":"input_audio_buffer.committed","item_id":"i1"}')).toEqual({ type: 'committed', itemId: 'i1' });
    expect(parseServerEvent('{"type":"conversation.item.input_audio_transcription.delta","item_id":"i1","content_index":0,"delta":"Hi"}')).toEqual({ type: 'delta', itemId: 'i1', delta: 'Hi' });
    expect(parseServerEvent('{"type":"conversation.item.input_audio_transcription.completed","item_id":"i1","transcript":"Hi there","languages":[{"code":"en"}]}')).toEqual({
      type: 'completed',
      itemId: 'i1',
      transcript: 'Hi there',
    });
    expect(parseServerEvent('{"type":"input_audio_buffer.speech_started","item_id":"i2","audio_start_ms":1000}')).toEqual({ type: 'speech.started', itemId: 'i2', audioStartMs: 1000 });
    expect(parseServerEvent('{"type":"rate_limits.updated"}')).toEqual({ type: 'other' });
    expect(parseServerEvent('not json')).toBeUndefined();
    expect(parseServerEvent(new ArrayBuffer(4))).toBeUndefined();
    expect(parseServerEvent('{"nope":1}')).toBeUndefined();
  });

  test('error classification', () => {
    expect(classifyServerError({ code: 'input_audio_buffer_commit_empty' }, false)).toEqual({ action: 'ignore' });
    expect(classifyServerError({ type: 'invalid_request_error', code: 'session_expired' }, false)).toEqual({ action: 'reconnect', code: 'session-expired' });
    expect(classifyServerError({ type: 'invalid_request_error', code: 'invalid_api_key' }, false)).toEqual({ action: 'fatal', code: 'auth' });
    expect(classifyServerError({ type: 'authentication_error' }, false)).toEqual({ action: 'fatal', code: 'auth' });
    expect(classifyServerError({ code: 'insufficient_quota' }, false)).toEqual({ action: 'fatal', code: 'quota' });
    expect(classifyServerError({ code: 'rate_limit_exceeded' }, false)).toEqual({ action: 'notify', code: 'rate-limit' });
    expect(classifyServerError({ code: 'model_not_found' }, false)).toEqual({ action: 'fatal', code: 'model-not-available' });
    expect(classifyServerError({ type: 'server_error' }, false)).toEqual({ action: 'reconnect', code: 'server-error' });
    expect(classifyServerError({ type: 'invalid_request_error', code: 'invalid_value' }, true)).toEqual({ action: 'fatal', code: 'invalid-request' });
    expect(classifyServerError({ type: 'invalid_request_error', code: 'invalid_event' }, false)).toEqual({ action: 'notify', code: 'provider-error' });
  });

  test('close code classification', () => {
    expect(classifyClose(1000)).toBeUndefined();
    expect(classifyClose(1006)).toBeUndefined();
    expect(classifyClose(1011)).toBeUndefined();
    expect(classifyClose(1008)).toEqual({ fatal: true, code: 'rejected' });
    expect(classifyClose(4401)).toEqual({ fatal: true, code: 'auth' });
    expect(classifyClose(4429)).toEqual({ fatal: true, code: 'rejected' });
  });
});

describe('audio and turns', () => {
  test('only speech is appended as 24 kHz PCM16 in ~100 ms frames, then one commit after the silence', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    h.source.feed(utterance(1000, 500, 2000));
    await until(() => mock.conns[0]!.commits.length === 1, 'commit');
    const conn = mock.conns[0]!;
    // 300 ms pre-roll + 1000 ms speech + 200 ms tail = 1500 ms → 24 kHz · 2 bytes = 48 bytes/ms
    const totalBytes = conn.appends.reduce((a, b) => a + b, 0);
    expect(totalBytes / 48).toBeGreaterThan(1440);
    expect(totalBytes / 48).toBeLessThan(1580);
    expect(conn.commits[0]!.audioMs).toBeCloseTo(totalBytes / 48, 5);
    // full 100 ms batches (4800 bytes) except the last
    for (const n of conn.appends.slice(0, -1)) expect(n).toBe(4800);
    expect(conn.appends.at(-1)!).toBeLessThanOrEqual(4800);
    // the commit is the last client event: no audio after it, none before the session update
    expect(conn.log[0]).toBe('session.update');
    expect(conn.log.at(-1)).toBe('input_audio_buffer.commit');
    expect(conn.log.filter((t) => t === 'input_audio_buffer.commit')).toHaveLength(1);
    // a chunk inside the speech carries the 220 Hz tone at 24 kHz: ≈ 44 zero crossings per 100 ms
    const chunk = conn.pcm[6]!;
    let crossings = 0;
    for (let i = 1; i < chunk.length; i++) if (chunk[i - 1]! < 0 !== chunk[i]! < 0) crossings++;
    expect(chunk.length).toBe(2400);
    expect(crossings).toBeGreaterThanOrEqual(40);
    expect(crossings).toBeLessThanOrEqual(48);
    expect(Math.max(...chunk)).toBeGreaterThan(0.25 * 32767);
    expect(Math.max(...chunk)).toBeLessThan(0.35 * 32767);
  });

  test('silence and room noise are never sent', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    h.source.feed(noise(5000));
    await pause(60);
    expect(mock.conns[0]!.appends).toEqual([]);
    expect(mock.conns[0]!.log).toEqual(['session.update']);
  });

  test('continuous speech is committed every maxTurnSeconds', async () => {
    const mock = newMock();
    const h = await startLive(mock, { config: { maxTurnSeconds: 5 } });
    h.source.feed(concat(noise(500), tone(11_000), noise(1500, 2)));
    await until(() => mock.conns[0]!.commits.length === 3, 'three commits');
    const [a, b] = mock.conns[0]!.commits;
    expect(a!.audioMs).toBeGreaterThan(4900);
    expect(a!.audioMs).toBeLessThan(5600);
    expect(b!.audioMs).toBeGreaterThan(4900);
    expect(b!.audioMs).toBeLessThan(5400);
    await until(() => finals(h.events).length === 3, 'three finals');
  });

  test('a configured silence of 2000 ms keeps a turn open across a 1.2 s pause', async () => {
    const mock = newMock();
    const h = await startLive(mock, { config: { silenceMs: 2000 } });
    h.source.feed(concat(noise(500), tone(600), noise(1200, 2), tone(600), noise(2500, 3)));
    await until(() => mock.conns[0]!.commits.length >= 1, 'commit');
    await pause(80);
    // one turn spanning both bursts and the pause (300 ms pre-roll + 600 + 1200 + 600 + 200 ms tail, pause partly skipped)
    expect(mock.conns[0]!.commits).toHaveLength(1);
    expect(mock.conns[0]!.commits[0]!.audioMs).toBeGreaterThan(1900);
  });

  test('a click shorter than the onset debounce opens no turn', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    h.source.feed(concat(noise(1000), tone(40), noise(2500, 2)));
    await pause(150);
    expect(mock.conns[0]!.appends).toEqual([]);
    expect(mock.conns[0]!.commits).toHaveLength(0);
    expect(errors(h.events)).toEqual([]);
  });
});

describe('transcript events', () => {
  test('deltas before the commit ack → interims, completed → final; segKey = g0:<item_id>, times on the source timeline', async () => {
    const mock = newMock();
    // deltas arrive BEFORE input_audio_buffer.committed (the documented possibility)
    mock.onCommit = (conn, commit) => {
      mock.delta(conn, commit.itemId, 'Hel');
      mock.delta(conn, commit.itemId, 'lo');
      mock.committed(conn, commit.itemId);
      mock.completed(conn, commit.itemId, ' Hello there. ');
    };
    const h = await startLive(mock);
    h.source.feed(utterance(1000, 500, 1500));
    await until(() => finals(h.events).length === 1, 'final');
    expect(interims(h.events).map((e) => [e.segKey, e.text])).toEqual([
      ['g0:item_1', 'Hel'],
      ['g0:item_1', 'Hello'],
    ]);
    const final = finals(h.events)[0]!;
    expect(final).toMatchObject({ segKey: 'g0:item_1', text: 'Hello there.' });
    // speech 500…1500 ms
    expect(final.t0!).toBeGreaterThanOrEqual(480);
    expect(final.t0!).toBeLessThanOrEqual(560);
    expect(final.t1!).toBeGreaterThanOrEqual(1480);
    expect(final.t1!).toBeLessThanOrEqual(1560);
    expect(interims(h.events)[0]!.t0).toBe(final.t0);
    expect(interims(h.events)[0]!.t1).toBeUndefined();
    expect(statuses(h.events)).toEqual(['connecting', 'live']);
  });

  test('completions of different items arrive out of order and are matched by item_id', async () => {
    const mock = newMock();
    mock.onCommit = (conn, commit) => mock.committed(conn, commit.itemId);
    const h = await startLive(mock);
    h.source.feed(concat(utterance(800, 500, 1200), utterance(800, 0, 1500, 5)));
    await until(() => mock.conns[0]!.commits.length === 2, 'two commits');
    const conn = mock.conns[0]!;
    mock.delta(conn, 'item_1', 'First');
    mock.completed(conn, 'item_2', 'Second turn.');
    mock.completed(conn, 'item_1', 'First turn.');
    await until(() => finals(h.events).length === 2, 'two finals');
    expect(finals(h.events).map((e) => [e.segKey, e.text])).toEqual([
      ['g0:item_2', 'Second turn.'],
      ['g0:item_1', 'First turn.'],
    ]);
    const [second, first] = finals(h.events);
    expect(first!.t0!).toBeLessThan(first!.t1!);
    expect(second!.t0!).toBeGreaterThan(first!.t1!);
    expect(interims(h.events).map((e) => e.segKey)).toEqual(['g0:item_1']);
  });

  test('a failed transcription retracts the interim and reports a non-fatal error', async () => {
    const mock = newMock();
    mock.onCommit = (conn, commit) => {
      mock.committed(conn, commit.itemId);
      mock.delta(conn, commit.itemId, 'par');
      mock.failed(conn, commit.itemId, 'The audio could not be transcribed.');
    };
    const h = await startLive(mock);
    h.source.feed(utterance());
    await until(() => errors(h.events).length === 1, 'error');
    expect(errors(h.events)[0]).toMatchObject({ fatal: false, code: 'transcription-failed', message: 'The audio could not be transcribed.' });
    expect(finals(h.events).map((e) => [e.segKey, e.text])).toEqual([['g0:item_1', '']]);
    expect(statuses(h.events).at(-1)).toBe('live');
  });

  test('an empty completion neither creates a bubble nor leaves one open', async () => {
    const mock = newMock();
    mock.script = () => '';
    mock.onCommit = (conn, commit) => {
      mock.committed(conn, commit.itemId);
      mock.completed(conn, commit.itemId, '');
    };
    const h = await startLive(mock);
    h.source.feed(utterance());
    await until(() => mock.conns[0]!.commits.length === 1, 'commit');
    await pause(60);
    expect(h.events.filter((e) => e.type === 'interim' || e.type === 'final')).toEqual([]);
  });

  test('server-VAD models: all audio is streamed, no client commit, times from speech_started/stopped', async () => {
    const mock = newMock();
    const h = await startLive(mock, { config: { model: 'gpt-4o-transcribe' } });
    const conn = mock.conns[0]!;
    h.source.feed(noise(300));
    await until(() => conn.appends.length >= 2, 'streamed silence');
    mock.send(conn, { type: 'input_audio_buffer.speech_started', item_id: 'item_a', audio_start_ms: 1000 });
    mock.send(conn, { type: 'input_audio_buffer.speech_stopped', item_id: 'item_a', audio_end_ms: 2500 });
    mock.committed(conn, 'item_a');
    mock.delta(conn, 'item_a', 'Guten ');
    mock.delta(conn, 'item_a', 'Tag');
    mock.completed(conn, 'item_a', 'Guten Tag.');
    await until(() => finals(h.events).length === 1, 'final');
    expect(conn.log.filter((t) => t === 'input_audio_buffer.commit')).toHaveLength(0);
    expect(interims(h.events).map((e) => e.text)).toEqual(['Guten ', 'Guten Tag']);
    expect(finals(h.events)[0]).toMatchObject({ segKey: 'g0:item_a', text: 'Guten Tag.', t0: 1000, t1: 2500 });
  });
});

describe('errors', () => {
  test('error events: auth and quota are fatal and end the session', async () => {
    for (const [code, expected] of [
      ['invalid_api_key', 'auth'],
      ['insufficient_quota', 'quota'],
    ] as const) {
      const mock = newMock();
      const h = await startLive(mock);
      mock.send(mock.conns[0]!, { type: 'error', error: { type: 'invalid_request_error', code, message: `m ${code}` } });
      await h.done;
      expect(errors(h.events)).toHaveLength(1);
      expect(errors(h.events)[0]).toMatchObject({ fatal: true, code: expected, message: `m ${code}` });
      expect(statuses(h.events).at(-1)).toBe('closed');
    }
  });

  test('settings rejected during setup are fatal (invalid-request) and nothing is retried', async () => {
    const mock = newMock();
    mock.rejectSessionUpdate = { type: 'invalid_request_error', code: 'invalid_value', message: "Invalid 'keywords'." };
    const h = await start(mock);
    await h.done;
    expect(errors(h.events)[0]).toMatchObject({ fatal: true, code: 'invalid-request' });
    expect(mock.conns).toHaveLength(1);
  });

  test('rate limit is reported but the session goes on; commit_empty is ignored', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    const conn = mock.conns[0]!;
    mock.send(conn, { type: 'error', error: { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'Slow down' } });
    mock.send(conn, { type: 'error', error: { type: 'invalid_request_error', code: 'input_audio_buffer_commit_empty', message: 'Expected at least 100ms of audio' } });
    await until(() => errors(h.events).length === 1, 'rate-limit error');
    await pause(40);
    expect(errors(h.events)).toHaveLength(1);
    expect(errors(h.events)[0]).toMatchObject({ fatal: false, code: 'rate-limit' });
    h.source.feed(utterance());
    await until(() => finals(h.events).length === 1, 'final after the error');
  });

  test.each([
    ['session_expired', { type: 'invalid_request_error', code: 'session_expired', message: 'Your session hit the maximum duration of 60 minutes.' }],
    ['server_error', { type: 'server_error', code: null, message: 'The server had an error' }],
  ])('%s closes the link and the session reconnects (non-fatal)', async (_name, error) => {
    const mock = newMock();
    const h = await startLive(mock);
    mock.send(mock.conns[0]!, { type: 'error', error });
    await until(() => statuses(h.events).includes('reconnecting'), 'reconnecting');
    expect(errors(h.events)).toEqual([]);
    await h.clock.advance(500);
    await until(() => mock.conns.length === 2 && statuses(h.events).at(-1) === 'live', 'second link live');
    expect(mock.conns[0]!.closed).toBe(true);
  });

  test('a policy-violation close (1008) is fatal, an abnormal close is retried', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    mock.conns[0]!.ws.close(1008, 'policy');
    await h.done;
    expect(errors(h.events)[0]).toMatchObject({ fatal: true, code: 'rejected' });

    const mock2 = newMock();
    const h2 = await startLive(mock2);
    mock2.conns[0]!.ws.close(1011, 'internal');
    await until(() => statuses(h2.events).includes('reconnecting'), 'reconnecting');
    expect(errors(h2.events)).toEqual([]);
  });
});

describe('resilience', () => {
  test('reconnect replays the audio captured while down; the dangling interim is retracted; keys use the new generation', async () => {
    const mock = newMock();
    mock.onCommit = (conn, commit) => mock.respond(conn, commit);
    const h = await startLive(mock);
    const conn0 = mock.conns[0]!;
    h.source.feed(concat(noise(500), tone(700)));
    await until(() => conn0.appends.length >= 3, 'speech sent on the first link');
    mock.delta(conn0, 'item_pre', 'Half a sent');
    await until(() => interims(h.events).length === 1, 'interim');
    conn0.ws.close(1011, 'boom');
    await until(() => statuses(h.events).includes('reconnecting'), 'reconnecting');
    // the dangling interim is retracted with an empty final of the same key
    expect(finals(h.events).map((e) => [e.segKey, e.text])).toEqual([['g0:item_pre', '']]);
    // audio that arrives while the link is down is replayed to the next one
    h.source.feed(tone(400, 220));
    await h.clock.advance(500);
    await until(() => mock.conns.length === 2, 'second connection');
    const conn1 = mock.conns[1]!;
    await until(() => conn1.appends.length >= 4, 'replayed audio');
    h.source.feed(noise(2000, 9));
    await until(() => conn1.commits.length === 1, 'commit on the new link');
    await until(() => finals(h.events).some((e) => e.segKey === 'g1:item_1'), 'final from the new generation');
    const replayed = conn1.appends.reduce((a, b) => a + b, 0) / 48;
    // 700 ms tone on link 0 ended at the drop; the replay starts after what link 0 received → at least the 400 ms fed while down
    expect(replayed).toBeGreaterThan(400);
    expect(finals(h.events).at(-1)).toMatchObject({ text: expect.stringContaining('text 1.1') as unknown as string });
    expect(statuses(h.events)).toEqual(['connecting', 'live', 'reconnecting', 'live']);
  });

  test('close() commits the open turn and waits for its transcript before closing the socket', async () => {
    const mock = newMock();
    mock.onCommit = (conn, commit) => {
      mock.committed(conn, commit.itemId);
      setTimeout(() => {
        mock.delta(conn, commit.itemId, 'flushed');
        mock.completed(conn, commit.itemId, 'flushed words');
      }, 60);
    };
    const h = await startLive(mock);
    const conn = mock.conns[0]!;
    h.source.feed(concat(noise(500), tone(800)));
    await until(() => conn.appends.length >= 2, 'speech sent');
    expect(conn.commits).toHaveLength(0);
    await h.session.close();
    await h.done;
    expect(conn.commits).toHaveLength(1);
    expect(finals(h.events).map((e) => e.text)).toEqual(['flushed words']);
    const closedAt = h.events.findIndex((e) => e.type === 'status' && e.state === 'closed');
    const finalAt = h.events.findIndex((e) => e.type === 'final');
    expect(finalAt).toBeGreaterThan(-1);
    expect(finalAt).toBeLessThan(closedAt);
    expect(conn.log.at(-1)).toBe('input_audio_buffer.commit');
    await until(() => conn.closed, 'socket closed');
    expect(h.source.subscribers).toBe(0);
  });

  test('close() gives up on a transcript that never comes after flushTimeoutMs and retracts the interim', async () => {
    const mock = newMock();
    mock.onCommit = (conn, commit) => {
      mock.committed(conn, commit.itemId);
      mock.delta(conn, commit.itemId, 'never done');
    };
    const h = await startLive(mock, { deps: { flushTimeoutMs: 3500 } });
    const conn = mock.conns[0]!;
    h.source.feed(concat(noise(500), tone(800)));
    await until(() => conn.appends.length >= 2, 'speech sent');
    const closing = h.session.close();
    await until(() => interims(h.events).length === 1, 'interim');
    let finished = false;
    void closing.then(() => (finished = true));
    await h.clock.advance(3000);
    expect(finished).toBe(false);
    await h.clock.advance(600);
    await closing;
    await h.done;
    expect(finals(h.events).map((e) => [e.segKey, e.text])).toEqual([['g0:item_1', '']]);
    expect(statuses(h.events).at(-1)).toBe('closed');
  });

  test('close() while idle just closes the socket without a commit', async () => {
    const mock = newMock();
    const h = await startLive(mock);
    h.source.feed(noise(1000));
    await h.session.close();
    await h.done;
    expect(mock.conns[0]!.commits).toHaveLength(0);
    expect(mock.conns[0]!.log).toEqual(['session.update']);
    await until(() => mock.conns[0]!.closed, 'socket closed');
  });

  test('rollover before the session limit: overlap link, flushed old link, duplicate final dropped, audio moves to the new link', async () => {
    const mock = newMock();
    mock.script = (conn, commit) => (conn.id === 1 && commit.index === 2 ? 'later words' : 'one two three');
    const h = await startLive(mock, { deps: { rolloverMinutes: 1 } });
    const old = mock.conns[0]!;
    await h.clock.advance(58_000); // 60 s − 2 s overlap → the successor connects
    await until(() => mock.conns.length === 2 && mock.conns[1]!.log.includes('session.update'), 'rollover link');
    await pause(60);
    const next = mock.conns[1]!;
    // both links hear the same utterance during the 2 s overlap and both transcribe it
    h.source.feed(utterance(600, 500, 900));
    await until(() => old.commits.length === 1 && next.commits.length === 1, 'both links commit');
    await until(() => finals(h.events).length >= 1, 'old link final');
    await h.clock.advance(2000); // overlap ends: the old link is closed, the buffered duplicate is dropped
    await until(() => old.closed, 'old link closed');
    await pause(60);
    const oneTwo = finals(h.events).filter((e) => e.text === 'one two three');
    expect(oneTwo).toHaveLength(1);
    expect(oneTwo[0]!.segKey.startsWith('g0:')).toBe(true);
    // after the handover only the new link receives audio
    const oldAppends = old.appends.length;
    h.source.feed(utterance(600, 500, 1500, 7));
    await until(() => next.commits.length === 2, 'commit on the new link');
    await until(() => finals(h.events).some((e) => e.text === 'later words'), 'final from the new link');
    expect(old.appends.length).toBe(oldAppends);
    expect(finals(h.events).find((e) => e.text === 'later words')!.segKey.startsWith('g1:')).toBe(true);
    expect(statuses(h.events)).toEqual(['connecting', 'live']);
  });
});

describe('engine description', () => {
  test('capabilities', () => {
    expect(openaiEngine.id).toBe('openai');
    expect(openaiEngine.label).toBe('OpenAI Realtime transcription');
    const caps = openaiEngine.capabilities({} as never);
    expect(caps).toMatchObject({
      streaming: true,
      interim: true,
      diarization: 'none',
      wordTimestamps: false,
      trackInput: true,
      maxConcurrentSessions: 8,
      maxSessionMinutes: 60,
      auth: ['apiKey'],
      backend: 'never',
      platforms: ['web', 'android', 'ios'],
      offline: false,
      languages: 'dynamic',
    });
    expect(openaiEngine.loopbackTest).toBe(true);
    expect(openaiEngine.credentialFields).toEqual([
      { key: 'apiKey', kind: 'secret', labelKey: 'openai:credentials.apiKey', descriptionKey: 'openai:credentials.apiKeyHint', placeholder: 'sk-…', required: true },
    ]);
  });

  test('pricing per model and privacy with the effective host', () => {
    expect(openaiEngine.pricing?.({})).toMatchObject({ perMinuteUsd: 0.017, noteKey: 'openai:pricing.note' });
    expect(openaiEngine.pricing?.({ model: 'gpt-transcribe' })).toMatchObject({ perMinuteUsd: 0.0045, noteKey: 'openai:pricing.note' });
    expect(openaiEngine.pricing?.({ model: 'gpt-4o-transcribe' })).toMatchObject({ perMinuteUsd: 0.006, noteKey: 'openai:pricing.noteLegacy' });
    expect(openaiEngine.pricing?.({ model: 'gpt-4o-mini-transcribe' })?.perMinuteUsd).toBe(0.003);
    expect(openaiEngine.privacy?.({})).toEqual({ key: 'openai:privacy.default', params: { host: 'api.openai.com' } });
    expect(openaiEngine.privacy?.({ endpoint: 'wss://gw.example.org:8443/v1/realtime' })).toEqual({ key: 'openai:privacy.custom', params: { host: 'gw.example.org:8443' } });
    // a broken endpoint must not break the card
    expect(openaiEngine.privacy?.({ endpoint: 'nope' })?.params?.host).toBe('api.openai.com');
  });

  test('config schema defaults match parseConfig', () => {
    const props = openaiEngine.configSchema.properties;
    const cfg = parseConfig({});
    expect(props.model?.default).toBe(cfg.model);
    expect(props.delay?.default).toBe(cfg.delay);
    expect(props.authMode?.default).toBe(cfg.authMode);
    expect(props.silenceMs).toMatchObject({ minimum: 300, maximum: 3000, default: cfg.silenceMs });
    expect(props.maxTurnSeconds?.default).toBe(cfg.maxTurnSeconds);
    expect(props.endpoint?.default).toBe(cfg.endpoint);
    for (const p of Object.values(props)) {
      expect(p.titleKey?.startsWith('openai:config.')).toBe(true);
      expect(p.descriptionKey?.startsWith('openai:config.')).toBe(true);
    }
  });
});
