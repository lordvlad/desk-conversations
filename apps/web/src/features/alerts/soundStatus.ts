import { createStore } from 'zustand/vanilla';
import type { DetectorStatus } from '@dc/alerts';

/** State of the YAMNet pipeline for the UI (Alerts settings, live-view popover, error banner). */
export const soundStatusStore = createStore<DetectorStatus>(() => ({ state: 'idle' }));
