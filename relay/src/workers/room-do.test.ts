import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { CfWebSocket, DurableObjectState } from './cf.d.ts';
import { RoomDO } from './room-do.ts';

const OPEN = 1;
const CLOSED = 3;

/** A hibernating server-side socket: records what the DO sends/closes with. */
class FakeSocket {
  readyState = OPEN;
  sent: string[] = [];
  closed: { code: number; reason: string } | undefined;
  accepted: 'hibernating' | 'legacy' | undefined;
  private attachment: unknown = null;
  send(data: string): void {
    this.sent.push(data);
  }
  close(code: number, reason: string): void {
    this.readyState = CLOSED;
    this.closed ??= { code, reason };
  }
  accept(): void {
    this.accepted = 'legacy';
  }
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

class FakeState {
  readonly sockets: FakeSocket[] = [];
  alarmAt: number | null = null;
  readonly storage = {
    getAlarm: async (): Promise<number | null> => this.alarmAt,
    setAlarm: async (at: number | Date): Promise<void> => {
      this.alarmAt = typeof at === 'number' ? at : at.getTime();
    },
    deleteAlarm: async (): Promise<void> => {
      this.alarmAt = null;
    },
  };
  acceptWebSocket(ws: unknown): void {
    const socket = ws as FakeSocket;
    socket.accepted = 'hibernating';
    this.sockets.push(socket);
  }
  getWebSockets(): CfWebSocket[] {
    return this.sockets as unknown as CfWebSocket[];
  }
}

const upgrade = () => new Request('https://relay.test/room/room-0001', { headers: { Upgrade: 'websocket' } });

// The Workers-only global the DO constructs sockets from; typed locally because bun's lib lacks it.
const runtime = globalThis as unknown as { WebSocketPair?: unknown };

let pairs: FakeSocket[][];

beforeEach(() => {
  pairs = [];
  setSystemTime(new Date('2026-12-26T10:00:00Z'));
  runtime.WebSocketPair = class {
    0 = new FakeSocket();
    1 = new FakeSocket();
    constructor() {
      pairs.push([this[0], this[1]]);
    }
  };
});

afterEach(() => {
  setSystemTime();
  delete runtime.WebSocketPair;
});

function makeRoom(env: Record<string, unknown> = {}) {
  const state = new FakeState();
  const room = new RoomDO(state as unknown as DurableObjectState, env);
  const join = async (): Promise<FakeSocket> => {
    const response = await room.fetch(upgrade());
    expect(response.status).toBe(101);
    const server = pairs.at(-1)?.[1];
    if (!server) throw new Error('no socket pair created');
    return server;
  };
  const asWs = (socket: FakeSocket) => socket as unknown as CfWebSocket;
  return { state, room, join, asWs };
}

describe('RoomDO', () => {
  test('rejects a non-WebSocket request with 426', async () => {
    const { room } = makeRoom();
    expect((await room.fetch(new Request('https://relay.test/room/room-0001'))).status).toBe(426);
  });

  test('accepts peers as hibernatable sockets', async () => {
    const { join } = makeRoom();
    expect((await join()).accepted).toBe('hibernating');
  });

  test('relays text verbatim to every other peer, never back to the sender', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b, c] = [await join(), await join(), await join()] as [FakeSocket, FakeSocket, FakeSocket];
    const payload = '{"sdp":"v=0\\r\\n","emoji":"😀"}';
    room.webSocketMessage(asWs(a), payload);
    expect(b.sent).toEqual([payload]);
    expect(c.sent).toEqual([payload]);
    expect(a.sent).toEqual([]);
  });

