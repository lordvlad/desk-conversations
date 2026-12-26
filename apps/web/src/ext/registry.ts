import { useSyncExternalStore } from 'react';

export type RegistryItem = { id: string; order?: number };

export type Registry<T extends RegistryItem> = {
  /** Adds (or replaces, by id) an item. Returns an unregister function. */
  register(item: T): () => void;
  /** Items sorted by `order` (default 100) then id. Stable array identity until the registry changes. */
  list(): readonly T[];
  get(id: string): T | undefined;
  subscribe(cb: () => void): () => void;
  /** React hook: re-renders when items are (un)registered. */
  useItems(): readonly T[];
};

export function createRegistry<T extends RegistryItem>(): Registry<T> {
  const map = new Map<string, T>();
  const listeners = new Set<() => void>();
  let snapshot: readonly T[] = [];
  const rebuild = () => {
    snapshot = [...map.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
    for (const l of listeners) l();
  };
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => void listeners.delete(cb);
  };
  return {
    register(item) {
      map.set(item.id, item);
      rebuild();
      return () => {
        if (map.get(item.id) === item) {
          map.delete(item.id);
          rebuild();
        }
      };
    },
    list: () => snapshot,
    get: (id) => map.get(id),
    subscribe,
    useItems: () => useSyncExternalStore(subscribe, () => snapshot, () => snapshot),
  };
}
