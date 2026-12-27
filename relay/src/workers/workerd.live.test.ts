/**
 * Live check of the Workers target against a running `wrangler dev` (local workerd) or a
 * deployed Worker. Skipped by the default `bun test`; run with
 *
 *   RELAY_WORKERD_URL=http://127.0.0.1:8799 bun test src/workers/workerd.live.test.ts
 *
 * Optional: `RELAY_WORKERD_IDLE_MS=3000` when the server was started with `--var ROOM_IDLE_MS:3000`
 * enables the idle-timeout check.
 */
import { describe, expect, test } from 'bun:test';

const base = process.env.RELAY_WORKERD_URL;
const idleMs = Number(process.env.RELAY_WORKERD_IDLE_MS ?? 0);
const live = base ? describe : describe.skip;

const wsBase = (base ?? 'http://127.0.0.1').replace(/^http/, 'ws');
let counter = 0;
const roomId = (label: string) => `live-${label}-${Date.now().toString(36)}-${counter++}`;

type Peer = {
  ws: WebSocket;
  messages: string[];
  closed: Promise<{ code: number; reason: string }>;
};

function connect(room: string): Promise<Peer> {
  const ws = new WebSocket(`${wsBase}/room/${room}`);
  const messages: string[] = [];
  const closing = Promise.withResolvers<{ code: number; reason: string }>();
  const opened = Promise.withResolvers<Peer>();
  const peer: Peer = { ws, messages, closed: closing.promise };
  ws.addEventListener('close', (e) => closing.resolve({ code: e.code, reason: e.reason }));
  ws.addEventListener('message', (e) => messages.push(String(e.data)));
  ws.addEventListener('open', () => opened.resolve(peer));
  ws.addEventListener('error', () => opened.reject(new Error('websocket error before open')));
  // A room-full socket may be closed before the client ever observes `open`.
  void closing.promise.then(() => opened.resolve(peer));
  return opened.promise;
}

// Real timers on purpose: this file drives a real workerd/Cloudflare server over the network,
// so fake timers cannot control it.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function settle(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < until) await sleep(20);
}

live('workers target (live)', () => {
  test('GET /health reports the workers target without the Google proxy', async () => {
    const body = (await (await fetch(`${base}/health`)).json()) as {
      ok: boolean;
      target: string;
      features: { rooms: boolean; googleProxy: boolean; tokens: string[] };
    };
    expect(body.ok).toBe(true);
    expect(body.target).toBe('workers');
    expect(body.features.rooms).toBe(true);
    expect(body.features.googleProxy).toBe(false);
    expect(body.features.tokens).toContain('assemblyai');
  });

  test('GET /proxy/google answers 501 unsupported with CORS headers', async () => {
    const origin = 'https://lordvlad.github.io';
    const res = await fetch(`${base}/proxy/google`, { headers: { Origin: origin } });
    expect(res.status).toBe(501);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('unsupported');
    expect(res.headers.get('access-control-allow-origin')).toBe(origin);
  });

  test('a browser Origin outside the allowlist is rejected with 403', async () => {
    const res = await fetch(`${base}/room/${roomId('origin')}`, {
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
  });

  test('a non-upgrade GET on a room is refused', async () => {
    const res = await fetch(`${base}/room/${roomId('plain')}`);
    expect(res.status).toBe(426);
  });

  test('relays text to the other peers only, rooms are isolated', async () => {
    const room = roomId('fanout');
    const [a, b, c] = await Promise.all([connect(room), connect(room), connect(room)]);
    const other = await connect(roomId('other'));
    a.ws.send('hello "world" 😀');
    await settle(() => b.messages.length > 0 && c.messages.length > 0);
    await sleep(100);
    expect(b.messages).toEqual(['hello "world" 😀']);
    expect(c.messages).toEqual(['hello "world" 😀']);
    expect(a.messages).toEqual([]);
    expect(other.messages).toEqual([]);
    for (const p of [a, b, c, other]) p.ws.close();
  });

  test('the 17th peer is closed with 1013 room-full; the first 16 keep working', async () => {
    const room = roomId('full');
    const peers: Peer[] = [];
    for (let i = 0; i < 16; i++) peers.push(await connect(room));
    const extra = await connect(room);
    expect(await extra.closed).toEqual({ code: 1013, reason: 'room-full' });
    const [first, second] = peers as [Peer, Peer];
    first.ws.send('still-alive');
    await settle(() => second.messages.length > 0);
    expect(second.messages).toEqual(['still-alive']);
    for (const p of peers) p.ws.close();
  });

  test('binary frames close the sender with 1003', async () => {
    const room = roomId('bin');
    const [a, b] = await Promise.all([connect(room), connect(room)]);
    a.ws.send(new Uint8Array([1, 2, 3]));
    expect((await a.closed).code).toBe(1003);
    expect(b.messages).toEqual([]);
    b.ws.close();
  });

  test('64 KiB is relayed, one byte more closes the sender with 1009', async () => {
    const room = roomId('size');
    const [a, b] = await Promise.all([connect(room), connect(room)]);
    a.ws.send('x'.repeat(65536));
    await settle(() => b.messages.length > 0);
    expect(b.messages[0]?.length).toBe(65536);
    a.ws.send('x'.repeat(65537));
    expect((await a.closed).code).toBe(1009);
    expect(b.messages).toHaveLength(1);
    b.ws.close();
  });

  // Local workerd (workerd#7566) leaves the TCP connection of a server-closed hibernatable socket
  // open ~10 s when the client never sent a data frame (and while the room stays busy), which
  // delays the client's `close` event. The close frame itself is sent on time; these tests allow
  // for the delayed event.
  test.skipIf(idleMs <= 0)(
    'a silent peer is closed with 4000 idle-timeout',
    async () => {
      const [quiet] = await Promise.all([connect(roomId('idle'))]);
      const closed = await Promise.race([quiet.closed, sleep(idleMs + 20_000).then(() => undefined)]);
      expect(closed).toEqual({ code: 4000, reason: 'idle-timeout' });
    },
    45_000,
  );

  test.skipIf(idleMs <= 0)(
    'only the silent peer is swept: it stops receiving, the active one stays connected',
    async () => {
      const room = roomId('sweep');
      const [quiet, chatty] = await Promise.all([connect(room), connect(room)]);
      const ticker = setInterval(() => chatty.ws.send('tick'), Math.max(50, Math.floor(idleMs / 6)));
      await sleep(idleMs * 2 + 500);
      const received = quiet.messages.length;
      await sleep(idleMs);
      clearInterval(ticker);
      expect(received).toBeGreaterThan(0); // it did receive while it was still a member
      expect(quiet.messages.length).toBe(received); // swept: no longer fanned out to
      expect(chatty.ws.readyState).toBe(WebSocket.OPEN);
      chatty.ws.close();
    },
    45_000,
  );
});
