import { createContext, useContext, type ReactNode } from 'react';
import { transcriptStore, type TranscriptStore } from '@dc/store';
import type { BubbleDecorationDef } from '../../ext/live';

const StoreContext = createContext<TranscriptStore>(transcriptStore);

/**
 * Selects which transcript store the transcript components read. The default is the live (global)
 * `transcriptStore`; the history detail screen and guest views provide their own.
 */
export function TranscriptStoreProvider({ store, children }: { store: TranscriptStore; children: ReactNode }) {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export const useTranscriptStore = (): TranscriptStore => useContext(StoreContext);

/** Localised strings the bubbles need; computed once per language in `TranscriptView` (bubbles don't use `useTranslation`). */
export type TranscriptLabels = {
  unknownSpeaker: string;
  /** "at" in "at 1:23" — screen-reader prefix of timestamps */
  timeAt: string;
  soundPrefix: string;
};

/** Everything below `TranscriptView` shares through this context; it only changes when the registry or language does. */
export type TranscriptEnv = {
  store: TranscriptStore;
  /** BCP-47 speech language → `lang` attribute of the transcript text */
  language: string | undefined;
  decorations: readonly BubbleDecorationDef[];
  labels: TranscriptLabels;
  interactive: boolean;
};

export const TranscriptEnvContext = createContext<TranscriptEnv | undefined>(undefined);

export function useTranscriptEnv(): TranscriptEnv {
  const env = useContext(TranscriptEnvContext);
  if (!env) throw new Error('transcript components must be rendered inside <TranscriptView>');
  return env;
}
