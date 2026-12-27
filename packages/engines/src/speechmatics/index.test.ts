import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ConnectionClock } from '../cloud/pcm';
import { resetMintMemory } from '../cloud/mint';
import { FakeSource, openEngine, until } from '../cloud/testing';
import { createSpeechmaticsEngine, speechmaticsLanguage } from './index';
import { SpeechmaticsMapper } from './protocol';

const word = (content: string, start: number, end: number, speaker = 'S1', confidence = 0.9) => ({
  type: 'word', start_time: start, end_time: end, alternatives: [{ content, confidence, speaker }],
});
const punct = (content: string, at: number) => ({ type: 'punctuation', start_time: at, end_time: at, alternatives: [{ content, confidence: 1, speaker: 'S1' }] });

describe('SpeechmaticsMapper', () => {
  test('finals are incremental: partial and final of a segment share a key, the next partial starts a new one', () => {
    const clock = new ConnectionClock();
    clock.mark(32000); // 2 s offset
    const m = new SpeechmaticsMapper(clock);
    const p1 = m.map(JSON.stringify({ message: 'AddPartialTranscript', metadata: { start_time: 0, end_time: 1, transcript: 'hello wor' }, results: [word('hello', 0, 0.5), word('wor', 0.5, 1)] }));
    expect(p1.events).toEqual([{ type: 'interim', segKey: 's0', text: 'hello wor', t0: 2000, t1: 3000, providerSpeaker: 'S1' }]);
    const f = m.map(JSON.stringify({ message: 'AddTranscript', metadata: { start_time: 0, end_time: 0.5, transcript: 'Hello' }, results: [word('Hello', 0, 0.5, 'S1', 0.8), punct(',', 0.5)] }));
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({ type: 'final', segKey: 's0', text: 'Hello', t0: 2000, t1: 2500, confidence: 0.8 });
    expect((f.events[0] as { words: unknown[] }).words).toEqual([{ text: 'Hello,', t0: 2000, t1: 2500, confidence: 0.8 }]);
    const p2 = m.map(JSON.stringify({ message: 'AddPartialTranscript', metadata: { start_time: 0.5, end_time: 1, transcript: 'world' }, results: [word('world', 0.5, 1, 'S2')] }));
    expect(p2.events[0]).toMatchObject({ type: 'interim', segKey: 's1', providerSpeaker: 'S2' });
  });

  test('unknown speaker is dropped; control messages and errors are classified', () => {
    const m = new SpeechmaticsMapper(new ConnectionClock());
    expect(m.map(JSON.stringify({ message: 'AddPartialTranscript', metadata: { transcript: 'x' }, results: [word('x', 0, 1, 'UU')] })).events[0]).not.toHaveProperty('providerSpeaker');
    expect(m.map('{"message":"RecognitionStarted"}').recognitionStarted).toBe(true);
    expect(m.map('{"message":"EndOfTranscript"}').endOfTranscript).toBe(true);
    expect(m.map('{"message":"Error","type":"not_authorised","reason":"bad key"}').error).toEqual({ type: 'not_authorised', reason: 'bad key', fatal: true, code: 'invalid-key' });
    expect(m.map('{"message":"Error","type":"quota_exceeded","reason":"too many"}').error).toMatchObject({ fatal: false, code: 'quota-exceeded' });
    expect(m.map('{"message":"AudioAdded","seq_no":1}').events).toEqual([]);
  });

  test('language tags map to Speechmatics codes', () => {
    expect(speechmaticsLanguage('de-DE')).toBe('de');
    expect(speechmaticsLanguage('zh-CN')).toBe('cmn');
    expect(speechmaticsLanguage('nb-NO')).toBe('no');
  });
});

type Mock = {
  port: number;
  keyRequests: { auth: string | null; body: unknown }[];
  urls: string[];
  messages: unknown[];
  audio: number[];
  sockets: { send(d: string): void; close(code?: number): void }[];
  rejectOrigin: boolean;
  startReply: 'ok' | 'unauthorised';
  stop(): void;
};

function startMock(): Mock {
  const m: Mock = { port: 0, keyRequests: [], urls: [], messages: [], audio: [], sockets: [], rejectOrigin: false, startReply: 'ok', stop: () => {} };
  const server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/jwts') {
        m.keyRequests.push({ auth: req.headers.get('authorization'), body: await req.json() });
        if (m.rejectOrigin) return new Response('{"code":401,"error":"Unauthorized"}', { status: 401 });
        return Response.json({ key_value: 'jwt-123' });
      }
      if (url.pathname === '/v2' && srv.upgrade(req)) {
        m.urls.push(req.url);
        return undefined;
      }
      return new Response('nope', { status: 404 });
    },
    websocket: {
      open(ws) {
        m.sockets.push(ws);
      },
      message(ws, data) {
        if (typeof data !== 'string') {
          m.audio.push(data.byteLength);
          ws.send(JSON.stringify({ message: 'AudioAdded', seq_no: m.audio.length }));
          return;
        }
        const msg = JSON.parse(data) as { message: string };
        m.messages.push(msg);
        if (msg.message === 'StartRecognition') {
          if (m.startReply === 'unauthorised') {
            ws.send(JSON.stringify({ message: 'Error', type: 'not_authorised', reason: 'Invalid API key' }));
            ws.close(4001, 'not_authorised');
          } else ws.send(JSON.stringify({ message: 'RecognitionStarted', id: 'abc' }));
        } else if (msg.message === 'EndOfStream') {
          ws.send(JSON.stringify({ message: 'EndOfTranscript' }));
          ws.close(1000);
        }
      },
    },
  });
  m.port = server.port!;
  m.stop = () => void server.stop(true);
  return m;
}

