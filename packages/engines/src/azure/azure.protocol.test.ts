/**
 * Runs the REAL `microsoft-cognitiveservices-speech-sdk` (loaded through the adapter's own lazy loader) in Bun against a
 * local `Bun.serve` WebSocket that speaks the Speech service framing:
 *
 *  - text frames  `Path: <path>\r\nContent-Type: …\r\nX-RequestId: <id>\r\n\r\n<json>`
 *  - binary frames `[uint16 BE header length][header text][body]` (audio: WAV header first, then PCM16 chunks, then an empty body)
 *  - service messages turn.start, speech.startDetected, speech.hypothesis, speech.phrase, speech.endDetected, turn.end
 *
 * The SDK runs in "browser mode" under Bun (global `WebSocket`), so credentials travel in the URL query exactly as in
 * a browser: `Ocp-Apim-Subscription-Key=<key>` or `Authorization=Bearer …`. Plain `ws://127.0.0.1` endpoints are
 * accepted by `SpeechConfig.fromEndpoint` as long as the path is not `/` (which would trigger the redirect lookup).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { collect, flush, statuses } from '../testing';
import type { OpenOptions, SttEvent, SttSession } from '../types';
import { createAzureEngine } from './index';

type Frame = { kind: 'text'; path: string; requestId: string; body: string } | { kind: 'binary'; path: string; requestId: string; body: Uint8Array };

type MockOptions = {
  /** answer the WebSocket upgrade with this HTTP status instead (e.g. 401) */
  rejectUpgrade?: number;
  /** speech.* messages the service sends, keyed by the amount of PCM received (bytes, excluding the WAV header) */
  script: { atBytes: number; path: string; json: object }[];
  /** drop the connection (no close handshake) once this many PCM bytes arrived — first connection only */
  dropAtBytes?: number;
};

type Conn = { id: number; query: URLSearchParams; frames: Frame[]; pcmBytes: number; sent: Set<number>; pcm: number[]; started: boolean };

function decodeHeader(buf: Buffer): { path: string; requestId: string; body: Buffer } {
  const headerLength = buf.readUInt16BE(0);
  const header = buf.subarray(2, 2 + headerLength).toString('utf8');
  return { ...parseHeaders(header), body: buf.subarray(2 + headerLength) };
}

function parseHeaders(header: string): { path: string; requestId: string } {
  const get = (name: string): string => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(header)?.[1]?.trim() ?? '';
  return { path: get('Path'), requestId: get('X-RequestId') };
}

class MockSpeechService {
  readonly conns: Conn[] = [];
  /** every HTTP request that reached the server (also refused upgrades) */
  attempts = 0;
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(private readonly opts: MockOptions) {
    this.server = Bun.serve<{ conn: Conn }>({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req, srv) => {
        const url = new URL(req.url);
        this.attempts++;
        if (this.opts.rejectUpgrade) return new Response('denied', { status: this.opts.rejectUpgrade });
        const conn: Conn = { id: this.conns.length, query: url.searchParams, frames: [], pcmBytes: 0, sent: new Set(), pcm: [], started: false };
        this.conns.push(conn);
        return srv.upgrade(req, { data: { conn } }) ? undefined : new Response('websocket expected', { status: 400 });
      },
      websocket: {
        message: (ws, message) => this.onMessage(ws, ws.data.conn, message),
      },
    });
  }

  get url(): string {
    return `ws://127.0.0.1:${this.server.port}/stt/speech/universal/v2`;
  }

  stop(): void {
    void this.server.stop(true);
  }

  texts(conn: Conn, path: string): Extract<Frame, { kind: 'text' }>[] {
    return conn.frames.filter((f): f is Extract<Frame, { kind: 'text' }> => f.kind === 'text' && f.path === path);
  }

  private send(ws: Bun.ServerWebSocket<unknown>, requestId: string, path: string, json: object | string): void {
    const body = typeof json === 'string' ? json : JSON.stringify(json);
    ws.send(`Path: ${path}\r\nContent-Type: application/json; charset=utf-8\r\nX-RequestId: ${requestId}\r\n\r\n${body}`);
  }

  private onMessage(ws: Bun.ServerWebSocket<{ conn: Conn }>, conn: Conn, message: string | Buffer): void {
    if (typeof message === 'string') {
      const [header = '', ...rest] = message.split('\r\n\r\n');
      conn.frames.push({ kind: 'text', ...parseHeaders(header), body: rest.join('\r\n\r\n') });
      return;
    }
    const { path, requestId, body } = decodeHeader(message);
    conn.frames.push({ kind: 'binary', path, requestId, body: new Uint8Array(body) });
    if (path !== 'audio') return;
    if (!conn.started) {
      conn.started = true;
      this.send(ws, requestId, 'turn.start', { context: { serviceTag: 'mock-tag' } });
      this.send(ws, requestId, 'speech.startDetected', { Offset: 2_000_000 });
    }
    if (body.length === 0) {
      // end of stream: the service finishes the turn
      this.send(ws, requestId, 'speech.endDetected', { Offset: 30_000_000 });
      this.send(ws, requestId, 'turn.end', {});
      return;
    }
    // the first body of a turn is the 44-byte WAV header the SDK prepends to push streams
    const isWavHeader = conn.frames.filter((f) => f.kind === 'binary' && f.path === 'audio').length === 1 && body.subarray(0, 4).toString('latin1') === 'RIFF';
    if (isWavHeader) return;
    for (let i = 0; i + 1 < body.length; i += 2) conn.pcm.push(body.readInt16LE(i));
    conn.pcmBytes += body.length;
    for (const step of this.opts.script) {
      if (conn.pcmBytes >= step.atBytes && !conn.sent.has(step.atBytes)) {
        conn.sent.add(step.atBytes);
        this.send(ws, requestId, step.path, step.json);
      }
    }
    if (this.opts.dropAtBytes !== undefined && conn.id === 0 && conn.pcmBytes >= this.opts.dropAtBytes) {
      // abrupt loss of the connection, no close handshake
      (ws as unknown as { terminate(): void }).terminate();
    }
  }
}

