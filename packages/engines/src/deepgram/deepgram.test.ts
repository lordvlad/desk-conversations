import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AudioSourceHandle } from '@dc/audio';
import type { Server, ServerWebSocket } from 'bun';
import { collect, statuses } from '../testing';
import type { OpenOptions, SttEngine, SttEvent, SttSession } from '../types';
import { createDeepgramEngine, deepgramEngine, type DeepgramDeps } from './index';
import { keytermsWithinBudget, toDeepgramLanguage } from './protocol';

const KEY = 'dg_test_key_123';
const env = { platform: 'web' } as never;

// ───────────────────────── mock Deepgram server ─────────────────────────

type Conn = {
  ws: ServerWebSocket<{ conn: Conn }>;
  query: URLSearchParams;
  protocols: string[];
  audio: Uint8Array[];
  texts: string[];
};

/** Speaks the documented `/v1/listen` protocol: subprotocol auth, binary PCM in, JSON text frames out. */
class MockDeepgram {
  readonly conns: Conn[] = [];
  /** refuse every upgrade with this HTTP status (a handshake failure the browser cannot see into) */
  rejectWith: number | undefined;
  /** what the server does when it receives `CloseStream` (default: nothing but Metadata + close) */
  onCloseStream: (conn: Conn) => void = () => undefined;
  /** Deepgram closes the socket after answering `CloseStream`; tests can emulate a server that does not */
  closeAfterCloseStream = true;
  private server!: Server<{ conn: Conn }>;

  start(): void {
    const self = this;
    this.server = Bun.serve<{ conn: Conn }>({
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname !== '/v1/listen') return new Response('not found', { status: 404 });
        if (self.rejectWith) return new Response('nope', { status: self.rejectWith });
        const protocols = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim());
        // Deepgram: `Sec-WebSocket-Protocol: token, <key>`
        if (protocols[0] !== 'token' || protocols[1] !== KEY) return new Response('Invalid credentials.', { status: 401 });
        const conn = { query: url.searchParams, protocols, audio: [], texts: [] } as unknown as Conn;
        const ok = server.upgrade(req, { data: { conn }, headers: { 'Sec-WebSocket-Protocol': 'token' } });
        return ok ? undefined : new Response('upgrade failed', { status: 400 });
      },
      websocket: {
        open: (ws) => {
          ws.data.conn.ws = ws;
          this.conns.push(ws.data.conn);
        },
        message: (ws, message) => {
          const conn = ws.data.conn;
          if (typeof message === 'string') {
            conn.texts.push(message);
            if ((JSON.parse(message) as { type: string }).type === 'CloseStream') {
              this.onCloseStream(conn);
              this.send(conn, { type: 'Metadata', request_id: 'r1', duration: 0, channels: 0 });
              if (this.closeAfterCloseStream) ws.close(1000, 'done');
            }
          } else {
            conn.audio.push(new Uint8Array(message));
          }
        },
      },
    });
  }

  stop(): void {
    void this.server.stop(true);
  }

  get url(): string {
    return `ws://127.0.0.1:${this.server.port}`;
  }

  send(conn: Conn, msg: unknown): void {
    conn.ws.send(JSON.stringify(msg));
  }

  raw(conn: Conn, text: string): void {
    conn.ws.send(text);
  }
}

type W = { w: string; s: number; e: number; sp?: number; pw?: string; c?: number };

/** A documented `Results` frame. */
function results(o: { start: number; duration: number; final?: boolean; speechFinal?: boolean; words: W[]; transcript?: string }): unknown {
  const transcript = o.transcript ?? o.words.map((w) => w.pw ?? w.w).join(' ');
  return {
    type: 'Results',
    channel_index: [0, 1],
    duration: o.duration,
    start: o.start,
    is_final: o.final ?? false,
    speech_final: o.speechFinal ?? false,
    channel: {
      alternatives: [
        {
          transcript,
          confidence: 0.98,
          words: o.words.map((x) => ({
            word: x.w,
            start: x.s,
            end: x.e,
            confidence: x.c ?? 0.9,
            ...(x.pw !== undefined ? { punctuated_word: x.pw } : {}),
            ...(x.sp !== undefined ? { speaker: x.sp } : {}),
          })),
        },
      ],
    },
    metadata: { request_id: 'r1', model_info: { name: 'nova-3', version: 'v', arch: 'nova-3' }, model_uuid: 'u' },
  };
}

