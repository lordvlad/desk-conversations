import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ConnectionClock } from '../cloud/pcm';
import { resetMintMemory } from '../cloud/mint';
import { FakeSource, openEngine, pcmSamples, until } from '../cloud/testing';
import { createAssemblyAiEngine } from './index';
import { classifyError, mapAssemblyAiMessage } from './protocol';

describe('mapAssemblyAiMessage', () => {
  const clock = new ConnectionClock();
  clock.mark(16000); // connection audio starts 1 s into the source timeline

  test('partial turn → interim with source-timeline times', () => {
    const m = mapAssemblyAiMessage(
      JSON.stringify({ type: 'Turn', turn_order: 3, end_of_turn: false, transcript: 'My name is', words: [{ text: 'My', start: 100, end: 300 }, { text: 'is', start: 400, end: 900 }] }),
      clock,
    );
    expect(m.events).toEqual([{ type: 'interim', segKey: 't3', text: 'My name is', t0: 1100, t1: 1900 }]);
  });

  test('formatted end of turn → final with words, confidence and speaker', () => {
    const m = mapAssemblyAiMessage(
      JSON.stringify({
        type: 'Turn', turn_order: 3, end_of_turn: true, turn_is_formatted: true, transcript: 'My name is Sonny.', speaker_label: 'B',
        words: [{ text: 'My', start: 0, end: 100, confidence: 0.9 }, { text: 'name', start: 100, end: 200, confidence: 0.7 }],
      }),
      clock,
    );
    expect(m.events).toHaveLength(1);
    const e = m.events[0]!;
    expect(e).toMatchObject({ type: 'final', segKey: 't3', text: 'My name is Sonny.', providerSpeaker: 'B', t0: 1000, t1: 1200 });
    expect((e as { confidence: number }).confidence).toBeCloseTo(0.8);
    expect((e as { words: unknown[] }).words).toEqual([{ text: 'My', t0: 1000, t1: 1100, confidence: 0.9 }, { text: 'name', t0: 1100, t1: 1200, confidence: 0.7 }]);
  });

  test('unformatted end of turn stays interim; PENDING speaker is dropped; empty turns ignored', () => {
    const unformatted = mapAssemblyAiMessage(JSON.stringify({ type: 'Turn', turn_order: 1, end_of_turn: true, turn_is_formatted: false, transcript: 'hello', speaker_label: 'PENDING' }), clock);
    expect(unformatted.events).toEqual([{ type: 'interim', segKey: 't1', text: 'hello' }]);
    expect(mapAssemblyAiMessage(JSON.stringify({ type: 'Turn', turn_order: 2, transcript: '  ' }), clock).events).toEqual([]);
  });

  test('Error frames and termination', () => {
    expect(mapAssemblyAiMessage(JSON.stringify({ type: 'Error', error_code: 1008, error: 'Unauthorized Connection: Invalid API key' }), clock).error).toEqual({
      code: 1008, message: 'Unauthorized Connection: Invalid API key', fatal: true,
    });
    expect(classifyError(1008, 'Unauthorized Connection: Too many concurrent sessions')).toBe(false);
    expect(classifyError(3008, 'Session Expired')).toBe(false);
    expect(mapAssemblyAiMessage('{"type":"Termination"}', clock).terminated).toBe(true);
    expect(mapAssemblyAiMessage('not json', clock).events).toEqual([]);
  });
});

type Mock = {
  port: number;
  tokenRequests: { auth: string | null; body: unknown }[];
  wsUrls: string[];
  audio: Uint8Array[];
  texts: string[];
  sockets: { send(d: string): void; close(code?: number, reason?: string): void }[];
  failToken: number | undefined;
  stop(): void;
};

function startMock(): Mock {
  const m: Mock = { port: 0, tokenRequests: [], wsUrls: [], audio: [], texts: [], sockets: [], failToken: undefined, stop: () => {} };
  const server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/token') {
        m.tokenRequests.push({ auth: req.headers.get('authorization'), body: await req.json() });
        if (m.failToken) return new Response(JSON.stringify({ detail: 'Invalid API key' }), { status: m.failToken });
        return Response.json({ token: 'tmp-token', expires_in_seconds: 60 });
      }
      if (url.pathname === '/token/assemblyai') {
        m.tokenRequests.push({ auth: 'relay', body: await req.json() });
        return Response.json({ token: 'relay-token', expiresAt: Date.now() + 60_000, url: `ws://127.0.0.1:${m.port}/v3/ws` });
      }
      if (url.pathname === '/v3/ws' && srv.upgrade(req)) {
        m.wsUrls.push(req.url);
        return undefined;
      }
      return new Response('nope', { status: 404 });
    },
    websocket: {
      open(ws) {
        m.sockets.push(ws);
        ws.send(JSON.stringify({ type: 'Begin', id: 'x', expires_at: 0 }));
      },
      message(ws, data) {
        if (typeof data === 'string') {
          m.texts.push(data);
          if (JSON.parse(data).type === 'Terminate') {
            ws.send(JSON.stringify({ type: 'Termination', audio_duration_seconds: 1 }));
            ws.close(1000);
          }
        } else m.audio.push(new Uint8Array(data));
      },
    },
  });
  m.port = server.port!;
  m.stop = () => void server.stop(true);
  return m;
}

