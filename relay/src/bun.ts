import type { MiddlewareHandler } from 'hono';
import { upgradeWebSocket, websocket as honoWebsocket } from 'hono/bun';
import { createWSMessageEvent, WSContext, type WSMessageReceive } from 'hono/ws';
import { createApp } from './app.ts';
import { loadConfig, type RelayConfig } from './config.ts';
import { createGoogleProxySession, type GoogleProxyOptions, type GoogleProxySession } from './google/bridge.ts';
import { RoomHub, type RoomPeer } from './rooms/policy.ts';

/** Hard transport cap; rooms enforce the (smaller) `maxMessageBytes` themselves. */
const MAX_FRAME_BYTES = 1024 * 1024;
/** Bun closes idle HTTP connections after this; must exceed the 10 s token-mint timeout. */
const HTTP_IDLE_TIMEOUT_SECONDS = 30;

type WsData = Parameters<typeof honoWebsocket.open>[0]['data'];
type BunWs = Parameters<typeof honoWebsocket.open>[0];
type BunWsMessage = Parameters<typeof honoWebsocket.message>[1];

function toContext(ws: BunWs): WSContext {
  return new WSContext({
    send: (source, options) => {
      ws.send(source, options.compress);
    },
    raw: ws,
    readyState: ws.readyState,
    url: ws.data.url,
    protocol: ws.data.protocol,
    close: (code, reason) => {
      ws.close(code, reason);
    },
  });
}

/**
 * hono's stock `message` hands binary frames over as `message.buffer`, which is the whole
 * backing store of a pooled Buffer. This variant passes an exact view instead.
 */
const websocket = {
  ...honoWebsocket,
  maxPayloadLength: MAX_FRAME_BYTES,
  message(ws: BunWs, message: BunWsMessage) {
    const onMessage = ws.data.events.onMessage;
    if (!onMessage) return;
    // Binary frames arrive as an exact-size Uint8Array view. hono types the event data as
    // `ArrayBufferLike`; every handler in this file accepts typed-array views at runtime.
    const data: WSMessageReceive =
      typeof message === 'string'
        ? message
        : ArrayBuffer.isView(message)
          ? (new Uint8Array(message.buffer, message.byteOffset, message.byteLength) as unknown as ArrayBuffer)
          : message.buffer;
    try {
      onMessage(createWSMessageEvent(data), toContext(ws));
    } catch {
      // Never log: handlers may have touched user data. Drop the connection instead.
      ws.close(1011, 'internal-error');
    }
  },
};

export type BunRelayOptions = {
  config: RelayConfig;
  /** Upstream client for token minting (tests inject a mock). */
  fetch?: typeof fetch;
  /** Room registry; defaults to one built from `config`. */
  hub?: RoomHub;
  /** Listen port override; `0` picks an ephemeral port. Defaults to `config.port`. */
  port?: number;
  /** Google bridge options (tests point the gRPC target at a local mock). */
  google?: GoogleProxyOptions;
};

export type BunRelay = {
  server: Bun.Server<WsData>;
  hub: RoomHub;
  url: string;
  stop(): void;
};

function createRoomsHandler(hub: RoomHub): MiddlewareHandler {
  return upgradeWebSocket((c) => {
    const roomId = c.req.param('roomId') ?? '';
    let peer: RoomPeer | undefined;
    return {
      onOpen(_event, ws) {
        peer = { send: (text) => ws.send(text), close: (code, reason) => ws.close(code, reason) };
        hub.join(roomId, peer);
      },
      onMessage(event, _ws) {
        const data = event.data;
        if (!peer) return;
        if (typeof data === 'string' || data instanceof ArrayBuffer || data instanceof Uint8Array) {
          hub.message(roomId, peer, data);
        } else {
          hub.message(roomId, peer, new Uint8Array(0));
        }
      },
      onClose() {
        if (peer) hub.leave(roomId, peer);
      },
    };
  });
}

function createGoogleHandler(options?: GoogleProxyOptions): MiddlewareHandler {
  return upgradeWebSocket(() => {
    let session: GoogleProxySession | undefined;
    return {
      onOpen(_event, ws) {
        session = createGoogleProxySession(
          {
            send: (text) => ws.send(text),
            close: (code, reason) => ws.close(code, reason),
          },
          options,
        );
      },
      onMessage(event, _ws) {
        const data = event.data;
        if (typeof data === 'string' || data instanceof ArrayBuffer || data instanceof Uint8Array) {
          session?.onMessage(data);
        }
      },
      onClose() {
        session?.onClose();
      },
    };
  });
}

/** Starts the relay on Bun. Used by the entry point below and by the tests. */
export function startBunRelay(options: BunRelayOptions): BunRelay {
  const { config } = options;
  const hub =
    options.hub ??
    new RoomHub({
      maxPeers: config.maxRoomPeers,
      maxMessageBytes: config.maxMessageBytes,
      idleMs: config.roomIdleMs,
    });
  const stopSweeper = hub.startSweeper();

  const googleProxy = config.googleProxy ? createGoogleHandler(options.google) : undefined;
  const app = createApp({
    config,
    target: 'bun',
    ...(options.fetch ? { fetch: options.fetch } : {}),
    rooms: createRoomsHandler(hub),
    ...(googleProxy ? { googleProxy } : {}),
  });

  const server = Bun.serve({
    port: options.port ?? config.port,
    fetch: app.fetch,
    websocket,
    idleTimeout: HTTP_IDLE_TIMEOUT_SECONDS,
  });

  return {
    server,
    hub,
    url: `http://${server.hostname}:${server.port}`,
    stop() {
      stopSweeper();
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  const config = loadConfig(process.env);
  const relay = startBunRelay({ config });
  const shutdown = () => {
    relay.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  // Startup banner only: no request data is ever logged.
  console.log(
    `deskconv-relay listening on :${relay.server.port} (origins: ${config.allowedOrigins.join(', ')}; google proxy: ${config.googleProxy ? 'on' : 'off'})`,
  );
}
