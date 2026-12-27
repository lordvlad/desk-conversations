import { getRuntimeEnv, type Participant } from '@dc/core';
import { AudioPermissionError, NoAudioInputError, NoAudioTrackError, createTabSource, type LiveAudioSource } from '@dc/audio';
import { settingsStore } from '@dc/store';
import { getEngine, type SttEngine } from '@dc/engines';
import { i18next } from '../../i18n';
import { CaptureError, sessionStatusStore, type CaptionSession } from '../../session';
import { rosterStore } from '../../state/roster';
import { remoteStore, setRemoteState, type RemoteErrorCode } from './remoteStore';
import { currentRemoteCallSupport } from './support';

/** Stable id of the roster entry the remote side is attributed to (source identity → exact attribution). */
export const REMOTE_PARTICIPANT_ID = 'p_remote';

/** getDisplayMedia hints: raw audio (no processing that would mangle speech), tab or system audio, not this tab. */
export const REMOTE_DISPLAY_CONSTRAINTS = {
  video: true,
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  systemAudio: 'include',
  selfBrowserSurface: 'exclude',
  preferCurrentTab: false,
} as unknown as DisplayMediaStreamOptions;

/** Why `engine` cannot take a second, track-based audio source next to `activeSources` running ones — or undefined. */
export function remoteEngineProblem(
  engine: Pick<SttEngine, 'capabilities'>,
  activeSources: number,
  config: Record<string, unknown> = {},
): Extract<RemoteErrorCode, 'noTrackInput' | 'tooMany'> | undefined {
  const cap = engine.capabilities(getRuntimeEnv(), config);
  if (!cap.trackInput) return 'noTrackInput';
  if (activeSources >= cap.maxConcurrentSessions) return 'tooMany';
  return undefined;
}

const engineConfig = (engineId: string): Record<string, unknown> => settingsStore.getState().engineConfigs[engineId] ?? {};

/** Checks that can be done before any permission prompt (browser, engine). */
export function remotePreflight(engineId: string, activeSources: number): RemoteErrorCode | undefined {
  if (!currentRemoteCallSupport().supported) return 'unsupported';
  const engine = getEngine(engineId);
  return engine ? remoteEngineProblem(engine, activeSources, engineConfig(engineId)) : undefined;
}

/** Opens the browser's tab/screen picker. Resolves `undefined` when the user cancels the picker. */
export async function requestRemoteAudio(): Promise<LiveAudioSource | undefined> {
  setRemoteState({ state: 'requesting' });
  try {
    const handle = await createTabSource({ label: i18next.t('remote:label.remote'), constraints: REMOTE_DISPLAY_CONSTRAINTS });
    return handle;
  } catch (e) {
    if (e instanceof AudioPermissionError) setRemoteState({ state: 'idle' }); // picker dismissed / denied
    else if (e instanceof NoAudioTrackError) setRemoteState({ state: 'error', code: 'noAudio' });
    else if (e instanceof NoAudioInputError) setRemoteState({ state: 'error', code: 'unsupported' });
    else setRemoteState({ state: 'error', code: 'unknown', message: (e as Error).message });
    return undefined;
  }
}

/** Makes sure the roster has the "Remote" participant (renamable by the user, e.g. to the name of the caller). */
export async function ensureRemoteParticipant(): Promise<Participant> {
  if (!rosterStore.getState().loaded) await rosterStore.getState().load();
  const existing = rosterStore.getState().participants.find((p) => p.id === REMOTE_PARTICIPANT_ID);
  if (existing) return existing;
  const participant: Participant = {
    id: REMOTE_PARTICIPANT_ID,
    name: i18next.t('remote:participant'),
    color: 'palette:5',
    side: 'left',
    isMe: false,
    aliases: [],
  };
  await rosterStore.getState().upsert(participant);
  return participant;
}

/**
 * Adds an already-captured tab/system audio handle as source "Remote" with its own engine session. If the user stops
 * sharing, the source is closed and the state becomes `ended` (the banner offers to share again).
 */
export async function attachRemoteAudio(session: CaptionSession, handle: LiveAudioSource): Promise<boolean> {
  try {
    const participant = await ensureRemoteParticipant();
    const source = await session.addSource(handle, { participantId: participant.id, label: i18next.t('remote:label.remote') });
    setRemoteState({ state: 'live', sourceId: source.id });
    let finished = false;
    handle.onEnded(() => {
      if (finished) return;
      finished = true;
      void session.removeSource(source.id).catch(() => undefined);
      if (remoteStore.getState().state === 'live') setRemoteState({ state: 'ended' });
    });
    session.onStop(() => {
      finished = true;
      setRemoteState({ state: 'idle' });
    });
    return true;
  } catch (e) {
    // addSource closes the handle when it refuses the source up front; for engine failures it has already published
    // a fatal error for the WHOLE session — the room microphone still works, so undo that and report only ours.
    await session.removeSource(handle.id).catch(() => undefined);
    await handle.stop().catch(() => undefined);
    const status = sessionStatusStore.getState();
    const othersLive = Object.values(status.sources).some((s) => s.state === 'live');
    if (status.phase === 'error' && othersLive) sessionStatusStore.setState({ phase: 'live', error: undefined });
    const code: RemoteErrorCode = e instanceof CaptureError && e.code === 'tooManySources' ? 'tooMany' : 'unknown';
    setRemoteState({ state: 'error', code, message: (e as Error).message });
    return false;
  }
}

/** Picker → source, for a running session (live-view button). */
export async function shareRemoteAudio(session: CaptionSession): Promise<boolean> {
  const problem = remotePreflight(session.engine.id, session.listSources().length);
  if (problem) {
    setRemoteState({ state: 'error', code: problem });
    return false;
  }
  const handle = await requestRemoteAudio();
  return handle ? attachRemoteAudio(session, handle) : false;
}

export async function stopRemoteAudio(session: CaptionSession): Promise<void> {
  const cur = remoteStore.getState();
  if (cur.state === 'live') await session.removeSource(cur.sourceId);
  setRemoteState({ state: 'idle' });
}
