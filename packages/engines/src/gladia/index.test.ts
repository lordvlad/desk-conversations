import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ConnectionClock } from '../cloud/pcm';
import { resetMintMemory } from '../cloud/mint';
import { FakeSource, openEngine, until } from '../cloud/testing';
import { buildGladiaConfig, createGladiaEngine } from './index';
import { mapGladiaMessage } from './protocol';

const transcript = (id: string, isFinal: boolean, text: string, extra: object = {}) =>
  JSON.stringify({
    type: 'transcript',
    data: { id, is_final: isFinal, utterance: { start: 0.5, end: 1.5, confidence: 0.91, text, language: 'en', words: [{ word: ' Hello', start: 0.5, end: 0.9, confidence: 0.9 }, { word: 'world.', start: 1, end: 1.5, confidence: 0.92 }], ...extra } },
  });

describe('mapGladiaMessage', () => {
  const clock = new ConnectionClock();
  clock.mark(8000); // +0.5 s

  test('partial and final of one utterance share the id; times are shifted onto the source timeline', () => {
    expect(mapGladiaMessage(transcript('00-1', false, 'Hello wor'), clock).events).toEqual([
      { type: 'interim', segKey: '00-1', text: 'Hello wor', t0: 1000, t1: 2000 },
    ]);
    const f = mapGladiaMessage(transcript('00-1', true, 'Hello world.'), clock).events[0]!;
    expect(f).toMatchObject({ type: 'final', segKey: '00-1', text: 'Hello world.', confidence: 0.91, t0: 1000, t1: 2000 });
    expect((f as { words: unknown[] }).words).toEqual([
      { text: 'Hello', t0: 1000, t1: 1400, confidence: 0.9 },
      { text: 'world.', t0: 1500, t1: 2000, confidence: 0.92 },
    ]);
  });

  test('ignores acknowledgements, empty text and garbage; surfaces error frames', () => {
    expect(mapGladiaMessage('{"type":"audio_chunk","acknowledged":true}', clock).events).toEqual([]);
    expect(mapGladiaMessage(transcript('x', true, '  '), clock).events).toEqual([]);
    expect(mapGladiaMessage('nope', clock).events).toEqual([]);
    expect(mapGladiaMessage('{"type":"error","error":"boom"}', clock).error).toBe('boom');
  });

  test('session config: raw PCM16 mono, single language, partials on, vocabulary', () => {
    expect(buildGladiaConfig({ language: 'de-DE', endpointing: 0.3, vocabulary: ['Anna'] })).toEqual({
      model: 'solaria-1', encoding: 'wav/pcm', sample_rate: 16000, bit_depth: 16, channels: 1, endpointing: 0.3,
      language_config: { languages: ['de'], code_switching: false },
      messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true },
      realtime_processing: { custom_vocabulary: true, custom_vocabulary_config: { vocabulary: ['Anna'] } },
    });
  });
});

type Mock = {
  port: number;
  inits: { key: string | null; body: unknown }[];
  urls: string[];
  texts: unknown[];
  audio: number[];
  sockets: { send(d: string): void }[];
  initStatus: number;
  stop(): void;
};

function startMock(): Mock {
  const m: Mock = { port: 0, inits: [], urls: [], texts: [], audio: [], sockets: [], initStatus: 201, stop: () => {} };
  const server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/v2/live' && req.method === 'POST') {
        m.inits.push({ key: req.headers.get('x-gladia-key'), body: await req.json() });
        if (m.initStatus !== 201) return Response.json({ statusCode: m.initStatus, message: 'gladia user not found' }, { status: m.initStatus });
        return Response.json({ id: 'sess-1', created_at: 'now', url: `ws://127.0.0.1:${m.port}/ws?token=t0k` }, { status: 201 });
      }
      if (url.pathname === '/token/gladia') {
        const body = (await req.json()) as { apiKey: string; config: unknown };
        m.inits.push({ key: `relay:${body.apiKey}`, body: body.config });
        return Response.json({ token: 'sess-r', url: `ws://127.0.0.1:${m.port}/ws?token=relay`, expiresAt: Date.now() + 60_000 });
      }
      if (url.pathname === '/ws' && srv.upgrade(req)) {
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
        if (typeof data !== 'string') return void m.audio.push(data.byteLength);
        m.texts.push(JSON.parse(data));
        if ((JSON.parse(data) as { type: string }).type === 'stop_recording') {
          ws.send(JSON.stringify({ type: 'end_session' }));
          ws.close(1000);
        }
      },
    },
  });
  m.port = server.port!;
  m.stop = () => void server.stop(true);
  return m;
}

describe('Gladia engine against a mock server', () => {
  let mock: Mock;
  beforeEach(() => {
    mock = startMock();
    resetMintMemory();
  });
  afterEach(() => mock.stop());

  const engine = (extra = {}) => createGladiaEngine({ initUrl: `http://127.0.0.1:${mock.port}/v2/live`, isNative: () => false, ...extra });

  test('init POST with the key → connects to the returned URL, streams binary PCM16, maps transcripts, stops with stop_recording', async () => {
    const source = new FakeSource();
    const { session, events, done } = await openEngine(engine(), source, {
      credentials: { kind: 'apiKey', apiKey: 'gl-key' },
      language: 'en-US',
      vocabulary: ['Kubernetes'],
    });
    await until(() => mock.sockets.length === 1);
    expect(mock.inits[0]!.key).toBe('gl-key');
    expect(mock.inits[0]!.body).toMatchObject({ encoding: 'wav/pcm', sample_rate: 16000, language_config: { languages: ['en'] }, messages_config: { receive_partial_transcripts: true } });
    expect(new URL(mock.urls[0]!).searchParams.get('token')).toBe('t0k');

    source.feed(200);
    await until(() => mock.audio.length >= 2);
    expect(mock.audio[0]).toBe(3200);

    mock.sockets[0]!.send(transcript('u1', false, 'Hello wor'));
    mock.sockets[0]!.send(transcript('u1', true, 'Hello world.'));
    await until(() => events.some((e) => e.type === 'final'));
    expect(events.filter((e) => e.type === 'interim' || e.type === 'final').map((e) => e.type)).toEqual(['interim', 'final']);

    await session.close();
    await done;
    expect(mock.texts).toContainEqual({ type: 'stop_recording' });
  });

  test('a 401 from the init call is a fatal invalid-key; 429 is retried', async () => {
    mock.initStatus = 401;
    const first = await openEngine(engine(), new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'bad' } });
    await first.done;
    expect(first.events.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'invalid-key' });

    mock.initStatus = 429;
    const second = await openEngine(engine(), new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'k' } });
    await until(() => mock.inits.length >= 3);
    expect(second.events.some((e) => e.type === 'error' && e.fatal)).toBe(false);
    second.abort.abort();
    await second.done;
  });

  test('falls back to the relay when the init call cannot be made from the browser', async () => {
    const e = engine({ initUrl: 'http://127.0.0.1:1/v2/live', relayUrl: () => `http://127.0.0.1:${mock.port}` });
    const { session, done } = await openEngine(e, new FakeSource(), { credentials: { kind: 'apiKey', apiKey: 'gl-key' } });
    await until(() => mock.sockets.length === 1);
    expect(mock.inits[0]!.key).toBe('relay:gl-key');
    expect(new URL(mock.urls[0]!).searchParams.get('token')).toBe('relay');
    await session.close();
    await done;
  });
});
