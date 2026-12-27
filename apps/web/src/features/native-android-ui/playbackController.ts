import { errorCode, errorMessage } from './native';

export type PlaybackFailure = 'unsupported' | 'denied' | 'tooManySources' | 'noSession' | 'failed';

export type PlaybackStartResult = { ok: true; sourceId: string } | { ok: false; reason: PlaybackFailure; message?: string };

/** What the controller needs from a live session. */
export type PlaybackSession<H> = {
  addSource(handle: H, o: { label: string }): Promise<{ id: string }>;
  removeSource(sourceId: string): Promise<void>;
};

export type PlaybackDeps<H extends { stop(): Promise<void> }> = {
  isSupported(): Promise<{ supported: boolean }>;
  /** system screen-capture consent */
  requestProjection(): Promise<{ granted: boolean }>;
  /** starts native capture and wraps it as an audio source (kind `playback`) */
  createSource(): Promise<H>;
  getSession(): PlaybackSession<H> | undefined;
  /** localized label of the new source */
  label: string;
};

/**
 * Call-audio capture start: consent → native capture → source in the live session. The rationale dialog is the
 * caller's job (it runs before this). Any failure after the native capture started stops it again.
 */
export async function startPlaybackCapture<H extends { stop(): Promise<void> }>(deps: PlaybackDeps<H>): Promise<PlaybackStartResult> {
  const session = deps.getSession();
  if (!session) return { ok: false, reason: 'noSession' };
  try {
    if (!(await deps.isSupported()).supported) return { ok: false, reason: 'unsupported' };
    if (!(await deps.requestProjection()).granted) return { ok: false, reason: 'denied' };
  } catch (e) {
    return { ok: false, reason: 'failed', message: errorMessage(e) };
  }
  let handle: H;
  try {
    handle = await deps.createSource();
  } catch (e) {
    return { ok: false, reason: 'failed', message: errorMessage(e) };
  }
  try {
    const source = await session.addSource(handle, { label: deps.label });
    return { ok: true, sourceId: source.id };
  } catch (e) {
    if (errorCode(e) === 'tooManySources') return { ok: false, reason: 'tooManySources' };
    // `CaptionSession.addSource` stops the handle itself only for tooManySources
    await handle.stop().catch(() => undefined);
    return { ok: false, reason: 'failed', message: errorMessage(e) };
  }
}

export async function stopPlaybackCapture<H>(session: PlaybackSession<H> | undefined, sourceId: string): Promise<void> {
  await session?.removeSource(sourceId);
}

export type PlaybackSourceInfo = { id: string; kind: string; state: string };

/** The live call-audio source (if any) and finished ones that must be removed before another can start. */
export function classifyPlaybackSources(sources: Record<string, PlaybackSourceInfo>): { active?: string; ended: string[] } {
  let active: string | undefined;
  const ended: string[] = [];
  for (const s of Object.values(sources)) {
    if (s.kind !== 'playback') continue;
    if (s.state === 'closed' || s.state === 'error') ended.push(s.id);
    else active = s.id;
  }
  return active === undefined ? { ended } : { active, ended };
}
