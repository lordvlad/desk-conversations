/**
 * Tiny stand-in for the relay's room endpoint, implementing exactly the cross-slice contract:
 * `WS /room/:roomId` forwards every text message verbatim to all OTHER peers in the room; no inspection, max 16 peers,
 * 64 KB message cap, rooms vanish when empty, 10 min idle timeout.
 * Test fixture only (`bun packages/rtc/src/testing/mockRelay.ts` serves it for browser smoke tests).
 */
import type { Server, ServerWebSocket } from 'bun';

type Data = { room: string; idle?: ReturnType<typeof setTimeout> };

export type MockRelay = {
  server: Server<Data>;
  url: string;
  rooms: Map<string, Set<ServerWebSocket<Data>>>;
  /** raw text of every message the relay saw (to assert it only ever sees ciphertext) */
  seen: string[];
  stop(): void;
};

export const MAX_PEERS = 16;
export const MAX_MESSAGE = 64 * 1024;
export const IDLE_MS = 10 * 60 * 1000;

export function startMockRelay(port = 0, idleMs = IDLE_MS): MockRelay {
  const rooms = new Map<string, Set<ServerWebSocket<Data>>>();
  const seen: string[] = [];
  const bump = (ws: ServerWebSocket<Data>) => {
    clearTimeout(ws.data.idle);
    ws.data.idle = setTimeout(() => ws.close(1000, 'idle'), idleMs);
  };
  const server = Bun.serve<Data>({
    port,
    fetch(req, srv) {
      const m = /^\/room\/([^/]+)$/.exec(new URL(req.url).pathname);
      if (!m) return new Response('not found', { status: 404 });
      const room = decodeURIComponent(m[1]!);
      if ((rooms.get(room)?.size ?? 0) >= MAX_PEERS) return new Response('room full', { status: 429 });
      if (srv.upgrade(req, { data: { room } })) return undefined;
      return new Response('expected websocket', { status: 426 });
    },
    websocket: {
      maxPayloadLength: MAX_MESSAGE,
      open(ws) {
        let set = rooms.get(ws.data.room);
        if (!set) rooms.set(ws.data.room, (set = new Set()));
        set.add(ws);
        bump(ws);
      },
      message(ws, message) {
        if (typeof message !== 'string') return;
        bump(ws);
        seen.push(message);
        for (const peer of rooms.get(ws.data.room) ?? []) if (peer !== ws) peer.send(message);
      },
      close(ws) {
        clearTimeout(ws.data.idle);
        const set = rooms.get(ws.data.room);
        set?.delete(ws);
        if (set?.size === 0) rooms.delete(ws.data.room);
      },
    },
  });
  return {
    server,
    url: `http://127.0.0.1:${server.port}`,
    rooms,
    seen,
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const r = startMockRelay(Number(process.env.PORT ?? 8787));
  console.log(`mock relay listening on ${r.url}`);
}
