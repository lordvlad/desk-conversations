import { createStore } from 'zustand/vanilla';
import { newId, type Participant } from '@dc/core';
import { deleteParticipant, listParticipants, transcriptStore, upsertParticipant } from '@dc/store';
import { i18next } from '../i18n';

/**
 * The participant roster = persisted "regulars" (Dexie `participants` table). Every session starts with this
 * roster; edits made during a live session are pushed into the transcript store (and guests via ops).
 */
export type RosterState = {
  loaded: boolean;
  participants: Participant[];
  load(): Promise<void>;
  upsert(p: Participant): Promise<void>;
  remove(id: string): Promise<void>;
  /** moves aliases of `fromId` to `intoId`, repoints transcript segments, removes `fromId` */
  merge(fromId: string, intoId: string): Promise<void>;
};

export function defaultRoster(): Participant[] {
  const t = i18next.t.bind(i18next);
  return [
    { id: newId('p_'), name: t('participants:defaults.partner'), color: 'palette:1', side: 'left', isMe: false, aliases: [] },
    { id: newId('p_'), name: t('participants:defaults.me'), color: 'palette:4', side: 'right', isMe: true, aliases: [] },
  ];
}

const syncLive = (participants: Participant[]) => {
  if (transcriptStore.getState().session) transcriptStore.getState().setParticipants(participants);
};

export const rosterStore = createStore<RosterState>((set, get) => ({
  loaded: false,
  participants: [],
  async load() {
    let list = await listParticipants();
    if (list.length === 0) {
      list = defaultRoster();
      for (const p of list) await upsertParticipant(p);
    }
    set({ participants: list, loaded: true });
  },
  async upsert(p) {
    await upsertParticipant(p);
    const cur = get().participants;
    const next = cur.some((x) => x.id === p.id) ? cur.map((x) => (x.id === p.id ? p : x)) : [...cur, p];
    set({ participants: next });
    syncLive(next);
  },
  async remove(id) {
    await deleteParticipant(id);
    const next = get().participants.filter((p) => p.id !== id);
    set({ participants: next });
    syncLive(next);
  },
  async merge(fromId, intoId) {
    const { participants } = get();
    const from = participants.find((p) => p.id === fromId);
    const into = participants.find((p) => p.id === intoId);
    if (!from || !into || from.id === into.id) return;
    const ids = Object.values(transcriptStore.getState().segments)
      .filter((s) => s.speakerId === fromId)
      .map((s) => s.id);
    if (ids.length) transcriptStore.getState().reattribute(ids, intoId, 'manual');
    await get().upsert({ ...into, aliases: [...new Set([...into.aliases, from.name, ...from.aliases])] });
    await get().remove(fromId);
  },
}));

/** The participant a single un-diarized mic is attributed to: first non-"Me" participant. */
export function primaryParticipantId(list: readonly Participant[]): string | undefined {
  return (list.find((p) => !p.isMe) ?? list[0])?.id;
}
