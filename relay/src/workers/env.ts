import type { DurableObjectNamespace } from './cf.d.ts';

export type WorkerEnv = {
  /** Durable Object namespace of `RoomDO`, one object per room id. */
  ROOMS: DurableObjectNamespace;
} & Record<string, unknown>;

/**
 * The string/number/boolean entries of the Workers `env` (vars), as strings, for `loadConfig`.
 * Bindings (`ROOMS`) are skipped, and a numeric `[vars]` entry (`MAX_ROOM_PEERS = 8`) still works.
 */
export function configEnv(env: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
  }
  return out;
}
