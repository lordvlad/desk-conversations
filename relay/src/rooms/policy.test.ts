import { describe, expect, test } from 'bun:test';
import { CLOSE, RoomHub, type RoomPeer, utf8ByteLength } from './policy.ts';

type FakePeer = RoomPeer & { sent: string[]; closed: { code: number; reason: string } | undefined };

function fakePeer(): FakePeer {
  const peer: FakePeer = {
    sent: [],
    closed: undefined,
    send(text) {
      peer.sent.push(text);
    },
    close(code, reason) {
      peer.closed = { code, reason };
    },
  };
  return peer;
}

describe('RoomHub', () => {
  test('relays text to every other peer, never to the sender', () => {
    const hub = new RoomHub();
    const [a, b, c] = [fakePeer(), fakePeer(), fakePeer()] as [FakePeer, FakePeer, FakePeer];
    for (const peer of [a, b, c]) expect(hub.join('room-one', peer)).toEqual({ accepted: true });
    hub.message('room-one', a, '{"sdp":"offer"}');
    expect(a.sent).toEqual([]);
    expect(b.sent).toEqual(['{"sdp":"offer"}']);
    expect(c.sent).toEqual(['{"sdp":"offer"}']);
  });

  test('rooms are isolated', () => {
    const hub = new RoomHub();
    const [a, b, other] = [fakePeer(), fakePeer(), fakePeer()] as [FakePeer, FakePeer, FakePeer];
    hub.join('room-one', a);
    hub.join('room-one', b);
    hub.join('room-two', other);
    hub.message('room-one', a, 'hello');
    expect(other.sent).toEqual([]);
    expect(hub.size).toBe(2);
  });

  test('the 17th peer is rejected with 1013 room-full and does not receive traffic', () => {
    const hub = new RoomHub();
    const peers = Array.from({ length: 16 }, fakePeer);
    for (const peer of peers) expect(hub.join('room-one', peer).accepted).toBe(true);
    const late = fakePeer();
    expect(hub.join('room-one', late)).toEqual({ accepted: false });
    expect(late.closed).toEqual({ code: 1013, reason: 'room-full' });
    hub.message('room-one', peers[0]!, 'x');
    expect(late.sent).toEqual([]);
    expect(hub.peerCount('room-one')).toBe(16);
    // A slot frees up -> a new peer fits again.
    hub.leave('room-one', peers[1]!);
    expect(hub.join('room-one', fakePeer()).accepted).toBe(true);
  });

  test('message size cap counts UTF-8 bytes: 65536 ok, 65537 closes with 1009', () => {
    const hub = new RoomHub();
    const [a, b] = [fakePeer(), fakePeer()] as [FakePeer, FakePeer];
    hub.join('room-one', a);
    hub.join('room-one', b);
    hub.message('room-one', a, 'x'.repeat(65536));
    expect(b.sent).toHaveLength(1);
    expect(a.closed).toBeUndefined();

    hub.message('room-one', a, 'x'.repeat(65537));
    expect(a.closed).toEqual({ code: 1009, reason: 'message-too-big' });
    expect(b.sent).toHaveLength(1);
    expect(hub.peerCount('room-one')).toBe(1);

    // 'ä' is 2 bytes: 32769 of them is 65538 bytes though only 32769 UTF-16 units.
    hub.message('room-one', b, 'ä'.repeat(32769));
    expect(b.closed?.code).toBe(1009);
  });

  test('binary frames close the sender with 1003', () => {
    const hub = new RoomHub();
    const [a, b] = [fakePeer(), fakePeer()] as [FakePeer, FakePeer];
    hub.join('room-one', a);
    hub.join('room-one', b);
    hub.message('room-one', a, new Uint8Array([1, 2, 3]));
    expect(a.closed).toEqual({ code: 1003, reason: 'text-only' });
    hub.message('room-one', b, new ArrayBuffer(4));
    expect(b.closed?.code).toBe(1003);
    expect(hub.size).toBe(0);
  });

  test('rooms vanish when empty and leave is idempotent', () => {
    const hub = new RoomHub();
    const a = fakePeer();
    hub.join('room-one', a);
    expect(hub.size).toBe(1);
    hub.leave('room-one', a);
    hub.leave('room-one', a);
    expect(hub.size).toBe(0);
    expect(hub.peerCount('room-one')).toBe(0);
  });

  test('a throwing peer does not break the fan-out', () => {
    const hub = new RoomHub();
    const [a, bad, good] = [fakePeer(), fakePeer(), fakePeer()] as [FakePeer, FakePeer, FakePeer];
    bad.send = () => {
      throw new Error('socket closed');
    };
    for (const peer of [a, bad, good]) hub.join('room-one', peer);
    hub.message('room-one', a, 'hi');
    expect(good.sent).toEqual(['hi']);
  });

  describe('idle expiry (injected clock)', () => {
    test('closes peers silent for 10 min with 4000 idle-timeout; only received messages count', () => {
      let now = 1_000;
      const hub = new RoomHub({ now: () => now });
      const [quiet, chatty] = [fakePeer(), fakePeer()] as [FakePeer, FakePeer];
      hub.join('room-one', quiet);
      hub.join('room-one', chatty);

      now += 599_999;
      hub.message('room-one', chatty, 'still here');
      expect(hub.sweepIdle()).toBe(0);

      now += 1; // quiet has now been silent for exactly 600 000 ms
      expect(hub.sweepIdle()).toBe(1);
      expect(quiet.closed).toEqual({ code: 4000, reason: 'idle-timeout' });
      expect(chatty.closed).toBeUndefined();
      expect(hub.peerCount('room-one')).toBe(1);

      now += 600_000;
      expect(hub.sweepIdle()).toBe(1);
      expect(chatty.closed).toEqual({ code: 4000, reason: 'idle-timeout' });
      expect(hub.size).toBe(0);
    });

    test('respects custom idleMs and an explicit `now`', () => {
      const hub = new RoomHub({ idleMs: 50, now: () => 0 });
      const a = fakePeer();
      hub.join('room-one', a);
      expect(hub.sweepIdle(49)).toBe(0);
      expect(hub.sweepIdle(50)).toBe(1);
      expect(a.closed).toEqual({ code: CLOSE.idleTimeout.code, reason: CLOSE.idleTimeout.reason });
    });

    test('startSweeper drives sweepIdle through the injected scheduler', () => {
      let now = 0;
      const hub = new RoomHub({ idleMs: 100, now: () => now });
      const a = fakePeer();
      hub.join('room-one', a);
      let tick: (() => void) | undefined;
      let intervalMs = 0;
      let stopped = false;
      const stop = hub.startSweeper(25, (fn, ms) => {
        tick = fn;
        intervalMs = ms;
        return () => {
          stopped = true;
        };
      });
      expect(intervalMs).toBe(25);
      now = 99;
      tick?.();
      expect(a.closed).toBeUndefined();
      now = 100;
      tick?.();
      expect(a.closed?.code).toBe(4000);
      stop();
      expect(stopped).toBe(true);
    });
  });
});

describe('utf8ByteLength', () => {
  test('matches TextEncoder for ASCII, 2/3/4-byte code points and lone surrogates', () => {
    for (const sample of ['', 'abc', 'ä', '€', '😀', 'a😀b', '\ud800', 'x\udc00y', '日本語']) {
      expect(utf8ByteLength(sample)).toBe(new TextEncoder().encode(sample).length);
    }
  });
});
