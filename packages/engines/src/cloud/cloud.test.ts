import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { MintHttpError, mintToken, resetMintMemory, type DirectMinter } from './mint';
import { ConnectionClock, floatToPcm16, PcmChunker } from './pcm';
import { checkRelay, normalizeRelayUrl, relayWsUrl } from './relay';

describe('pcm', () => {
  test('float → PCM16 little endian with clipping', () => {
    const b = floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect([...new Int16Array(b.buffer)]).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });

  test('chunker aggregates frames, reports chunk start samples and restarts at gaps', () => {
    const out: [number, number][] = [];
    const c = new PcmChunker(100, (bytes, start) => out.push([bytes.length / 2, start]));
    c.push(new Float32Array(60), 0);
    c.push(new Float32Array(60), 60); // 120 samples → one full chunk, 20 pending
    c.push(new Float32Array(30), 500); // gap → pending 20 flushed first
    c.flush();
    expect(out).toEqual([[100, 0], [20, 100], [30, 500]]);
  });

  test('connection clock maps provider time onto the source timeline', () => {
    const c = new ConnectionClock();
    expect(c.toSourceMs(250)).toBe(250);
    c.mark(48000);
    c.mark(99999); // only the first mark counts
    expect(c.toSourceMs(250)).toBe(3250);
  });
});

describe('relay url', () => {
  test('normalises schemes, hosts, trailing slashes and rejects junk', () => {
    expect(normalizeRelayUrl('https://relay.example.com/')).toBe('https://relay.example.com');
    expect(normalizeRelayUrl('relay.example.com')).toBe('https://relay.example.com');
    expect(normalizeRelayUrl('wss://relay.example.com/x/?a=1#h')).toBe('https://relay.example.com/x');
    expect(normalizeRelayUrl('http://localhost:8787')).toBe('http://localhost:8787');
    expect(normalizeRelayUrl('  ')).toBeUndefined();
    expect(normalizeRelayUrl('ftp://x.y')).toBeUndefined();
    expect(relayWsUrl('https://r.example/x', '/room/abc')).toBe('wss://r.example/x/room/abc');
    expect(relayWsUrl('http://localhost:1', 'proxy/google')).toBe('ws://localhost:1/proxy/google');
  });
});

describe('checkRelay', () => {
  let server: ReturnType<typeof Bun.serve>;
  let mode: 'relay' | 'html' | 'broken' = 'relay';
  beforeEach(() => {
    mode = 'relay';
    server = Bun.serve<undefined>({
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/health') {
          if (mode === 'html') return new Response('<html></html>');
          if (mode === 'broken') return new Response('x', { status: 500 });
          return Response.json({ ok: true, name: 'deskconv-relay', target: 'bun', features: { tokens: ['assemblyai'], rooms: true, googleProxy: true } });
        }
        if (url.pathname.startsWith('/room/') && srv.upgrade(req)) return undefined;
        return new Response('no', { status: 404 });
      },
      websocket: { open() {}, message() {} },
    });
  });
  afterEach(() => void server.stop(true));

  test('healthy relay: health document, latency and a working room socket', async () => {
    const r = await checkRelay(`http://127.0.0.1:${server.port}`);
    expect(r).toMatchObject({ ok: true, roomsReachable: true, health: { target: 'bun', features: { googleProxy: true } } });
  });

  test('classifies invalid URL, non-relay answers, HTTP errors and unreachable hosts', async () => {
    expect(await checkRelay('')).toEqual({ ok: false, code: 'invalid-url' });
    mode = 'html';
    expect(await checkRelay(`http://127.0.0.1:${server.port}`)).toEqual({ ok: false, code: 'not-relay' });
    mode = 'broken';
    expect(await checkRelay(`http://127.0.0.1:${server.port}`)).toEqual({ ok: false, code: 'http-error', status: 500 });
    expect(await checkRelay('http://127.0.0.1:1', { timeoutMs: 1000 })).toEqual({ ok: false, code: 'unreachable' });
  });
});

describe('mintToken', () => {
  beforeEach(() => resetMintMemory());
  const http = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const base = { provider: 'p', providerLabel: 'P', apiKey: 'k', corsReadableErrors: true, http, isNative: false };

  test('a readable HTTP error from the provider is final: no relay attempt, key errors are fatal', async () => {
    let relayCalls = 0;
    const direct: DirectMinter = async () => {
      throw new MintHttpError(401, 'nope', 'invalid-key');
    };
    const relayHttp = (async () => void relayCalls++) as unknown as typeof fetch;
    await expect(mintToken({ ...base, direct, relayUrl: 'http://relay', http: relayHttp })).rejects.toMatchObject({ code: 'invalid-key', fatal: true });
    expect(relayCalls).toBe(0);
  });

  test('a blocked direct call is remembered: the next mint goes straight to the relay', async () => {
    let directCalls = 0;
    const direct: DirectMinter = async () => {
      directCalls++;
      throw new TypeError('Failed to fetch');
    };
    const urls: string[] = [];
    const relayHttp = (async (u: string, init: RequestInit) => {
      urls.push(`${u} ${init.body as string}`);
      return Response.json({ token: 't', expiresAt: 5, url: 'wss://x' });
    }) as unknown as typeof fetch;
    const first = await mintToken({ ...base, direct, relayUrl: 'http://relay', http: relayHttp, params: { region: 'eu' } });
    const second = await mintToken({ ...base, direct, relayUrl: 'http://relay', http: relayHttp });
    expect([first.via, second.via]).toEqual(['relay', 'relay']);
    expect(directCalls).toBe(1);
    expect(urls[0]).toBe('http://relay/token/p {"region":"eu","apiKey":"k"}');
  });

  test('no relay: ambiguous providers ask for the relay, readable ones just retry; the native app never uses the relay', async () => {
    const direct: DirectMinter = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(mintToken({ ...base, direct, relayUrl: undefined, corsReadableErrors: false })).rejects.toMatchObject({ code: 'relay-required', fatal: true });
    await expect(mintToken({ ...base, direct, relayUrl: undefined })).rejects.toMatchObject({ code: 'network', fatal: false });
    await expect(mintToken({ ...base, direct, isNative: true, relayUrl: 'http://relay' })).rejects.toMatchObject({ code: 'network' });
  });

  test('relay errors keep their meaning', async () => {
    const direct: DirectMinter = async () => {
      throw new TypeError('blocked');
    };
    const relayHttp = (async () =>
      Response.json({ error: { code: 'invalid-key', message: 'bad' } }, { status: 401 })) as unknown as typeof fetch;
    await expect(mintToken({ ...base, direct, relayUrl: 'http://relay', http: relayHttp })).rejects.toMatchObject({ code: 'invalid-key', fatal: true });
    resetMintMemory();
    const down = (async () => {
      throw new TypeError('refused');
    }) as unknown as typeof fetch;
    await expect(mintToken({ ...base, direct, relayUrl: 'http://relay', http: down })).rejects.toMatchObject({ code: 'relay-unreachable', fatal: false });
  });
});
