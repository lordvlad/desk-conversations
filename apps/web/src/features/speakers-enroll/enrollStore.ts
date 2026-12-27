import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { newId, type Participant } from '@dc/core';
import type { QualityFeedback } from '@dc/analysis';
import { getVoiceProfile, saveVoiceProfile } from '@dc/store';
import { applyMe, nextPaletteColor } from '../../components/participants/rules';
import { defaultSpeechLanguage } from '../../i18n';
import { rosterStore } from '../../state/roster';
import { classifyEnrollError, type EnrollError } from './errors';
import {
  addEmbedding,
  applyResult,
  grantConsent,
  initialFlow,
  nextPerson,
  recordedIds,
  rerecord,
  retake,
  setSelected,
  setTakeDone,
  skipCurrent,
  startRound,
  toggleSelected,
  type FlowState,
} from './flow';
import { defaultSelection, orderedPeople } from './people';
import { assembleProfiles, type SimilarPair, type StoredVoice } from './profileAssembly';
import { sentenceLanguage, type SentenceLanguage } from './sentences';
import { grantVoiceConsent, hasVoiceConsent } from './voices';

export type ModelsView = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** 0..1 download/initialisation progress */
  progress: number;
  embedder?: 'fp32' | 'int8';
  provider?: string;
};

export type MicView = 'idle' | 'starting' | 'on' | 'error';

export const idleQuality: QualityFeedback = { state: 'waiting', cleanMs: 0, targetMs: 6000, done: false, clipping: false };

export type EnrollState = {
  flow: FlowState;
  /** language of the displayed sentences (the speech language by default, switchable in the flow) */
  language: SentenceLanguage;
  /** no sentence: the person just talks */
  talkFreely: boolean;
  models: ModelsView;
  mic: MicView;
  /** live feedback of the current take */
  quality: QualityFeedback;
  error?: EnrollError;
  /** "sounds similar" warnings of this visit */
  similar: SimilarPair[];
  /** profiles are being computed / saved */
  saving: boolean;

  /** (re)initialises the flow; `ids` = deep-linked participant ids */
  begin(opts?: { ids?: readonly string[] }): void;
  acceptConsent(): void;
  toggle(id: string): void;
  addPerson(name: string): Promise<void>;
  /** "Start": records everybody ticked */
  start(): void;
  setLanguage(language: SentenceLanguage): void;
  setTalkFreely(value: boolean): void;
  /** recorder callbacks (also the entry points for driving the flow without a microphone) */
  recordClean(personId: string, embedding: Float32Array): void;
  /** `personId` = whose take the reading belongs to; readings of a person who is no longer current are dropped */
  setQuality(fb: QualityFeedback, personId?: string): void;
  setModels(patch: Partial<ModelsView>): void;
  setMic(mic: MicView): void;
  setError(error: EnrollError | undefined): void;
  fail(e: unknown): void;
  retry(): void;
  next(): Promise<void>;
  skip(): Promise<void>;
  rerecord(id: string): void;
  /** computes + saves the profiles of the finished round (also callable again after a failure) */
  finalize(): Promise<void>;
  setMe(id: string, isMe: boolean): Promise<void>;
  /** leaves the flow: drops every in-memory embedding (the models stay loaded) */
  reset(): void;
};

const roster = (): Participant[] => rosterStore.getState().participants;

const baseState = (): Pick<EnrollState, 'flow' | 'language' | 'talkFreely' | 'mic' | 'quality' | 'error' | 'similar' | 'saving'> => ({
  flow: initialFlow({ consent: hasVoiceConsent() }),
  language: sentenceLanguage(defaultSpeechLanguage()),
  talkFreely: false,
  mic: 'idle',
  quality: idleQuality,
  error: undefined,
  similar: [],
  saving: false,
});

/**
 * All state of the "Who's here?" flow. Exported so it can be driven without a microphone (smoke tests, tooling):
 * `begin()` → `acceptConsent()` → `toggle(id)` → `start()` → per person `recordClean(id, emb)` × n and
 * `setQuality({…, done: true})` → `next()` … → the summary appears when `finalize()` is done.
 */
