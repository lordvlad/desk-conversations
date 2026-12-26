import { createStore } from 'zustand/vanilla';

/** Segment ids in which the user's name was heard (drives the bubble highlight). */
export const mentionStore = createStore<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

export function setMention(id: string, hit: boolean): void {
  const { ids } = mentionStore.getState();
  if (ids.has(id) === hit) return;
  const next = new Set(ids);
  if (hit) next.add(id);
  else next.delete(id);
  mentionStore.setState({ ids: next });
}

export function clearMentions(): void {
  if (mentionStore.getState().ids.size > 0) mentionStore.setState({ ids: new Set() });
}
