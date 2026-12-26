import { getExtra, setExtra } from '@dc/store';
import { SHARING_MODES, normalizeTurn, type SharingMode, type TurnServer } from '@dc/rtc';

/** `settingsStore` extras (cross-slice contract: `relay.url` is owned by P6, `rtc.turn` by this feature). */
export const RELAY_URL_KEY = 'relay.url';
export const TURN_KEY = 'rtc.turn';
export const PUBLIC_SIGNALING_KEY = 'rtc.publicSignaling';
export const SHARING_KEY = 'guests.sharing';

export const readRelayUrl = (): string | undefined => {
  const v = getExtra<unknown>(RELAY_URL_KEY, undefined);
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};
export const readTurn = (): TurnServer[] => normalizeTurn(getExtra<unknown>(TURN_KEY, []));
export const readPublicSignaling = (): boolean => getExtra<unknown>(PUBLIC_SIGNALING_KEY, true) !== false;
export const readSharing = (): SharingMode => {
  const v = getExtra<unknown>(SHARING_KEY, 'whole');
  return SHARING_MODES.includes(v as SharingMode) ? (v as SharingMode) : 'whole';
};
export const writeSharing = (m: SharingMode): void => setExtra(SHARING_KEY, m);
