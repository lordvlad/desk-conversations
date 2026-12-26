import type { GuestClient } from '@dc/rtc';
import { createRegistry, type RegistryItem } from './registry';

export type GuestHookContext = {
  client: GuestClient;
  /** the guest's (read-only) transcript store — the global `transcriptStore` on the guest page */
  transcript: typeof import('@dc/store')['transcriptStore'];
};

export type GuestHookDef = RegistryItem & {
  /**
   * Runs on the guest page once the guest joined. Use it for guest-local features that derive from the received
   * transcript (name-called and sound-event alerts: subscribe to `ctx.transcript.getState().subscribeOps`).
   * Return a cleanup function.
   */
  onJoin?(ctx: GuestHookContext): void | (() => void);
};

/** Guest-page extension point: banners/overlays registered with `registerBanner`/`registerOverlay` render there too. */
export const guestHooks = createRegistry<GuestHookDef>();
export const registerGuestHook = guestHooks.register;
