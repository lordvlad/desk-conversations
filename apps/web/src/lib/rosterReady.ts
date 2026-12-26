import type { Participant } from '@dc/core';
import { rosterStore } from '../state/roster';

/** Resolves with the persisted roster once `main.tsx`'s `rosterStore.load()` finished (immediately if it already did). */
export function whenRosterLoaded(): Promise<Participant[]> {
  const current = rosterStore.getState();
  if (current.loaded) return Promise.resolve(current.participants);
  const { promise, resolve } = Promise.withResolvers<Participant[]>();
  const unsubscribe = rosterStore.subscribe((state) => {
    if (!state.loaded) return;
    unsubscribe();
    resolve(state.participants);
  });
  return promise;
}
