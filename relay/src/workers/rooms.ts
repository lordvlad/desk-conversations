import type { MiddlewareHandler } from 'hono';
import type { WorkerEnv } from './env.ts';

/**
 * `GET /room/:roomId` on Workers: hands the WebSocket upgrade to the room's Durable Object.
 * The app has already validated the room id and the Origin header.
 */
export const forwardToRoom: MiddlewareHandler = async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: { code: 'upgrade-required', message: 'Expected a WebSocket upgrade request.' } }, 426);
  }
  const rooms = (c.env as WorkerEnv).ROOMS;
  return rooms.get(rooms.idFromName(c.req.param('roomId') ?? '')).fetch(c.req.raw);
};
