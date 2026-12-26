import type { SessionStatus } from '../../session';

export type StartMode =
  /** a session is already running: offer to go back to it */
  | 'continue'
  /** this screen is starting a session right now */
  | 'starting'
  /** nothing can be started here (no microphone API, engine unavailable) */
  | 'blocked'
  | 'ready';

const RUNNING: readonly SessionStatus['phase'][] = ['live', 'paused', 'starting'];

export function startMode(input: {
  phase: SessionStatus['phase'];
  /** this Home instance called `CaptionSession.start` and it has not settled yet */
  localStarting: boolean;
  micSupported: boolean;
  engineUsable: boolean;
}): StartMode {
  // the session status flips to 'starting' during our own start; that must stay a loading Start button
  if (input.localStarting) return 'starting';
  if (RUNNING.includes(input.phase)) return 'continue';
  if (!input.micSupported || !input.engineUsable) return 'blocked';
  return 'ready';
}

/** `errors:engine.*` for engine-reported reasons, `home:compat.reasons.*` for the app's own; anything else shows the raw text. */
export type CompatReasonText = { ns: 'errors' | 'home'; key: string } | { raw: string };

export function compatReasonText(reason: { code: string; message: string }): CompatReasonText {
  switch (reason.code) {
    case 'unsupported':
      return { ns: 'errors', key: 'engine.unsupported' };
    case 'platform':
    case 'no-track-input':
    case 'too-many-sessions':
      return { ns: 'home', key: `compat.reasons.${reason.code}` };
    default:
      return { raw: reason.message };
  }
}
