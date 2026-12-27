/**
 * Room semantics shared by every relay target (Bun in-memory hub, Workers Durable Object).
 *
 * `WS /room/:roomId` relays every text message verbatim to all OTHER peers of the room.
 * Nothing is inspected, stored or logged. This file is pure (no runtime APIs) so it runs
 * unchanged on Bun and on Cloudflare Workers.
 */

export const MAX_ROOM_PEERS = 16;
export const MAX_MESSAGE_BYTES = 65536;
export const ROOM_IDLE_MS = 600_000;
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** WebSocket close codes + reasons the room protocol uses. */
export const CLOSE = {
  /** Binary frames are not part of the protocol. */
  unsupportedData: { code: 1003, reason: 'text-only' },
  /** A message exceeded `maxMessageBytes`. */
  messageTooBig: { code: 1009, reason: 'message-too-big' },
  /** The 17th (n+1th) peer of a room. 1013 = "try again later". */
  roomFull: { code: 1013, reason: 'room-full' },
  /** No message received from the peer for `idleMs`. */
  idleTimeout: { code: 4000, reason: 'idle-timeout' },
} as const;

/** What the hub needs from one connected client, on any target. */
export type RoomPeer = {
  send(text: string): void;
  close(code: number, reason: string): void;
};

export type RoomHubOptions = {
  maxPeers?: number;
  maxMessageBytes?: number;
  idleMs?: number;
  /** Injected clock (epoch ms); tests use a fake one. */
  now?: () => number;
};

export type RoomMessageData = string | ArrayBuffer | Uint8Array;

/** UTF-8 byte length of a JS string without allocating. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

type Member = { lastSeen: number };

/**
 * Pure in-memory room registry. Rooms exist only while they have peers.
 * The caller owns the transport: it feeds `join` / `message` / `leave` and calls
 * `sweepIdle` periodically (see {@link RoomHub.startSweeper}).
 */
export class RoomHub {
  readonly maxPeers: number;
  readonly maxMessageBytes: number;
  readonly idleMs: number;
  private readonly now: () => number;
  private readonly rooms = new Map<string, Map<RoomPeer, Member>>();

  constructor(options: RoomHubOptions = {}) {
    this.maxPeers = options.maxPeers ?? MAX_ROOM_PEERS;
    this.maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE_BYTES;
    this.idleMs = options.idleMs ?? ROOM_IDLE_MS;
    this.now = options.now ?? Date.now;
  }

  /** Number of live rooms. */
  get size(): number {
    return this.rooms.size;
  }

  peerCount(roomId: string): number {
    return this.rooms.get(roomId)?.size ?? 0;
  }

  /** Adds the peer to the room, or closes it with 1013 `room-full`. */
  join(roomId: string, peer: RoomPeer): { accepted: boolean } {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = new Map();
      this.rooms.set(roomId, room);
    }
    if (room.has(peer)) return { accepted: true };
    if (room.size >= this.maxPeers) {
      peer.close(CLOSE.roomFull.code, CLOSE.roomFull.reason);
      return { accepted: false };
    }
    room.set(peer, { lastSeen: this.now() });
    return { accepted: true };
  }

  /** Handles one frame received from `peer`: relay text, reject binary / oversize. */
  message(roomId: string, peer: RoomPeer, data: RoomMessageData): void {
    const room = this.rooms.get(roomId);
    const member = room?.get(peer);
    if (!room || !member) return;
    member.lastSeen = this.now();

    if (typeof data !== 'string') {
      this.evict(roomId, peer, CLOSE.unsupportedData);
      return;
    }
    if (utf8ByteLength(data) > this.maxMessageBytes) {
      this.evict(roomId, peer, CLOSE.messageTooBig);
      return;
    }
    for (const other of [...room.keys()]) {
      if (other === peer) continue;
      try {
        other.send(data);
      } catch {
        // A dead socket must not break the fan-out; its own close event cleans it up.
      }
    }
  }

  /** Removes the peer; deletes the room when it becomes empty. Safe to call twice. */
  leave(roomId: string, peer: RoomPeer): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.delete(peer);
    if (room.size === 0) this.rooms.delete(roomId);
  }

  /** Closes every peer that has not sent a message for `idleMs`. Returns how many. */
  sweepIdle(now: number = this.now()): number {
    let closed = 0;
    for (const [roomId, room] of [...this.rooms]) {
      for (const [peer, member] of [...room]) {
        if (now - member.lastSeen >= this.idleMs) {
          this.evict(roomId, peer, CLOSE.idleTimeout);
          closed++;
        }
      }
    }
    return closed;
  }

  /**
   * Runs `sweepIdle` every `intervalMs`. `schedule` is injectable for tests
   * (defaults to `setInterval`); returns a stop function.
   */
  startSweeper(
    intervalMs: number = Math.max(1_000, Math.min(30_000, Math.floor(this.idleMs / 4))),
    schedule: (fn: () => void, ms: number) => () => void = defaultSchedule,
  ): () => void {
    return schedule(() => {
      this.sweepIdle();
    }, intervalMs);
  }

  private evict(roomId: string, peer: RoomPeer, close: { code: number; reason: string }): void {
    this.leave(roomId, peer);
    try {
      peer.close(close.code, close.reason);
    } catch {
      // already closed
    }
  }
}

function defaultSchedule(fn: () => void, ms: number): () => void {
  const handle = setInterval(fn, ms);
  // Node/Bun return a Timer that can be unref'd so the sweeper never keeps the process alive.
  if (typeof handle === 'object' && handle !== null && 'unref' in handle) handle.unref();
  return () => clearInterval(handle);
}
