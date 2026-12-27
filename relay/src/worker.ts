import type { Hono } from 'hono';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import type { ExecutionContext } from './workers/cf.d.ts';
import { configEnv, type WorkerEnv } from './workers/env.ts';
import { forwardToRoom } from './workers/rooms.ts';

export { RoomDO } from './workers/room-do.ts';

let app: Hono | undefined;

/**
 * Cloudflare Workers entry. Rooms run in the `RoomDO` Durable Object; the Google STT proxy is
 * Bun-only (Workers cannot do outbound gRPC), so `/proxy/google` answers 501.
 */
export default {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Response | Promise<Response> {
    app ??= createApp({
      config: loadConfig(configEnv(env)),
      target: 'workers',
      rooms: forwardToRoom,
      googleProxy: undefined,
    });
    return app.fetch(request, env, ctx);
  },
};
