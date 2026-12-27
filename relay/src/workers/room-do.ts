import { loadConfig } from '../config.ts';
import { CLOSE, utf8ByteLength } from '../rooms/policy.ts';
import type { CfWebSocket, DurableObjectState } from './cf.d.ts';
import { configEnv } from './env.ts';

/** Per-socket attachment; survives hibernation (a few bytes, far below the 2 KiB limit). */
type Attachment = { lastSeen: number };

const OPEN = 1;

/**
 * One chat room = one Durable Object (`ROOMS.idFromName(roomId)`).
 *
 * Same semantics as the Bun `RoomHub`: text relayed verbatim to every OTHER peer; binary → 1003;
 * > `maxMessageBytes` → 1009; the (max+1)th peer → 1013 `room-full`; a peer silent for `idleMs`
 * → 4000 `idle-timeout`. Uses the WebSocket Hibernation API, so an idle room costs nothing and
 * no in-memory state is relied on: peers come from `state.getWebSockets()`, the idle clock from
 * a per-socket attachment, and the sweep from a Durable Object alarm. Nothing is written to
 * storage; the alarm is deleted as soon as the room is empty.
 */
export class RoomDO {
  private readonly maxPeers: number;
  private readonly maxMessageBytes: number;
  private readonly idleMs: number;

  constructor(
    private readonly state: DurableObjectState,
    env: Record<string, unknown>,
  ) {
    const config = loadConfig(configEnv(env));
    this.maxPeers = config.maxRoomPeers;
    this.maxMessageBytes = config.maxMessageBytes;
    this.idleMs = config.roomIdleMs;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    if (this.livePeers().length >= this.maxPeers) {
      // A close code can only be delivered over an accepted socket: accept, then close at once.
      server.accept();
      server.close(CLOSE.roomFull.code, CLOSE.roomFull.reason);
      return new Response(null, { status: 101, webSocket: client });
    }

    this.state.acceptWebSocket(server);
    server.serializeAttachment({ lastSeen: Date.now() } satisfies Attachment);
    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + this.idleMs);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') {
      this.evict(ws, CLOSE.unsupportedData);
      return;
    }
    if (utf8ByteLength(message) > this.maxMessageBytes) {
      this.evict(ws, CLOSE.messageTooBig);
      return;
    }
    ws.serializeAttachment({ lastSeen: Date.now() } satisfies Attachment);
    for (const peer of this.livePeers()) {
      if (peer === ws) continue;
      try {
        peer.send(message);
      } catch {
        // A dead socket must not break the fan-out; its own close event cleans it up.
      }
    }
  }

  async webSocketClose(ws: CfWebSocket, code: number, reason: string): Promise<void> {
    try {
      // Complete the close handshake: since compatibility date 2026-04-07 the runtime no longer
      // replies to the peer's Close frame by itself. 1005/1006/1015 are reserved, never sent.
      ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason);
    } catch {
      // already closed
    }
    await this.clearAlarmIfEmpty();
  }

  async webSocketError(ws: CfWebSocket): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      // already closed
    }
    await this.clearAlarmIfEmpty();
  }

  /** Closes peers silent for `idleMs`, then re-arms the alarm for the next expiry (if any). */
  async alarm(): Promise<void> {
    const now = Date.now();
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const ws of this.livePeers()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      const expiry = (typeof attachment?.lastSeen === 'number' ? attachment.lastSeen : now) + this.idleMs;
      if (expiry <= now) this.evict(ws, CLOSE.idleTimeout);
      else nextExpiry = Math.min(nextExpiry, expiry);
    }
    if (Number.isFinite(nextExpiry)) await this.state.storage.setAlarm(nextExpiry);
    else await this.state.storage.deleteAlarm();
  }

  /** Sockets that are still open (a socket we just closed may linger in `getWebSockets`). */
  private livePeers(): CfWebSocket[] {
    return this.state.getWebSockets().filter((ws) => ws.readyState === OPEN);
  }

  private evict(ws: CfWebSocket, close: { code: number; reason: string }): void {
    try {
      ws.close(close.code, close.reason);
    } catch {
      // already closed
    }
  }

  private async clearAlarmIfEmpty(): Promise<void> {
    if (this.livePeers().length === 0) await this.state.storage.deleteAlarm();
  }
}
