import { createStore } from 'zustand/vanilla';
import type { DedupDecision, DedupStrength } from '@dc/rtc';
import { readCrosstalk } from './settingsKeys';

const MAX = 200;

type State = {
  strength: DedupStrength;
  /** newest first */
  entries: DedupDecision[];
  push(d: DedupDecision): void;
  clear(): void;
};

/** Cross-talk filter strength and what it dropped or retracted this session (debug view in the guests drawer). */
export const dedupLog = createStore<State>((set) => ({
  strength: readCrosstalk(),
  entries: [],
  push: (d) => set((s) => ({ entries: [d, ...s.entries].slice(0, MAX) })),
  clear: () => set({ entries: [] }),
}));