  test('a closed peer no longer receives messages', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b] = [await join(), await join()] as [FakeSocket, FakeSocket];
    b.readyState = CLOSED;
    room.webSocketMessage(asWs(a), 'x');
    expect(b.sent).toEqual([]);
  });

  test('a send failure on one peer does not stop the fan-out', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b, c] = [await join(), await join(), await join()] as [FakeSocket, FakeSocket, FakeSocket];
    b.send = () => {
      throw new Error('dead');
    };
    room.webSocketMessage(asWs(a), 'x');
    expect(c.sent).toEqual(['x']);
  });

  test('binary frames close the sender with 1003 and are not relayed', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b] = [await join(), await join()] as [FakeSocket, FakeSocket];
    room.webSocketMessage(asWs(a), new ArrayBuffer(4));
    expect(a.closed).toEqual({ code: 1003, reason: 'text-only' });
    expect(b.sent).toEqual([]);
  });

  test('messages over 64 KiB close the sender with 1009; exactly 64 KiB is relayed', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b] = [await join(), await join()] as [FakeSocket, FakeSocket];
    room.webSocketMessage(asWs(a), 'x'.repeat(65536));
    expect(b.sent).toHaveLength(1);
    expect(a.closed).toBeUndefined();
    room.webSocketMessage(asWs(a), 'x'.repeat(65537));
    expect(a.closed).toEqual({ code: 1009, reason: 'message-too-big' });
    expect(b.sent).toHaveLength(1);
  });

  test('the size limit counts UTF-8 bytes, not UTF-16 units', async () => {
    const { room, join, asWs } = makeRoom();
    const [a, b] = [await join(), await join()] as [FakeSocket, FakeSocket];
    room.webSocketMessage(asWs(a), 'é'.repeat(32768)); // 65536 bytes
    expect(b.sent).toHaveLength(1);
    room.webSocketMessage(asWs(a), 'é'.repeat(32769)); // 65538 bytes
    expect(a.closed?.code).toBe(1009);
  });

  test('the 17th peer is accepted then closed with 1013 room-full', async () => {
    const { state, join } = makeRoom();
    for (let i = 0; i < 16; i++) await join();
    const extra = await join();
    expect(extra.closed).toEqual({ code: 1013, reason: 'room-full' });
    expect(extra.accepted).toBe('legacy');
    expect(state.sockets).not.toContain(extra);
    expect(state.sockets.filter((s) => s.readyState === OPEN)).toHaveLength(16);
  });

  test('a freed slot can be taken again', async () => {
    const { room, state, join, asWs } = makeRoom();
    for (let i = 0; i < 16; i++) await join();
    const leaver = state.sockets[0] as FakeSocket;
    leaver.readyState = CLOSED;
    await room.webSocketClose(asWs(leaver), 1000, '');
    const again = await join();
    expect(again.closed).toBeUndefined();
  });

  test('MAX_ROOM_PEERS / MAX_MESSAGE_BYTES vars override the defaults (numbers allowed)', async () => {
    const { room, join, asWs } = makeRoom({ MAX_ROOM_PEERS: 2, MAX_MESSAGE_BYTES: '10' });
    const [a, b] = [await join(), await join()] as [FakeSocket, FakeSocket];
    expect((await join()).closed?.code).toBe(1013);
    room.webSocketMessage(asWs(a), '12345678901');
    expect(a.closed?.code).toBe(1009);
    expect(b.sent).toEqual([]);
  });

  test('arms one idle alarm on join and sweeps only peers silent for 10 minutes', async () => {
    const { room, state, join, asWs } = makeRoom();
    const idle = await join();
    const t0 = Date.now();
    expect(state.alarmAt).toBe(t0 + 600_000);

    setSystemTime(new Date(t0 + 300_000));
    const active = await join();
    expect(state.alarmAt).toBe(t0 + 600_000); // not re-armed by the second joiner

    setSystemTime(new Date(t0 + 500_000));
    room.webSocketMessage(asWs(active), 'hi'); // refreshes `active`, `idle` stays silent
    expect(idle.sent).toEqual(['hi']); // a *received* message by others does not count for `idle`

    setSystemTime(new Date(t0 + 600_000));
    await room.alarm();
    expect(idle.closed).toEqual({ code: 4000, reason: 'idle-timeout' });
    expect(active.closed).toBeUndefined();
    expect(state.alarmAt).toBe(t0 + 500_000 + 600_000); // rescheduled for the remaining peer
  });

  test('ping/pong style activity does not count: only messages received from the peer', async () => {
    const { room, state, join, asWs } = makeRoom();
    const quiet = await join();
    const chatty = await join();
    const t0 = Date.now();
    for (let minute = 1; minute <= 9; minute++) {
      setSystemTime(new Date(t0 + minute * 60_000));
      room.webSocketMessage(asWs(chatty), 'tick');
    }
    setSystemTime(new Date(t0 + 600_000));
    await room.alarm();
    expect(quiet.closed?.code).toBe(4000);
    expect(chatty.closed).toBeUndefined();
    expect(state.alarmAt).toBe(t0 + 9 * 60_000 + 600_000);
  });

  test('the alarm is cleared when the sweep empties the room', async () => {
    const { room, state, join } = makeRoom();
    const only = await join();
    setSystemTime(new Date(Date.now() + 600_000));
    await room.alarm();
    expect(only.closed?.code).toBe(4000);
    expect(state.alarmAt).toBeNull();
  });

  test('the alarm is cleared when the last peer leaves; a rejoin starts a fresh room', async () => {
    const { room, state, join, asWs } = makeRoom();
    const a = await join();
    const b = await join();
    a.readyState = CLOSED;
    await room.webSocketClose(asWs(a), 1000, 'bye');
    expect(state.alarmAt).not.toBeNull();
    b.readyState = CLOSED;
    await room.webSocketClose(asWs(b), 1001, 'bye');
    expect(state.alarmAt).toBeNull();
    const c = await join();
    expect(state.alarmAt).toBe(Date.now() + 600_000);
    expect(c.closed).toBeUndefined();
  });

  test('webSocketClose completes the handshake and maps reserved codes to 1000', async () => {
    const { room, join, asWs } = makeRoom();
    const a = await join();
    await room.webSocketClose(asWs(a), 1005, '');
    expect(a.closed?.code).toBe(1000);
  });

  test('webSocketError closes the socket with 1011', async () => {
    const { room, state, join, asWs } = makeRoom();
    const a = await join();
    await room.webSocketError(asWs(a));
    expect(a.closed?.code).toBe(1011);
    expect(state.alarmAt).toBeNull();
  });

  test('survives a wake-up: state is rebuilt from sockets and attachments only', async () => {
    const { room, state, join, asWs } = makeRoom();
    const a = await join();
    const b = await join();
    const reborn = new RoomDO(state as unknown as DurableObjectState, {}); // fresh instance, same sockets
    reborn.webSocketMessage(asWs(a), 'after-hibernation');
    expect(b.sent).toEqual(['after-hibernation']);
    void room;
  });
});
