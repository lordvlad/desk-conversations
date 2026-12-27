/**
 * End to end: the web app's engine/relay client code (`@dc/engines`) against the real Bun relay.
 * Upstream providers are mocked (token mint `fetch`, local gRPC Speech v2 server); everything else is the real path.
 */
import * as grpc from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { detectRuntimeEnv, type RuntimeEnv } from '@dc/core';
import {
  checkRelay,
  createAssemblyAiEngine,
  createGladiaEngine,
  createGoogleEngine,
  createSpeechmaticsEngine,
  relayWsUrl,
  resetMintMemory,
  type SttEvent,
} from '@dc/engines';
import { loadConfig } from './config.ts';
import { startBunRelay, type BunRelay } from './bun.ts';
import { startMockSpeechServer, type MockSpeechServer } from './google/mock-speech-server.ts';

type Upstream = { url: string; headers: Record<string, string>; body: unknown };
const upstream: Upstream[] = [];

const mockUpstream = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  upstream.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url.includes('assemblyai')) return Response.json({ token: 'aai-temp', expires_in_seconds: 60 });
  if (url.includes('speechmatics')) return Response.json({ key_value: 'sm-jwt' });
  if (url.includes('gladia')) return Response.json({ id: 's1', created_at: 'x', url: 'wss://api.gladia.io/v2/live?token=abc' });
  return new Response('unexpected', { status: 500 });
}) as unknown as typeof fetch;

let relay: BunRelay;
let speech: MockSpeechServer;
// the browser origin the relay allows; the Bun test client sends none, which the relay also allows
const blocked = 'http://127.0.0.1:1';

