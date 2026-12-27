import { createStore } from 'zustand/vanilla';

export type RemoteErrorCode =
  /** the user shared a tab/screen without ticking "share audio" */
  | 'noAudio'
  /** browser can't deliver audio (Firefox/Safari/mobile …) — see `support.ts` */
  | 'unsupported'
  /** the selected engine takes only the default microphone */
  | 'noTrackInput'
  /** the selected engine can't run a second session */
  | 'tooMany'
  | 'unknown';

export type RemoteState =
  | { state: 'idle' }
  | { state: 'requesting' }
  | { state: 'live'; sourceId: string }
  /** the user pressed "Stop sharing" in the browser (or closed the shared tab) */
  | { state: 'ended' }
  | { state: 'error'; code: RemoteErrorCode; message?: string };

export const remoteStore = createStore<RemoteState>(() => ({ state: 'idle' }));
export const setRemoteState = (s: RemoteState): void => remoteStore.setState(s, true);
