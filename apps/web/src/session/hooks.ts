import { createRegistry, type RegistryItem } from '../ext/registry';
import type { CaptionSession } from './captionSession';

export type SessionHookDef = RegistryItem & {
  /**
   * Called once the capture session is running (main mic source added). Use `session.addSource(...)` to attach
   * extra sources (tab audio, guests), `session.attribution`, `session.onStop(...)` etc. May return a cleanup
   * function that runs when the session stops.
   */
  onStart?(session: CaptionSession): void | (() => void | Promise<void>);
};

/** Lifecycle hooks into the capture session — the integration point for P3 (VAD/embedder/enrollment), P4 (alerts, tab audio), P5 (guests). */
export const sessionHooks = createRegistry<SessionHookDef>();
export const registerSessionHook = sessionHooks.register;