class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  feed(ms: number) {
    const frame = new Float32Array(320).fill(0.1);
    for (let n = 0; n < ms / 20; n++) {
      for (const c of this.consumers) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

async function until(cond: () => boolean, ms = 4000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeAll(async () => {
  speech = await startMockSpeechServer({
    onRequest(call, _req, index) {
      if (index === 1) call.respond({ results: [{ alternatives: [{ transcript: 'hallo' }], isFinal: false, stability: 0.5, resultEndOffset: { seconds: '0', nanos: 400_000_000 } }] });
    },
    onClientEnd(call) {
      call.respond({ results: [{ alternatives: [{ transcript: 'Hallo Welt.' }], isFinal: true, resultEndOffset: { seconds: '1', nanos: 0 } }] });
      call.finish(grpc.status.OK);
    },
  });
  relay = startBunRelay({
    config: loadConfig({ ALLOWED_ORIGINS: '*', PORT: '8787' }),
    fetch: mockUpstream,
    port: 0,
    google: { target: () => ({ address: `127.0.0.1:${speech.port}`, credentials: grpc.credentials.createInsecure() }) },
  });
});

afterAll(async () => {
  relay.stop();
  await speech.stop();
});

describe('web client ↔ Bun relay', () => {
  test('connectivity check reads /health and probes a room socket', async () => {
    const r = await checkRelay(relay.url);
    expect(r).toMatchObject({ ok: true, roomsReachable: true, health: { target: 'bun', features: { rooms: true, googleProxy: true } } });
    if (r.ok) expect(r.health.features.tokens).toEqual(expect.arrayContaining(['assemblyai', 'speechmatics', 'gladia']));
  });

  test('room signaling: the guest client path fans text out to the other peer only', async () => {
    const url = relayWsUrl(relay.url, '/room/e2e-room-12345');
    const open = (): Promise<WebSocket> =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.onopen = () => resolve(ws);
        ws.onerror = () => reject(new Error('open failed'));
      });
    const [a, b] = await Promise.all([open(), open()]);
    const gotA: string[] = [];
    const gotB: string[] = [];
    a.onmessage = (e) => gotA.push(String(e.data));
    b.onmessage = (e) => gotB.push(String(e.data));
    a.send('encrypted-offer');
    await until(() => gotB.length === 1);
    expect(gotB).toEqual(['encrypted-offer']);
    expect(gotA).toEqual([]);
    a.close();
    b.close();
  });

  test('token mint through the relay for every provider when the browser cannot reach the provider (key forwarded upstream only)', async () => {
    upstream.length = 0;
    resetMintMemory();
    const relayUrl = () => relay.url;
    const isNative = () => false;
    const aai = createAssemblyAiEngine({ tokenBase: () => blocked, relayUrl, isNative });
    const sm = createSpeechmaticsEngine({ keyUrl: `${blocked}/x`, relayUrl, isNative });
    const gl = createGladiaEngine({ initUrl: `${blocked}/x`, relayUrl, isNative });
    const results = await Promise.all([aai.testKey('KEY-AAI'), sm.testKey('KEY-SM'), gl.testKey('KEY-GL')]);
    expect(results.map((r) => r.via)).toEqual(['relay', 'relay', 'relay']);
    expect(results[0]).toMatchObject({ token: 'aai-temp', url: 'wss://streaming.assemblyai.com/v3/ws' });
    expect(results[1]).toMatchObject({ token: 'sm-jwt', url: 'wss://global.rt.speechmatics.com/v2' });
    expect(results[2]).toMatchObject({ token: 's1', url: 'wss://api.gladia.io/v2/live?token=abc' });

    const byHost = (h: string) => upstream.find((u) => u.url.includes(h))!;
    expect(byHost('token.assemblyai.com').headers.authorization).toBe('KEY-AAI');
    expect(byHost('speechmatics').headers.authorization).toBe('Bearer KEY-SM');
    expect(byHost('gladia').headers['x-gladia-key']).toBe('KEY-GL');
    expect(byHost('gladia').body).toMatchObject({ encoding: 'wav/pcm', sample_rate: 16000 });
  });

  test('a wrong key comes back as a fatal invalid-key SttError', async () => {
    resetMintMemory();
    const failing = startBunRelay({
      config: loadConfig({ ALLOWED_ORIGINS: '*', PORT: '8787' }),
      fetch: (async () => Response.json({ detail: 'Invalid API key' }, { status: 404 })) as unknown as typeof fetch,
      port: 0,
    });
    try {
      const aai = createAssemblyAiEngine({ tokenBase: () => blocked, relayUrl: () => failing.url, isNative: () => false });
      await expect(aai.testKey('bad')).rejects.toMatchObject({ code: 'invalid-key', fatal: true });
    } finally {
      failing.stop();
    }
  });

  test('Google engine → relay /proxy/google → gRPC Speech v2 mock: start config, audio, interim + final, stop', async () => {
    const env: RuntimeEnv = detectRuntimeEnv({});
    const engine = createGoogleEngine({ relayUrl: () => relay.url, env: () => env });
    const source = new FakeSource();
    const abort = new AbortController();
    const session = await engine.open({
      source: source as never,
      language: 'de-DE',
      vocabulary: ['Anna'],
      credentials: { kind: 'oauth', accessToken: 'ya29.e2e', expiresAt: Date.now() + 3_600_000 },
      signal: abort.signal,
      config: { projectId: 'proj-e2e', location: 'us', model: 'chirp_3' },
    });
    const events: SttEvent[] = [];
    const done = (async () => {
      for await (const e of session.events) events.push(e);
    })();
    await until(() => events.some((e) => e.type === 'status' && e.state === 'live'));
    source.feed(300);
    await until(() => events.some((e) => e.type === 'interim'));
    await session.close();
    await done;

    const call = speech.calls[0]!;
    expect(call.metadata.get('authorization')).toEqual(['Bearer ya29.e2e']);
    expect(call.requests[0]).toMatchObject({
      recognizer: 'projects/proj-e2e/locations/us/recognizers/_',
      streamingConfig: { config: { model: 'chirp_3', languageCodes: ['de-DE'], explicitDecodingConfig: { encoding: 'LINEAR16', sampleRateHertz: 16000 } } },
    });
    const audioBytes = call.requests.reduce((n, r) => n + (r.audio?.length ?? 0), 0);
    expect(audioBytes).toBe(300 * 16 * 2);
    expect(events.filter((e) => e.type === 'interim' || e.type === 'final').map((e) => [e.type, (e as { text: string }).text])).toEqual([
      ['interim', 'hallo'],
      ['final', 'Hallo Welt.'],
    ]);
  });
});
