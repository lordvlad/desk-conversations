import type { SttEngine } from './types';

const engines = new Map<string, SttEngine>();
const subscribers = new Set<(engines: SttEngine[]) => void>();
let snapshot: SttEngine[] = Object.freeze([]) as unknown as SttEngine[];

function changed(): void {
  snapshot = Object.freeze([...engines.values()]) as unknown as SttEngine[];
  for (const cb of [...subscribers]) {
    try {
      cb(snapshot);
    } catch (e) {
      console.error('engine registry subscriber failed', e);
    }
  }
}

/** Registers an engine. Re-registering the very same instance is a no-op; a different engine with the same id throws. */
export function registerEngine(engine: SttEngine): void {
  const existing = engines.get(engine.id);
  if (existing) {
    if (existing === engine) return;
    throw new Error(`STT engine "${engine.id}" is already registered`);
  }
  engines.set(engine.id, engine);
  changed();
}

export function unregisterEngine(id: string): void {
  if (engines.delete(id)) changed();
}

export function getEngine(id: string): SttEngine | undefined {
  return engines.get(id);
}

/**
 * Engines in registration order. The returned array is a frozen snapshot that keeps its identity until the
 * registry changes (safe as a `useSyncExternalStore` snapshot) — copy before mutating.
 */
export function listEngines(): SttEngine[] {
  return snapshot;
}

/** `cb` receives the new engine list after every registration change. Returns the unsubscribe function. */
export function subscribeEngines(cb: (engines: SttEngine[]) => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}