export const enrollStore = createStore<EnrollState>((set, get) => {
  const patchFlow = (fn: (f: FlowState) => FlowState) => set((s) => ({ flow: fn(s.flow) }));

  return {
    ...baseState(),
    models: { status: 'idle', progress: 0 },

    begin(opts) {
      const list = roster();
      const flow = initialFlow({ consent: hasVoiceConsent(), selected: defaultSelection(list, opts?.ids) });
      set({ ...baseState(), flow });
    },

    acceptConsent() {
      grantVoiceConsent();
      patchFlow(grantConsent);
    },

    toggle(id) {
      patchFlow((f) => toggleSelected(f, id));
    },

    async addPerson(name) {
      const trimmed = name.trim();
      if (!trimmed) return;
      const list = roster();
      const person: Participant = {
        id: newId('p_'),
        name: trimmed,
        color: nextPaletteColor(list),
        side: 'left',
        isMe: false,
        aliases: [],
      };
      await rosterStore.getState().upsert(person);
      patchFlow((f) => setSelected(f, [...f.selected, person.id]));
    },

    start() {
      const ids = orderedPeople(roster()).map((p) => p.id);
      set({ error: undefined, quality: idleQuality });
      patchFlow((f) => startRound(f, ids));
    },

    setLanguage(language) {
      set({ language });
    },
    setTalkFreely(talkFreely) {
      set({ talkFreely });
    },

    recordClean(personId, embedding) {
      patchFlow((f) => addEmbedding(f, personId, embedding));
    },

    setQuality(quality, personId) {
      const { flow } = get();
      const id = flow.step === 'round' ? flow.queue[flow.current] : undefined;
      if (personId !== undefined && personId !== id) return;
      set({ quality });
      if (id) patchFlow((f) => setTakeDone(f, id, quality.done));
    },

    setModels(patch) {
      set((s) => ({ models: { ...s.models, ...patch } }));
    },
    setMic(mic) {
      set({ mic });
    },
    setError(error) {
      set({ error });
    },
    fail(e) {
      set({ error: classifyEnrollError(e) });
    },

    retry() {
      set({ quality: idleQuality });
      patchFlow(retake);
    },

    async next() {
      set({ quality: idleQuality });
      patchFlow(nextPerson);
      if (get().flow.step === 'processing') await get().finalize();
    },

    async skip() {
      set({ quality: idleQuality });
      patchFlow(skipCurrent);
      if (get().flow.step === 'processing') await get().finalize();
    },

    rerecord(id) {
      set({ error: undefined, quality: idleQuality });
      patchFlow((f) => rerecord(f, id));
    },

    async finalize() {
      const { flow } = get();
      set({ saving: true, error: undefined });
      try {
        const list = roster();
        const ids = recordedIds(flow);
        const recordings = [];
        for (const id of ids) {
          const person = list.find((p) => p.id === id);
          const take = flow.takes[id];
          if (!person || !take) continue;
          const old = person.profileId ? await getVoiceProfile(person.profileId).catch(() => undefined) : undefined;
          recordings.push({
            participantId: id,
            name: person.name,
            embeddings: take.embeddings,
            ...(person.profileId ? { profileId: person.profileId } : {}),
            ...(old ? { createdAt: old.createdAt } : {}),
          });
        }
        const stored: StoredVoice[] = [];
        for (const person of list) {
          if (!person.profileId || ids.includes(person.id)) continue;
          const profile = await getVoiceProfile(person.profileId).catch(() => undefined);
          if (profile) stored.push({ participantId: person.id, name: person.name, profile });
        }

        const result = assembleProfiles({ recordings, stored, now: Date.now(), newProfileId: () => newId('vp_') });
        for (const { participantId, profile } of result.profiles) {
          await saveVoiceProfile(profile);
          const person = roster().find((p) => p.id === participantId);
          if (person && person.profileId !== profile.id) await rosterStore.getState().upsert({ ...person, profileId: profile.id });
        }

        const enrolled = result.profiles.map((p) => p.participantId);
        const tooLittle = flow.queue.filter((id) => flow.status[id] !== 'skipped' && !enrolled.includes(id));
        set((s) => ({
          saving: false,
          similar: [...s.similar.filter((p) => !flow.queue.includes(p.a) && !flow.queue.includes(p.b)), ...result.similar],
          // the embeddings are not needed any more once they are stored
          flow: applyResult(
            { ...s.flow, takes: Object.fromEntries(Object.entries(s.flow.takes).map(([id, t]) => [id, { ...t, embeddings: [] }])) },
            { enrolled, tooLittle },
          ),
        }));
      } catch (e) {
        const error = classifyEnrollError(e);
        // an unclassified failure here is a storage problem
        set({ saving: false, error: error.kind === 'generic' ? { ...error, kind: 'saveFailed' } : error });
      }
    },

    async setMe(id, isMe) {
      for (const changed of applyMe(roster(), id, isMe)) await rosterStore.getState().upsert(changed);
    },

    reset() {
      set(baseState());
    },
  };
});

export const useEnroll = <T,>(selector: (s: EnrollState) => T): T => useStore(enrollStore, selector);
