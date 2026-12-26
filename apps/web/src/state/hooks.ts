import { useStore } from 'zustand';
import { settingsStore, transcriptStore } from '@dc/store';
import { sessionStatusStore } from '../session/status';
import { rosterStore } from './roster';

type TranscriptState = ReturnType<typeof transcriptStore.getState>;
type SettingsState = ReturnType<typeof settingsStore.getState>;
type SessionStatusState = ReturnType<typeof sessionStatusStore.getState>;
type RosterState = ReturnType<typeof rosterStore.getState>;

/** Live transcript (segments, participants, timeline). Select narrowly: `useTranscript(s => s.segments[id])`. */
export const useTranscript = <T,>(selector: (s: TranscriptState) => T): T => useStore(transcriptStore, selector);
/** Persisted user settings (appearance, engine, language …). */
export const useSettings = <T,>(selector: (s: SettingsState) => T): T => useStore(settingsStore, selector);
/** Capture-session status (phase, sources, latency, error). */
export const useSessionStatus = <T,>(selector: (s: SessionStatusState) => T): T => useStore(sessionStatusStore, selector);
/** Participant roster (persisted "regulars"). */
export const useRoster = <T,>(selector: (s: RosterState) => T): T => useStore(rosterStore, selector);