// ───────────────────────── fakes ─────────────────────────

/** Frames carry `sample = absolute index` (≤ 32767 so PCM16 recovers the index exactly). */
class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void): (() => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  feed(ms: number): void {
    const frame = new Float32Array(320);
    for (let n = 0; n < ms / 20; n++) {
      for (let i = 0; i < 320; i++) frame[i] = (this.cursor + i) / 32767;
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

async function waitFor(cond: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const pcmOf = (conn: Conn): number[] => {
  const bytes = new Uint8Array(conn.audio.reduce((n, a) => n + a.length, 0));
  let off = 0;
  for (const a of conn.audio) {
    bytes.set(a, off);
    off += a.length;
  }
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, i) => view.getInt16(i * 2, true));
};

const isRamp = (s: number[]): boolean => s.every((v, i) => i === 0 || v === s[i - 1]! + 1);

type Final = Extract<SttEvent, { type: 'final' }>;
const finals = (items: SttEvent[]): Final[] => items.filter((e): e is Final => e.type === 'final');
const textual = (items: SttEvent[]): SttEvent[] => items.filter((e) => e.type !== 'status');

// ───────────────────────── harness ─────────────────────────

let mock: MockDeepgram;
let source: FakeSource;
let abort: AbortController;
let open: SttSession[];

beforeEach(() => {
  mock = new MockDeepgram();
  mock.start();
  source = new FakeSource();
  abort = new AbortController();
  open = [];
});

afterEach(async () => {
  abort.abort();
  await Promise.all(open.map((s) => s.close().catch(() => undefined)));
  mock.stop();
});

const FAST: DeepgramDeps = {
  keepAliveAfterMs: 5000,
  closeWaitMs: 1000,
  resilient: { backoff: { initialMs: 20, maxMs: 40, jitter: 0 } },
};

async function start(over: { deps?: DeepgramDeps; open?: Partial<OpenOptions>; config?: Record<string, unknown> } = {}) {
  const engine: SttEngine = createDeepgramEngine({ ...FAST, ...over.deps });
  const session = await engine.open({
    source: source as unknown as AudioSourceHandle,
    language: 'de',
    credentials: { kind: 'apiKey', apiKey: KEY },
    signal: abort.signal,
    config: { endpoint: mock.url, ...over.config },
    ...over.open,
  });
  open.push(session);
  const out = collect(session.events);
  return { engine, session, out };
}

// ───────────────────────── tests ─────────────────────────

describe('handshake and request', () => {
  test('authenticates via the token subprotocol and sends the documented query, including repeated keyterms', async () => {
    const { out } = await start({ open: { language: 'de-DE', vocabulary: ['Anna Müller', 'Kubernetes', 'anna müller'] } });
    await waitFor(() => mock.conns.length === 1, 'connection');
    const conn = mock.conns[0]!;
    expect(conn.protocols).toEqual(['token', KEY]);
    const q = conn.query;
    expect(Object.fromEntries([...q].filter(([k]) => k !== 'keyterm'))).toEqual({
      model: 'nova-3',
      language: 'de-DE',
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      diarize_model: 'latest',
      endpointing: '300',
      utterance_end_ms: '1000',
      vad_events: 'false',
    });
    expect(q.has('diarize')).toBe(false);
    expect(q.getAll('keyterm')).toEqual(['Anna Müller', 'Kubernetes']);
    await waitFor(() => statuses(out.items).includes('live'), 'live');
  });

  test('config: multilingual, diarize off, smart format off, endpointing', async () => {
    await start({ config: { multilingual: true, diarize: false, smartFormat: false, endpointingMs: 5000 } });
    await waitFor(() => mock.conns.length === 1, 'connection');
    const q = mock.conns[0]!.query;
    expect(q.get('language')).toBe('multi');
    expect(q.has('diarize_model')).toBe(false);
    expect(q.get('smart_format')).toBe('false');
    expect(q.get('endpointing')).toBe('2000'); // clamped to the documented maximum of the schema
  });

  test('streams PCM16 little-endian frames contiguous from sample 0, including audio captured while connecting', async () => {
    await start();
    source.feed(100); // before the socket is open
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    await waitFor(() => pcmOf(mock.conns[0]!).length >= 3200, 'audio');
    const samples = pcmOf(mock.conns[0]!);
    expect(samples[0]).toBe(0);
    expect(samples.length).toBe(3200);
    expect(isRamp(samples)).toBe(true);
  });

  test('missing or wrong credential kind and unsupported language are fatal before connecting', async () => {
    const engine = createDeepgramEngine(FAST);
    const base = { source: source as unknown as AudioSourceHandle, language: 'de', signal: abort.signal, config: { endpoint: mock.url } };
    await expect(engine.open({ ...base, credentials: { kind: 'none' } })).rejects.toMatchObject({ code: 'no-credentials', fatal: true });
    await expect(engine.open({ ...base, credentials: { kind: 'apiKey', apiKey: '  ' } })).rejects.toMatchObject({ code: 'no-credentials' });
    await expect(engine.open({ ...base, credentials: { kind: 'apiKey', apiKey: 'has space' } })).rejects.toMatchObject({ code: 'auth', fatal: true });
    await expect(engine.open({ ...base, language: 'xx', credentials: { kind: 'apiKey', apiKey: KEY } })).rejects.toMatchObject({
      code: 'language-not-supported',
      fatal: true,
    });
    await expect(
      engine.open({ ...base, config: { endpoint: 'ftp://x' }, credentials: { kind: 'apiKey', apiKey: KEY } }),
    ).rejects.toMatchObject({ code: 'invalid-endpoint' });
    expect(mock.conns.length).toBe(0);
  });
});

describe('results', () => {
  test('interim growth → is_final → speech_final share a segKey; other message types are ignored', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(200);
    const c = mock.conns[0]!;
    const hello: W[] = [{ w: 'hello', s: 0.3, e: 0.7, pw: 'Hello', c: 0.9 }];
    const both: W[] = [...hello, { w: 'world', s: 0.8, e: 1.1, pw: 'world.', c: 0.7 }];
    mock.send(c, { type: 'SpeechStarted', channel: [0, 1], timestamp: 0.2 });
    mock.send(c, results({ start: 0, duration: 0.8, words: hello }));
    mock.send(c, results({ start: 0, duration: 1.2, words: both }));
    mock.send(c, results({ start: 0, duration: 1.2, final: true, words: both }));
    mock.send(c, results({ start: 0, duration: 1.2, final: true, speechFinal: true, words: [], transcript: '' }));
    mock.send(c, { type: 'UtteranceEnd', channel: [0, 1], last_word_end: 1.1 });
    mock.send(c, { type: 'Metadata', request_id: 'r', duration: 1.2, channels: 1 });
    mock.send(c, { type: 'Warning', warn_code: 'x', warn_msg: 'y' });
    mock.send(c, { type: 'SomethingNew' });
    mock.raw(c, 'not json');
    mock.send(c, results({ start: 1.2, duration: 0.5, words: [{ w: 'next', s: 1.3, e: 1.6 }] }));
    await waitFor(() => textual(out.items).length >= 4, 'events');
    expect(textual(out.items)).toEqual([
      { type: 'interim', segKey: 'g0:0', text: 'Hello', t0: 300, t1: 700 },
      { type: 'interim', segKey: 'g0:0', text: 'Hello world.', t0: 300, t1: 1100 },
      {
        type: 'final',
        segKey: 'g0:0',
        text: 'Hello world.',
        t0: 300,
        t1: 1100,
        words: [
          { text: 'Hello', t0: 300, t1: 700, confidence: 0.9 },
          { text: 'world.', t0: 800, t1: 1100, confidence: 0.7 },
        ],
        confidence: 0.98,
      },
      // the empty speech_final result after it had no interim to retract and is not shown
      { type: 'interim', segKey: 'g0:1200', text: 'next', t0: 1300, t1: 1600 },
    ]);
  });

  test('diarized chunk is split into per-speaker runs; surplus interim runs are retracted when the final has fewer', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(200);
    const c = mock.conns[0]!;
    const three: W[] = [
      { w: 'hi', s: 2.0, e: 2.2, sp: 0, pw: 'Hi.' },
      { w: 'hello', s: 2.3, e: 2.6, sp: 1, pw: 'Hello,' },
      { w: 'there', s: 2.6, e: 2.9, sp: 1, pw: 'there.' },
      { w: 'yes', s: 3.0, e: 3.2, sp: 0, pw: 'Yes.' },
    ];
    mock.send(c, results({ start: 2, duration: 1.5, words: three }));
    // the diarizer settles: the final has only two runs (speaker 1 merged away)
    mock.send(c, results({ start: 2, duration: 1.5, final: true, words: [three[0]!, { ...three[1]!, sp: 0 }, { ...three[2]!, sp: 0 }, three[3]!] }));
    await waitFor(() => textual(out.items).length >= 6, 'events');
    const ev = textual(out.items);
    expect(ev.slice(0, 3).map((e) => [e.type, 'segKey' in e ? e.segKey : '', 'text' in e ? e.text : '', 'providerSpeaker' in e ? e.providerSpeaker : ''])).toEqual([
      ['interim', 'g0:2000', 'Hi.', '0'],
      ['interim', 'g0:2000.1', 'Hello, there.', '1'],
      ['interim', 'g0:2000.2', 'Yes.', '0'],
    ]);
    // final: all four words are speaker 0 → a single run; the two surplus interim keys are retracted
    expect(finals(ev).map((e) => [e.segKey, e.text])).toEqual([
      ['g0:2000', 'Hi. Hello, there. Yes.'],
      ['g0:2000.1', ''],
      ['g0:2000.2', ''],
    ]);
  });

  test('diarized final keeps one final per speaker run with word times on the source timeline', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    const c = mock.conns[0]!;
    mock.send(
      c,
      results({
        start: 0,
        duration: 1,
        final: true,
        words: [
          { w: 'a', s: 0.1, e: 0.2, sp: 0, c: 0.5 },
          { w: 'b', s: 0.3, e: 0.4, sp: 1, c: 0.7 },
        ],
      }),
    );
    await waitFor(() => finals(out.items).length === 2, 'finals');
    const [f0, f1] = finals(out.items);
    expect(f0).toMatchObject({ segKey: 'g0:0', text: 'a', providerSpeaker: '0', t0: 100, t1: 200, confidence: 0.5 });
    expect(f1).toMatchObject({ segKey: 'g0:0.1', text: 'b', providerSpeaker: '1', t0: 300, t1: 400, confidence: 0.7 });
  });

  test('speaker labels are ignored when diarization is off', async () => {
    const { out } = await start({ config: { diarize: false } });
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    mock.send(mock.conns[0]!, results({ start: 0, duration: 1, final: true, words: [{ w: 'a', s: 0, e: 0.1, sp: 0 }, { w: 'b', s: 0.1, e: 0.2, sp: 1 }] }));
    await waitFor(() => finals(out.items).length === 1, 'final');
    expect(finals(out.items)[0]).toMatchObject({ segKey: 'g0:0', text: 'a b' });
    expect(finals(out.items)[0]).not.toHaveProperty('providerSpeaker');
  });

  test('an empty final retracts the interim of that chunk; a final also retracts older interims that never finalized', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    const c = mock.conns[0]!;
    mock.send(c, results({ start: 5, duration: 0.5, words: [{ w: 'uh', s: 5.1, e: 5.2 }] }));
    mock.send(c, results({ start: 5, duration: 0.5, final: true, words: [], transcript: '' }));
    mock.send(c, results({ start: 6, duration: 0.5, words: [{ w: 'stale', s: 6.1, e: 6.2 }] }));
    mock.send(c, results({ start: 7, duration: 0.5, final: true, words: [{ w: 'fresh', s: 7.1, e: 7.2 }] }));
    await waitFor(() => finals(out.items).length === 3, 'finals');
    expect(textual(out.items).map((e) => [e.type, 'segKey' in e ? e.segKey : '', 'text' in e ? e.text : ''])).toEqual([
      ['interim', 'g0:5000', 'uh'],
      ['final', 'g0:5000', ''],
      ['interim', 'g0:6000', 'stale'],
      ['final', 'g0:6000', ''],
      ['final', 'g0:7000', 'fresh'],
    ]);
  });

  test('a server Error frame becomes a non-fatal error event', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    mock.send(mock.conns[0]!, { type: 'Error', variant: 'SchemaError', description: 'bad message', message: '{}' });
    await waitFor(() => out.items.some((e) => e.type === 'error'), 'error');
    expect(out.items.find((e) => e.type === 'error')).toEqual({
      type: 'error',
      fatal: false,
      code: 'provider-error',
      message: 'SchemaError: bad message',
    });
  });
});

