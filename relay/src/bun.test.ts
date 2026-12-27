import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type BunRelay, startBunRelay } from './bun.ts';
import { loadConfig } from './config.ts';
import { RoomHub } from './rooms/policy.ts';

type Closed = { code: number; reason: string };
type Client = {
  ws: WebSocket;
  messages: string[];
  closed: Promise<Closed>;
  send(data: string | Uint8Array<ArrayBuffer>): void;
};

async function waitFor(condition: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

let relay: BunRelay;
let hub: RoomHub;
let wsBase: string;

beforeAll(() => {
  hub = new RoomHub();
  relay = startBunRelay({ config: loadConfig({ GOOGLE_PROXY: '1' }), port: 0, hub });
  wsBase = `ws://127.0.0.1:${relay.server.port}`;
});
afterAll(() => {
  relay.stop();
});

const clients: WebSocket[] = [];
afterAll(() => {
  for (const ws of clients) ws.close();
});

/** Bun's WebSocket accepts `{ headers }` (needed to set Origin); the DOM typings only know protocols. */
function openSocket(url: string, headers?: Record<string, string>): WebSocket {
  if (!headers) return new WebSocket(url);
  const bunOptions = { headers } as unknown as string[];
  return new WebSocket(url, bunOptions);
}

/** Opens a room connection; resolves once the upgrade finished. `headers` can set Origin. */
function connect(path: string, headers?: Record<string, string>, base: string = wsBase): Promise<Client> {
  const { promise, resolve, reject } = Promise.withResolvers<Client>();
  const ws = openSocket(`${base}${path}`, headers);
  clients.push(ws);
  const messages: string[] = [];
  const closedSignal = Promise.withResolvers<Closed>();
  ws.addEventListener('message', (event) => {
    messages.push(String(event.data));
  });
  ws.addEventListener('close', (event) => {
    closedSignal.resolve({ code: event.code, reason: event.reason });
    reject(new Error(`closed before open: ${event.code}`));
  });
  ws.addEventListener('open', () => {
    resolve({
      ws,
      messages,
      closed: closedSignal.promise,
      send: (data) => ws.send(data),
    });
  });
  return promise;
}

/** Joins a room and waits until the hub registered the peer (join happens server-side after upgrade). */
async function join(room: string): Promise<Client> {
  const before = hub.peerCount(room);
  const client = await connect(`/room/${room}`);
  await waitFor(() => hub.peerCount(room) > before || hub.peerCount(room) >= hub.maxPeers, `join ${room}`);
  return client;
}

describe('rooms over a real Bun server', () => {
  test('fan-out reaches the other peers but not the sender; text is relayed verbatim', async () => {
    const [a, b, c] = [await join('fanout-room'), await join('fanout-room'), await join('fanout-room')] as [Client, Client, Client];
    const payload = JSON.stringify({ type: 'offer', sdp: 'v=0\r\n ünïcode €' });
    a.send(payload);
    await waitFor(() => b.messages.length === 1 && c.messages.length === 1, 'fan-out');
    expect(b.messages).toEqual([payload]);
    expect(c.messages).toEqual([payload]);
    b.send('plain, not JSON');
    await waitFor(() => a.messages.length === 1 && c.messages.length === 2, 'second fan-out');
    expect(a.messages).toEqual(['plain, not JSON']);
    expect(b.messages).toEqual([payload]);
    expect(c.messages).toEqual([payload, 'plain, not JSON']);
  });

  test('rooms are isolated from each other', async () => {
    const [a1, a2] = [await join('iso-room-a'), await join('iso-room-a')] as [Client, Client];
    const b1 = await join('iso-room-b');
    a1.send('only for room a');
    await waitFor(() => a2.messages.length === 1, 'delivery in room a');
    await Bun.sleep(50);
    expect(b1.messages).toEqual([]);
  });

  test('the 17th peer is closed with 1013 room-full; the others keep working', async () => {
    const peers: Client[] = [];
    for (let i = 0; i < 16; i++) peers.push(await join('full-room'));
    const late = await connect('/room/full-room');
    expect(await late.closed).toEqual({ code: 1013, reason: 'room-full' });
    expect(hub.peerCount('full-room')).toBe(16);
    peers[0]!.send('still works');
    await waitFor(() => peers[15]!.messages.length === 1, 'delivery after rejection');
    expect(late.messages).toEqual([]);
  });

  test('64 KB cap: exactly 65536 bytes pass, 65537 closes the sender with 1009', async () => {
    const [a, b] = [await join('size-room'), await join('size-room')] as [Client, Client];
    a.send('x'.repeat(65536));
    await waitFor(() => b.messages.length === 1, 'max-size message');
    expect(b.messages[0]).toHaveLength(65536);

    a.send('x'.repeat(65537));
    expect(await a.closed).toEqual({ code: 1009, reason: 'message-too-big' });
    await Bun.sleep(30);
    expect(b.messages).toHaveLength(1);
  });

  test('binary frames are rejected with 1003', async () => {
    const [a, b] = [await join('binary-room'), await join('binary-room')] as [Client, Client];
    a.send(new Uint8Array([1, 2, 3]));
    expect((await a.closed).code).toBe(1003);
    expect(b.messages).toEqual([]);
  });

  test('rooms vanish when empty; a new peer gets a fresh room', async () => {
    const [a, b] = [await join('vanish-room'), await join('vanish-room')] as [Client, Client];
    a.send('old traffic');
    await waitFor(() => b.messages.length === 1, 'delivery');
    a.ws.close();
    b.ws.close();
    await waitFor(() => hub.peerCount('vanish-room') === 0, 'room to empty');
    const sizeBefore = hub.size;
    const fresh = await join('vanish-room');
    expect(hub.peerCount('vanish-room')).toBe(1);
    expect(hub.size).toBe(sizeBefore + 1);
    await Bun.sleep(30);
    expect(fresh.messages).toEqual([]);
    fresh.ws.close();
    await waitFor(() => hub.peerCount('vanish-room') === 0, 'fresh room to empty');
  });

  test('idle peers are closed with 4000 idle-timeout (injected clock)', async () => {
    let clock = 0;
    const idleHub = new RoomHub({ now: () => clock });
    const idleRelay = startBunRelay({ config: { ...loadConfig({}), googleProxy: false }, port: 0, hub: idleHub });
    try {
      const open = async () => {
        const client = await connect(`/room/idle-room`, undefined, `ws://127.0.0.1:${idleRelay.server.port}`);
        await waitFor(() => idleHub.peerCount('idle-room') > 0, 'join');
        return client;
      };
      const quiet = await open();
      const chatty = await open();
      await waitFor(() => idleHub.peerCount('idle-room') === 2, 'both joined');
      clock += 599_000;
      chatty.send('keep-alive');
      await waitFor(() => quiet.messages.length === 1, 'keep-alive delivery');
      clock += 1_000;
      expect(idleHub.sweepIdle()).toBe(1);
      expect(await quiet.closed).toEqual({ code: 4000, reason: 'idle-timeout' });
      expect(idleHub.peerCount('idle-room')).toBe(1);
      expect(chatty.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      idleRelay.stop();
    }
  });

  test('a browser Origin outside the allowlist is rejected, an allowed or missing one is accepted', async () => {
    await expect(connect('/room/origin-room', { Origin: 'https://evil.example' })).rejects.toThrow();
    expect(hub.peerCount('origin-room')).toBe(0);
    const allowed = await connect('/room/origin-room', { Origin: 'https://lordvlad.github.io' });
    expect(allowed.ws.readyState).toBe(WebSocket.OPEN);
    const plain = await connect('/room/origin-room');
    expect(plain.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('an invalid room id is refused over HTTP', async () => {
    const res = await fetch(`${relay.url}/room/short`);
    expect(res.status).toBe(400);
  });
});

describe('server wiring', () => {
  test('GET /health over HTTP', async () => {
    const res = await fetch(`${relay.url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      name: 'deskconv-relay',
      target: 'bun',
      features: { rooms: true, googleProxy: true },
    });
  });

  test('a plain GET to a WebSocket route answers 426', async () => {
    expect((await fetch(`${relay.url}/room/plain-http-room`)).status).toBe(426);
  });

  test('token route works through the real server; an unreachable upstream is a 502', async () => {
    const closedPort = (() => {
      const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
      const { port } = probe;
      probe.stop(true);
      return port;
    })();
    const config = loadConfig({});
    const isolated = startBunRelay({
      config: { ...config, googleProxy: false, upstream: { ...config.upstream, deepgram: `http://127.0.0.1:${closedPort}` } },
      port: 0,
    });
    try {
      const res = await fetch(`${isolated.url}/token/deepgram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'dg-key' }),
      });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: { code: 'upstream-unavailable', message: expect.any(String) } });

      const noProxy = await fetch(`${isolated.url}/proxy/google`, { headers: { Upgrade: 'websocket' } });
      expect(noProxy.status).toBe(501);
    } finally {
      isolated.stop();
    }
  });

  test('/proxy/google is wired to the bridge: a non-start first frame gets a fatal bad-start error and close 1008', async () => {
    const client = await connect('/proxy/google');
    client.send('{"type":"nope"}');
    expect(await client.closed).toMatchObject({ code: 1008 });
    expect(JSON.parse(client.messages[0] ?? '{}')).toMatchObject({ type: 'error', code: 'bad-start', fatal: true });
  });
});
