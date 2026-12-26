import { afterAll, describe, expect, test } from 'bun:test';
import { createRoomCredentials, deriveSignalKey } from './crypto';
import { relayRoomUrl } from './join';
import { SignalBus, validateSig, type SigMsg } from './signalBus';
import { MAX_PEERS, startMockRelay } from './testing/mockRelay';

const relay = startMockRelay();
afterAll(() => relay.stop());

const bus = async (roomId: string, secret: string, selfId: string, base = relay.url) =>
  new SignalBus({ url: relayRoomUrl(base, roomId), key: await deriveSignalKey(secret, roomId), roomId, selfId, WebSocketCtor: WebSocket });

const next = (b: SignalBus) => new Promise<SigMsg>((resolve) => void b.messages.on(resolve));
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe('relay signaling (room contract)', () => {
  test('sealed messages reach the other peer only; the relay sees ciphertext, never the SDP', async () => {
    const { roomId, secret } = createRoomCredentials();
    const host = await bus(roomId, secret, 'host1');
    const guest = await bus(roomId, secret, 'guest1');
    const third = await bus(roomId, secret, 'guest2');
    await Promise.all([host.open(), guest.open(), third.open()]);

    const got = next(host);
    const thirdGot: SigMsg[] = [];
    third.messages.on((m) => thirdGot.push(m));
    const sdp = 'v=0\r\na=candidate:842163049 1 udp 1677729535 203.0.113.77 4444 typ srflx';
    await guest.send({ k: 'offer', from: 'guest1', offerId: 'o1', sdp });
    expect(await got).toEqual({ k: 'offer', from: 'guest1', offerId: 'o1', sdp });
    await settle();
    // (guest2 shares the room key and sees the frame too — peers filter on `to`; the relay itself cannot read it)
    expect(relay.seen.some((m) => m.includes('203.0.113.77') || m.includes('candidate'))).toBe(false);
    expect(relay.seen.at(-1)).toMatch(/^\{"e":"v1\./);

    const back = next(guest);
    await host.send({ k: 'answer', from: 'host1', to: 'guest1', offerId: 'o1', sdp: 'answer-sdp' });
    expect((await back).k).toBe('answer');
    for (const b of [host, guest, third]) b.close();
  });

  test('peers with a different secret (or a forged frame) are rejected, not delivered', async () => {
    const { roomId, secret } = createRoomCredentials();
    const host = await bus(roomId, secret, 'h');
    const intruder = await bus(roomId, createRoomCredentials().secret, 'x');
    await Promise.all([host.open(), intruder.open()]);
    const received: SigMsg[] = [];
    host.messages.on((m) => received.push(m));
    await intruder.send({ k: 'offer', from: 'x', offerId: 'o', sdp: 'evil' });
    await settle(120);
    expect(received).toHaveLength(0);
    expect(host.rejected).toBe(1);
    host.close();
    intruder.close();
  });

  test('rooms are isolated and a message never echoes to its sender', async () => {
    const a = createRoomCredentials();
    const b = createRoomCredentials();
    const [a1, a2, b1] = await Promise.all([bus(a.roomId, a.secret, 'a1'), bus(a.roomId, a.secret, 'a2'), bus(b.roomId, b.secret, 'b1')]);
    await Promise.all([a1.open(), a2.open(), b1.open()]);
    const seen: string[] = [];
    a1.messages.on((m) => seen.push(`a1:${m.from}`));
    b1.messages.on((m) => seen.push(`b1:${m.from}`));
    const got = next(a2);
    await a1.send({ k: 'offer', from: 'a1', offerId: 'o', sdp: 's' });
    await got;
    await settle();
    expect(seen).toEqual([]);
    for (const x of [a1, a2, b1]) x.close();
  });

  test('open() rejects when the relay is unreachable, and the contract limits (16 peers) are enforced by the fixture', async () => {
    const { roomId, secret } = createRoomCredentials();
    const dead = await bus(roomId, secret, 'x', 'http://127.0.0.1:1');
    await expect(dead.open()).rejects.toThrow();

    const peers: WebSocket[] = [];
    for (let i = 0; i < MAX_PEERS; i++) {
      const ws = new WebSocket(relayRoomUrl(relay.url, 'crowded'));
      await new Promise((r) => (ws.onopen = r));
      peers.push(ws);
    }
    const extra = new WebSocket(relayRoomUrl(relay.url, 'crowded'));
    await new Promise((r) => (extra.onerror = extra.onclose = r));
    expect(extra.readyState).toBeGreaterThan(1);
    for (const p of peers) p.close();
    await settle();
    expect(relay.rooms.has('crowded')).toBe(false); // rooms vanish when empty
  });

  test('queued messages are flushed once the socket opens, and validateSig rejects malformed frames', async () => {
    const { roomId, secret } = createRoomCredentials();
    const [h, g] = await Promise.all([bus(roomId, secret, 'h'), bus(roomId, secret, 'g')]);
    await h.open();
    const got = next(h);
    const opening = g.open();
    await g.send({ k: 'ice', from: 'g', to: 'h', offerId: 'o', cand: null }); // sent before open completes
    await opening;
    expect((await got).k).toBe('ice');
    h.close();
    g.close();
    expect(validateSig({ k: 'offer', from: 'a', offerId: 'o' })).toBeUndefined();
    expect(validateSig({ k: 'ice', from: 'a', to: 'b', offerId: 'o', cand: { candidate: 'x' } })?.k).toBe('ice');
    expect(validateSig({ k: 'ice', from: 'a', to: 'b', offerId: 'o', cand: 5 })).toBeUndefined();
    expect(validateSig(null)).toBeUndefined();
  });
});
