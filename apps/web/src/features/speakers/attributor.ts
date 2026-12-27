import type { Attributor, AttributorContext, AttributorFactory } from '@dc/analysis';
import { settingsStore } from '@dc/store';
import { ATTRIBUTION_SETTINGS } from './api';
import { SessionSpeakerRuntime } from './runtime';

export const FUSION_ATTRIBUTOR_ID = 'fusion';

const runtimes = new Map<string, SessionSpeakerRuntime>();

/** The runtime of a session as created by the factory (the session hook attaches the capture session to it). */
export const runtimeForSession = (sessionId: string): SessionSpeakerRuntime | undefined => runtimes.get(sessionId);

/** Whether this browser can run the local analysis stack at all (workers + audio worklets). */
function supported(): boolean {
  return typeof Worker === 'function' && typeof AudioContext === 'function' && typeof window !== 'undefined';
}

/**
 * Fusion attributor (§5.5): enrolled voiceprints + provider labels + continuity + online clustering. It declines
 * (→ the default source attributor) when unsupported or switched off in Settings → Speaker recognition.
 */
export const fusionAttributorFactory: AttributorFactory = {
  id: FUSION_ATTRIBUTOR_ID,
  priority: 10,
  create(ctx: AttributorContext): Attributor | undefined {
    if (!supported()) return undefined;
    if (!settingsStore.getState().getExtra<boolean>(ATTRIBUTION_SETTINGS.enabled, true)) return undefined;
    const runtime = new SessionSpeakerRuntime(ctx);
    runtimes.set(ctx.sessionId, runtime);
    return {
      id: FUSION_ATTRIBUTOR_ID,
      attribute: (input) => runtime.attribute(input),
      onCorrection: (ids, speakerId) => runtime.learn(ids, speakerId),
      dispose: () => {
        runtimes.delete(ctx.sessionId);
        void runtime.dispose();
      },
    };
  },
};