describe('AssemblyAI engine against a mock server', () => {
  let mock: Mock;
  beforeEach(() => {
    mock = startMock();
    resetMintMemory();
  });
  afterEach(() => mock.stop());

  const engine = () =>
    createAssemblyAiEngine({
      tokenBase: () => `http://127.0.0.1:${mock.port}`,
      wsUrl: () => `ws://127.0.0.1:${mock.port}/v3/ws`,
      isNative: () => false,
    });

  test('mints a token with the key, connects with the documented query, streams 100 ms PCM16 chunks and maps turns', async () => {
    const source = new FakeSource();
    const { session, events, done } = await openEngine(engine(), source, {
      credentials: { kind: 'apiKey', apiKey: 'secret-key' },
      vocabulary: ['Anna', 'Kubernetes'],
      config: { diarization: true, maxSpeakers: 3 },
    });
    await until(() => mock.sockets.length === 1);
    expect(mock.tokenRequests[0]).toEqual({ auth: 'secret-key', body: { product: 'streaming', expires_in_seconds: 60 } });
    const q = new URL(mock.wsUrls[0]!).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      token: 'tmp-token', sample_rate: '16000', encoding: 'pcm_s16le', speech_model: 'assemblyai-stt-3-7-realtime',
      speaker_labels: 'true', max_speakers: '3', mode: 'balanced',
    });
    expect(JSON.parse(q.get('keyterms_prompt')!)).toEqual(['Anna', 'Kubernetes']);
    expect(q.has('language_codes')).toBe(false);

    source.feed(400);
    await until(() => mock.audio.length >= 4);
    expect(mock.audio[0]!.length).toBe(3200); // 1600 samples × 2 bytes
    const first = pcmSamples(mock.audio[0]!);
    expect(first[1]).toBeGreaterThan(0); // PCM16, not float bytes

    mock.sockets[0]!.send(JSON.stringify({ type: 'Turn', turn_order: 0, end_of_turn: false, transcript: 'hello wor', words: [{ text: 'hello', start: 0, end: 300 }] }));
    mock.sockets[0]!.send(JSON.stringify({ type: 'Turn', turn_order: 0, end_of_turn: true, turn_is_formatted: true, transcript: 'Hello world.', speaker_label: 'A', words: [{ text: 'Hello', start: 0, end: 300, confidence: 1 }] }));
    await until(() => events.some((e) => e.type === 'final'));
    expect(events.filter((e) => e.type === 'interim' || e.type === 'final').map((e) => [e.type, (e as { text: string }).text])).toEqual([
      ['interim', 'hello wor'],
      ['final', 'Hello world.'],
    ]);
    expect(events.find((e) => e.type === 'final')).toMatchObject({ segKey: 'g0:t0', providerSpeaker: 'A' });

    await session.close();
    await done;
    expect(mock.texts.map((t) => JSON.parse(t).type)).toContain('Terminate');
    expect(events.at(-1)).toEqual({ type: 'status', state: 'closed' });
  });

  test('a rejected key is fatal and never retried', async () => {
    mock.failToken = 404;
    const source = new FakeSource();
    const { events, done } = await openEngine(engine(), source, { credentials: { kind: 'apiKey', apiKey: 'bad' } });
    await done;
    const err = events.find((e) => e.type === 'error');
    expect(err).toMatchObject({ type: 'error', fatal: true, code: 'invalid-key' });
    expect(mock.tokenRequests).toHaveLength(1);
  });

  test('without an API key open() rejects with a fatal no-credentials error', async () => {
    const source = new FakeSource();
    await expect(openEngine(engine(), source, { credentials: { kind: 'none' } })).rejects.toMatchObject({ code: 'no-credentials', fatal: true });
  });

  test('a fatal Error frame from the server (invalid token) ends the session with a fatal error', async () => {
    const source = new FakeSource();
    const { events, done } = await openEngine(engine(), source, { credentials: { kind: 'apiKey', apiKey: 'k' } });
    await until(() => mock.sockets.length === 1);
    mock.sockets[0]!.send(JSON.stringify({ type: 'Error', error_code: 1008, error: 'Unauthorized Connection: Invalid API key' }));
    mock.sockets[0]!.close(1008, 'See Error message for details');
    await done;
    expect(events.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'invalid-key' });
  });

  test('falls back to the relay when the direct token request is blocked (network/CORS failure)', async () => {
    const source = new FakeSource();
    const e = createAssemblyAiEngine({
      tokenBase: () => 'http://127.0.0.1:1', // nothing listens → fetch rejects like a CORS block
      wsUrl: () => `ws://127.0.0.1:${mock.port}/v3/ws`,
      relayUrl: () => `http://127.0.0.1:${mock.port}`,
      isNative: () => false,
    });
    const { session, done } = await openEngine(e, source, { credentials: { kind: 'apiKey', apiKey: 'secret-key' } });
    await until(() => mock.sockets.length === 1);
    expect(mock.tokenRequests[0]).toEqual({ auth: 'relay', body: { region: 'global', expiresInSeconds: 60, apiKey: 'secret-key' } });
    expect(new URL(mock.wsUrls[0]!).searchParams.get('token')).toBe('relay-token');
    await session.close();
    await done;
  });
});