describe('keep-alive and closing', () => {
  test('sends KeepAlive text frames while no audio flows, and none while audio does', async () => {
    await start({ deps: { keepAliveAfterMs: 150 } });
    await waitFor(() => mock.conns.length === 1, 'connection');
    const c = mock.conns[0]!;
    const t0 = Date.now();
    while (Date.now() - t0 < 400) {
      source.feed(20);
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(c.texts).toEqual([]);
    await waitFor(() => c.texts.length >= 2, 'keep-alives', 2000);
    expect(c.texts.every((t) => t === '{"type":"KeepAlive"}')).toBe(true);
  });

  test('close() sends CloseStream, delivers the finals the server flushes, then ends with status closed', async () => {
    const { session, out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    const c = mock.conns[0]!;
    mock.send(c, results({ start: 0, duration: 1, words: [{ w: 'almost', s: 0.1, e: 0.5 }] }));
    mock.onCloseStream = (conn) =>
      mock.send(conn, results({ start: 0, duration: 1, final: true, speechFinal: true, words: [{ w: 'almost', s: 0.1, e: 0.5, pw: 'Almost.' }] }));
    await session.close();
    await out.done;
    expect(c.texts).toEqual(['{"type":"CloseStream"}']);
    expect(textual(out.items).map((e) => [e.type, 'text' in e ? e.text : ''])).toEqual([
      ['interim', 'almost'],
      ['final', 'Almost.'],
    ]);
    expect(statuses(out.items)).toEqual(['connecting', 'live', 'closed']);
  });

  test('close() retracts an interim the server never finalized and does not hang on a silent server', async () => {
    const { session, out } = await start({ deps: { closeWaitMs: 150 } });
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(100);
    mock.send(mock.conns[0]!, results({ start: 0, duration: 1, words: [{ w: 'lost', s: 0.1, e: 0.5 }] }));
    await waitFor(() => out.items.some((e) => e.type === 'interim'), 'interim');
    // a silent server: it neither flushes nor closes, so close() must stop waiting by itself
    mock.closeAfterCloseStream = false;
    await session.close();
    await out.done;
    expect(finals(out.items).map((e) => [e.segKey, e.text])).toEqual([['g0:0', '']]);
  });
});

describe('failures', () => {
  test('bad key: handshake is refused (401) and the REST probe turns it into a fatal auth error', async () => {
    const probes: { url: string; auth: string | null }[] = [];
    const { out } = await start({
      open: { credentials: { kind: 'apiKey', apiKey: 'wrong-key' } },
      deps: {
        fetch: async (url, init) => {
          probes.push({ url, auth: new Headers(init?.headers).get('authorization') });
          return new Response('Invalid credentials.', { status: 401 });
        },
      },
    });
    await out.done;
    expect(mock.conns.length).toBe(0);
    expect(probes).toEqual([{ url: `${mock.url.replace('ws://', 'http://')}/v1/auth/token`, auth: 'Token wrong-key' }]);
    expect(out.items.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', fatal: true, code: 'auth', message: 'The provider rejected the credentials' },
    ]);
    expect(statuses(out.items)).toEqual(['connecting', 'closed']);
  });

  test('handshake fails but the probe cannot reach the service: keeps retrying (non-fatal)', async () => {
    mock.rejectWith = 503;
    let probes = 0;
    const { out, session } = await start({
      deps: {
        fetch: async () => {
          probes++;
          throw new TypeError('Failed to fetch');
        },
      },
    });
    await waitFor(() => probes >= 4, 'repeated attempts');
    expect(out.items.some((e) => e.type === 'error')).toBe(false);
    expect(statuses(out.items)).toEqual(['connecting', 'reconnecting']);
    await session.close();
  });

  test('handshake keeps failing although the key is accepted: fatal connect-failed on the third attempt', async () => {
    mock.rejectWith = 500;
    const { out } = await start({ deps: { fetch: async () => new Response('{}', { status: 200 }) } });
    await out.done;
    expect(out.items.filter((e) => e.type === 'error')).toMatchObject([{ fatal: true, code: 'connect-failed' }]);
  });

  test('close code 1008 (policy violation) is a fatal auth error', async () => {
    const { out } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    mock.conns[0]!.ws.close(1008, 'policy violation');
    await out.done;
    expect(out.items.filter((e) => e.type === 'error')).toMatchObject([{ fatal: true, code: 'auth' }]);
    expect(mock.conns.length).toBe(1);
  });

  test('server drop → reconnect; the new connection receives all audio since the last final; times stay on the source timeline', async () => {
    const { out, session } = await start();
    await waitFor(() => mock.conns.length === 1, 'connection');
    source.feed(300); // samples 0..4800
    const c1 = mock.conns[0]!;
    await waitFor(() => pcmOf(c1).length === 4800, 'first audio');
    // chunk [0, 0.1 s) is final; the chunk after it only has an interim when the connection dies
    mock.send(c1, results({ start: 0, duration: 0.1, final: true, words: [{ w: 'hello', s: 0, e: 0.1, pw: 'Hello' }] }));
    mock.send(c1, results({ start: 0.1, duration: 0.2, words: [{ w: 'wor', s: 0.15, e: 0.3 }] }));
    await waitFor(() => out.items.length >= 4, 'first results');
    c1.ws.close(1011, 'NET-0001');
    await waitFor(() => statuses(out.items).includes('reconnecting'), 'reconnecting');
    source.feed(100); // captured during the outage: samples 4800..6400
    await waitFor(() => mock.conns.length === 2, 'second connection');
    const c2 = mock.conns[1]!;
    await waitFor(() => pcmOf(c2).length >= 6400 - 1600, 'replay');
    source.feed(20);
    await waitFor(() => pcmOf(c2).length === 6720 - 1600, 'live audio after replay');
    const s2 = pcmOf(c2);
    // starts at the last acknowledged sample (end of the final) and is contiguous through the live frames
    expect(s2[0]).toBe(1600);
    expect(s2[s2.length - 1]).toBe(6719);
    expect(isRamp(s2)).toBe(true);

    // the provider restarted its clock at the first replayed sample (source sample 1600 = 100 ms)
    mock.send(c2, results({ start: 0, duration: 0.5, final: true, words: [{ w: 'world', s: 0.05, e: 0.15, pw: 'world.' }] }));
    await waitFor(() => finals(out.items).length === 3, 'final after reconnect');
    expect(textual(out.items).map((e) => [e.type, 'segKey' in e ? e.segKey : '', 'text' in e ? e.text : ''])).toEqual([
      ['final', 'g0:0', 'Hello'],
      ['interim', 'g0:100', 'wor'],
      ['final', 'g0:100', ''], // retracted when the link dropped
      ['final', 'g1:0', 'world.'],
    ]);
    expect(finals(out.items)[2]).toMatchObject({ segKey: 'g1:0', t0: 150, t1: 250 });
    expect(statuses(out.items)).toEqual(['connecting', 'live', 'reconnecting', 'live']);
    await session.close();
  });
});

describe('capabilities, pricing, privacy', () => {
  test('capabilities follow the config', () => {
    const base = deepgramEngine.capabilities(env);
    expect(base).toMatchObject({
      streaming: true,
      interim: true,
      diarization: 'streaming',
      wordTimestamps: true,
      trackInput: true,
      maxConcurrentSessions: 20,
      auth: ['apiKey'],
      backend: 'never',
      platforms: ['web', 'android', 'ios'],
      offline: false,
    });
    expect(base.languages).toContain('de');
    expect(base.languages).toContain('en-US');
    expect(deepgramEngine.capabilities(env, { diarize: false }).diarization).toBe('none');
    expect(deepgramEngine.capabilities(env, { multilingual: true }).languages).toBe('dynamic');
  });

  test('pricing adds diarization and keyterm add-ons', () => {
    expect(deepgramEngine.pricing?.({})).toMatchObject({ perMinuteUsd: 0.0081, noteKey: 'deepgram:pricing.note', sourceUrl: 'https://deepgram.com/pricing' });
    expect(deepgramEngine.pricing?.({ diarize: false, multilingual: true })?.perMinuteUsd).toBe(0.0071);
    expect(deepgramEngine.pricing?.({ diarize: false, model: 'nova-2' })?.perMinuteUsd).toBeCloseTo(0.35 / 60, 6);
  });

  test('privacy reports the effective host', () => {
    expect(deepgramEngine.privacy?.({})).toEqual({ key: 'deepgram:privacy.us', params: { host: 'api.deepgram.com', region: 'us' } });
    expect(deepgramEngine.privacy?.({ region: 'eu' })).toEqual({ key: 'deepgram:privacy.eu', params: { host: 'api.eu.deepgram.com', region: 'eu' } });
    expect(deepgramEngine.privacy?.({ endpoint: 'wss://dg.example.org:8443' })).toEqual({
      key: 'deepgram:privacy.custom',
      params: { host: 'dg.example.org:8443', region: 'custom' },
    });
  });

  test('card metadata', () => {
    expect(deepgramEngine).toMatchObject({ id: 'deepgram', label: 'Deepgram', loopbackTest: true });
    expect(deepgramEngine.credentialFields).toEqual([
      { key: 'apiKey', kind: 'secret', labelKey: 'deepgram:credentials.apiKey', descriptionKey: 'deepgram:credentials.apiKeyHint', required: true },
    ]);
  });
});

describe('protocol helpers', () => {
  test('language mapping keeps accepted region variants and falls back to the base language', () => {
    expect(toDeepgramLanguage('de')).toBe('de');
    expect(toDeepgramLanguage('de-DE')).toBe('de-DE');
    expect(toDeepgramLanguage('EN-us')).toBe('en-US');
    expect(toDeepgramLanguage('de-LI')).toBe('de');
    expect(toDeepgramLanguage('nb-NO')).toBe('no');
    expect(toDeepgramLanguage('xx')).toBeUndefined();
  });

  test('keyterms stay under the token budget', () => {
    const many = Array.from({ length: 100 }, (_, i) => `Participant name number ${i}`);
    const kept = keytermsWithinBudget(many);
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.length).toBeLessThan(100);
    expect(kept.join(' ').length / 3).toBeLessThan(450);
  });
});