/** Polls a condition of the real SDK/socket pair; deterministic time control cannot drive a real WebSocket, hence the real (short) waits. */
async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await Bun.sleep(10);
  }
}

class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void): (() => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  feed(ms: number, value: number): void {
    for (let n = 0; n < ms / 20; n++) {
      const frame = new Float32Array(320).fill(value);
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

const TICK = 10_000; // 100-ns ticks per ms
const RID = '/subscriptions/0000/resourceGroups/rg/providers/Microsoft.CognitiveServices/accounts/speech1';

const diarizedPhrase = {
  RecognitionStatus: 'Success',
  Offset: 5 * 1_000_000,
  Duration: 12 * 1_000_000,
  SpeakerId: 'Guest-1',
  DisplayText: 'Hello world.',
  NBest: [
    {
      Confidence: 0.93,
      Lexical: 'hello world',
      ITN: 'hello world',
      MaskedITN: 'hello world',
      Display: 'Hello world.',
      Words: [
        { Word: 'hello', Offset: 5_000_000, Duration: 4_000_000 },
        { Word: 'world', Offset: 10_000_000, Duration: 7_000_000 },
      ],
    },
  ],
};

const SCRIPT = [
  { atBytes: 6400, path: 'speech.hypothesis', json: { Text: 'hello wor', Offset: 5_000_000, Duration: 3_000_000, SpeakerId: 'Unknown' } },
  { atBytes: 12800, path: 'speech.hypothesis', json: { Text: 'hello world', Offset: 5_000_000, Duration: 9_000_000, SpeakerId: 'Guest-1' } },
  { atBytes: 19200, path: 'speech.phrase', json: diarizedPhrase },
];

type Setup = { service: MockSpeechService; source: FakeSource; session: SttSession; out: { items: SttEvent[]; done: Promise<void> }; abort: AbortController };
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function start(mock: MockOptions, over: Partial<OpenOptions> & { configOver?: Record<string, unknown> } = {}): Promise<Setup> {
  const service = new MockSpeechService(mock);
  const source = new FakeSource();
  const abort = new AbortController();
  const { configOver, ...rest } = over;
  const engine = createAzureEngine({ flushTimeoutMs: 4000, resilient: { backoff: { jitter: 0, initialMs: 50, maxMs: 200, factor: 2 } } });
  const session = await engine.open({
    source: source as unknown as OpenOptions['source'],
    language: 'de-DE',
    credentials: { kind: 'apiKey', apiKey: 'SECRET-KEY' },
    signal: abort.signal,
    config: { endpoint: service.url, ...configOver },
    ...rest,
  });
  const out = collect(session.events);
  cleanups.push(async () => {
    await session.close();
    service.stop();
  });
  return { service, source, session, out, abort };
}

const finals = (events: SttEvent[]) => events.filter((e): e is Extract<SttEvent, { type: 'final' }> => e.type === 'final');
const interims = (events: SttEvent[]) => events.filter((e): e is Extract<SttEvent, { type: 'interim' }> => e.type === 'interim');

describe('azure adapter with the real Speech SDK against a mock service', () => {
  test('diarization: ConversationTranscriber handshake, audio framing, interim→final, speaker + word times', async () => {
    const s = await start({ script: SCRIPT }, { vocabulary: ['Anna Müller', 'Kubernetes'] });
    await until(() => s.service.conns[0]?.frames.some((f) => f.kind === 'text' && f.path === 'speech.context') === true);
    const conn = s.service.conns[0]!;

    // auth + routing as a browser sends it: everything in the query string
    expect(conn.query.get('Ocp-Apim-Subscription-Key')).toBe('SECRET-KEY');
    expect(conn.query.get('language')).toBe('de-DE');
    expect(conn.query.get('X-ConnectionId')).toBeTruthy();

    s.source.feed(1000, 0.5); // 32 000 bytes of PCM
    await until(() => finals(s.out.items).length === 1);

    const config = JSON.parse(s.service.texts(conn, 'speech.config')[0]!.body) as { context: { audio: { source: { samplerate: number; bitspersample: number; channelcount: number } } }; recognition: string };
    expect(config.context.audio.source).toMatchObject({ samplerate: 16000, bitspersample: 16, channelcount: 1 });
    expect(config.recognition).toBe('conversation');

    const context = JSON.parse(s.service.texts(conn, 'speech.context')[0]!.body) as {
      phraseDetection: { mode: string; language: string; speakerDiarization: { mode: string; diarizeIntermediates: boolean } };
      dynamicGrammar?: unknown;
    };
    expect(context.phraseDetection.mode).toBe('Conversation');
    expect(context.phraseDetection.speakerDiarization).toMatchObject({ mode: 'Anonymous', diarizeIntermediates: true });
    expect(context.phraseDetection.language).toBe('de-DE');
    // phrase list works with the ConversationTranscriber: the terms are part of the speech.context the service gets
    const rawContext = s.service.texts(conn, 'speech.context')[0]!.body;
    expect(rawContext).toContain('Anna Müller');
    expect(rawContext).toContain('Kubernetes');
    // detailed output with word timestamps was requested
    expect(rawContext).toContain('"WordTimings"');
    expect(rawContext).toContain('"format":"Detailed"');

    // audio: WAV header first (16 kHz mono PCM16), then little-endian PCM16 chunks of the fed signal, ids match the turn
    const audio = conn.frames.filter((f) => f.kind === 'binary' && f.path === 'audio');
    const wav = audio[0]!.body as Uint8Array;
    expect(Buffer.from(wav.subarray(0, 4)).toString('latin1')).toBe('RIFF');
    expect(Buffer.from(wav).readUInt32LE(24)).toBe(16000);
    expect(conn.pcm.length).toBeGreaterThan(8000);
    expect(conn.pcm.every((v) => v === 16384)).toBe(true);
    expect(new Set(audio.map((f) => f.requestId)).size).toBe(1);

    const i = interims(s.out.items);
    const f = finals(s.out.items);
    expect(i.map((e) => e.text)).toEqual(['hello wor', 'hello world']);
    expect(i[0]!.providerSpeaker).toBeUndefined(); // "Unknown" is not a label
    expect(i[1]!.providerSpeaker).toBe('Guest-1');
    expect(f[0]).toMatchObject({ text: 'Hello world.', providerSpeaker: 'Guest-1' });
    expect(new Set([i[0]!.segKey, i[1]!.segKey, f[0]!.segKey]).size).toBe(1);
    expect(f[0]!.t0).toBe(500);
    expect(f[0]!.t1).toBe(500 + 1200);
    expect(f[0]!.words).toEqual([
      { text: 'hello', t0: 500, t1: 900 },
      { text: 'world', t0: 1000, t1: 1700 },
    ]);
    expect(f[0]!.t0).toBe(diarizedPhrase.Offset / TICK);

    await s.session.close();
    await s.out.done;
    expect(statuses(s.out.items)).toEqual(['connecting', 'live', 'closed']);
    // closing sent the empty audio frame that ends the stream
    expect(conn.frames.some((f) => f.kind === 'binary' && f.path === 'audio' && f.body.length === 0)).toBe(true);
  });

  test('t0/t1 are on the source timeline: a session that starts mid-recording is offset by its first sample', async () => {
    const s = await start({ script: SCRIPT });
    s.source.cursor = 16000 * 60; // first audio is at 60 s
    await until(() => s.service.conns[0]?.frames.some((f) => f.kind === 'text' && f.path === 'speech.context') === true);
    s.source.feed(1000, 0.25);
    await until(() => finals(s.out.items).length === 1);
    expect(finals(s.out.items)[0]!.t0).toBe(60_000 + 500);
  });

  test('plain SpeechRecognizer (diarize off): no diarization context, no speaker labels', async () => {
    const simple = { RecognitionStatus: 'Success', Offset: 5_000_000, Duration: 12_000_000, DisplayText: 'Guten Tag.' };
    const script = [
      { atBytes: 6400, path: 'speech.hypothesis', json: { Text: 'guten', Offset: 5_000_000, Duration: 3_000_000 } },
      { atBytes: 19200, path: 'speech.phrase', json: { ...simple, NBest: [{ Confidence: 0.8, Lexical: 'guten tag', Display: 'Guten Tag.', Words: [{ Word: 'guten', Offset: 5_000_000, Duration: 5_000_000 }, { Word: 'tag', Offset: 10_500_000, Duration: 6_000_000 }] }] } },
    ];
    const s = await start({ script }, { configOver: { diarize: false } });
    await until(() => s.service.conns[0]?.frames.some((f) => f.kind === 'text' && f.path === 'speech.context') === true);
    const conn = s.service.conns[0]!;
    s.source.feed(1000, 0.1);
    await until(() => finals(s.out.items).length === 1);
    expect(s.service.texts(conn, 'speech.context')[0]!.body).not.toContain('speakerDiarization');
    expect(interims(s.out.items)[0]).toMatchObject({ text: 'guten' });
    expect(finals(s.out.items)[0]).toMatchObject({ text: 'Guten Tag.', t0: 500 });
    expect(finals(s.out.items)[0]!.providerSpeaker).toBeUndefined();
    expect(finals(s.out.items)[0]!.words?.map((w) => w.text)).toEqual(['guten', 'tag']);
  });

  test('Entra with aad# token: Authorization=Bearer aad#<resourceId>#<token> reaches the service', async () => {
    const s = await start(
      { script: [] },
      {
        credentials: { kind: 'oauth', accessToken: 'ENTRA-TOKEN', expiresAt: Date.now() + 3_600_000 },
        configOver: { authMode: 'entra', resourceId: RID, diarize: false },
      },
    );
    await until(() => s.service.conns.length > 0);
    expect(s.service.conns[0]!.query.get('Authorization')).toBe(`Bearer aad#${RID}#ENTRA-TOKEN`);
    expect(s.service.conns[0]!.query.get('Ocp-Apim-Subscription-Key')).toBeNull();
  });

  test('Entra with the TokenCredential path (no resource id): plain bearer token, fetched by the SDK', async () => {
    const s = await start(
      { script: [] },
      {
        credentials: { kind: 'oauth', accessToken: 'ENTRA-TOKEN-2', expiresAt: Date.now() + 3_600_000 },
        configOver: { authMode: 'entra', diarize: true },
      },
    );
    await until(() => s.service.conns.length > 0);
    expect(s.service.conns[0]!.query.get('Authorization')).toBe('Bearer ENTRA-TOKEN-2');
  });

  test('HTTP 401 on the handshake is a fatal auth error and nothing is retried', async () => {
    const s = await start({ script: [], rejectUpgrade: 401 });
    await s.out.done;
    const err = s.out.items.find((e) => e.type === 'error');
    expect(err).toMatchObject({ type: 'error', fatal: true, code: 'auth' });
    expect(statuses(s.out.items).at(-1)).toBe('closed');
    // The SDK itself retries a refused upgrade a few times before it cancels; the adapter then ends the link for good:
    // no fresh recognizer, so the number of attempts stays put.
    const attempts = s.service.attempts;
    await Bun.sleep(600);
    expect(s.service.attempts).toBe(attempts);
    expect(s.service.conns).toHaveLength(0);
  });

  test('a dropped connection: the SDK/adapter recovers, no phrase is lost, interims never dangle', async () => {
    const s = await start({ script: SCRIPT, dropAtBytes: 9600 });
    await until(() => s.service.conns[0]?.frames.some((f) => f.kind === 'text' && f.path === 'speech.context') === true);
    s.source.feed(1000, 0.5);
    // after the drop a connection is re-established (by the SDK itself or by a fresh recognizer) and the audio keeps flowing
    await until(() => s.service.conns.length >= 2, 15000);
    await flush();
    s.source.feed(1000, 0.5);
    await until(() => finals(s.out.items).some((e) => e.text === 'Hello world.'), 15000);
    // every interim that was shown is closed by a final with the same key (possibly an empty retraction)
    const done = new Set(finals(s.out.items).map((e) => e.segKey));
    for (const e of interims(s.out.items)) expect(done.has(e.segKey)).toBe(true);
  }, 30000);
});