describe('Speechmatics engine against a mock server', () => {
  let mock: Mock;
  beforeEach(() => {
    mock = startMock();
    resetMintMemory();
  });
  afterEach(() => mock.stop());

  const engine = (extra = {}) =>
    createSpeechmaticsEngine({
      keyUrl: `http://127.0.0.1:${mock.port}/v1/jwts?type=rt`,
      wsUrl: () => `ws://127.0.0.1:${mock.port}/v2`,
      isNative: () => false,
      ...extra,
    });

  test('mints a key, sends StartRecognition with vocabulary/diarization, streams PCM16 after RecognitionStarted and ends with EndOfStream', async () => {
    const source = new FakeSource();
    const { session, events, done } = await openEngine(engine(), source, {
      credentials: { kind: 'apiKey', apiKey: 'sm-key' },
      language: 'de-DE',
      vocabulary: ['Anna'],
      config: { maxSpeakers: 4, maxDelay: 2 },
    });
    await until(() => mock.messages.length >= 1);
    expect(mock.keyRequests[0]).toEqual({ auth: 'Bearer sm-key', body: { ttl: 60 } });
    expect(new URL(mock.urls[0]!).searchParams.get('jwt')).toBe('jwt-123');
    expect(mock.messages[0]).toEqual({
      message: 'StartRecognition',
      audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 },
      transcription_config: {
        language: 'de', model: 'enhanced', enable_partials: true, max_delay: 2, max_delay_mode: 'flexible',
        diarization: 'speaker', speaker_diarization_config: { max_speakers: 4 }, additional_vocab: [{ content: 'Anna' }],
      },
    });
    await until(() => events.some((e) => e.type === 'status' && e.state === 'live'));
    source.feed(100);
    await until(() => mock.audio.length >= 5);
    expect(mock.audio.every((n) => n === 640)).toBe(true);

    mock.sockets[0]!.send(JSON.stringify({ message: 'AddTranscript', metadata: { start_time: 0, end_time: 1, transcript: 'Hallo Welt.' }, results: [word('Hallo', 0, 0.4), word('Welt', 0.5, 1), punct('.', 1)] }));
    await until(() => events.some((e) => e.type === 'final'));
    expect(events.find((e) => e.type === 'final')).toMatchObject({ segKey: 'g0:s0', text: 'Hallo Welt.', providerSpeaker: 'S1' });

    await session.close();
    await done;
    expect(mock.messages.at(-1)).toEqual({ message: 'EndOfStream', last_seq_no: 5 });
  });

  test('not_authorised is fatal with code invalid-key', async () => {
    mock.startReply = 'unauthorised';
    const { events, done } = await openEngine(engine(), new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'bad' } });
    await done;
    expect(events.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'invalid-key' });
  });

  test('a blocked/unauthorised key request without a relay is fatal "relay-required" (ambiguous CORS failure), with a relay it falls back', async () => {
    const e1 = engine({ keyUrl: 'http://127.0.0.1:1/v1/jwts?type=rt' });
    await expect(
      (async () => {
        const { events, done } = await openEngine(e1, new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'k' } });
        await done;
        return events.find((e) => e.type === 'error');
      })(),
    ).resolves.toMatchObject({ fatal: true, code: 'relay-required' });

    // relay mock: a tiny second server answering /token/speechmatics
    const relay = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { apiKey: string };
        expect(new URL(req.url).pathname).toBe('/token/speechmatics');
        expect(body.apiKey).toBe('k');
        return Response.json({ token: 'relay-jwt', expiresAt: Date.now() + 60_000, url: `ws://127.0.0.1:${mock.port}/v2` });
      },
    });
    try {
      const e2 = engine({ keyUrl: 'http://127.0.0.1:1/v1/jwts?type=rt', relayUrl: () => `http://127.0.0.1:${relay.port}` });
      const { session, done } = await openEngine(e2, new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'k' } });
      await until(() => mock.sockets.length === 1);
      expect(new URL(mock.urls[0]!).searchParams.get('jwt')).toBe('relay-jwt');
      await session.close();
      await done;
    } finally {
      void relay.stop(true);
    }
  });

  test('capabilities follow the configured plan concurrency', () => {
    const e = engine();
    expect(e.capabilities({} as never).maxConcurrentSessions).toBe(2);
    expect(e.capabilities({} as never, { concurrentSessions: 50 }).maxConcurrentSessions).toBe(50);
  });
});
