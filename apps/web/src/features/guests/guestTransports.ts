import {
  RelayGuestTransport,
  TrysteroGuestTransport,
  iceServers,
  type GuestTransport,
  type JoinParams,
} from '@dc/rtc';
import { readRelayUrl } from './settingsKeys';

/**
 * Every way this guest can reach the host, raced in parallel: the two public Trystero strategies (unless the host
 * disabled them), and the relay room named in the link (or configured on this device).
 */
export function guestTransports(p: JoinParams): GuestTransport[] {
  const ice = iceServers(p.turn);
  const base = { roomId: p.roomId, secret: p.secret, iceServers: ice };
  const list: GuestTransport[] = [];
  if (p.publicSignaling !== false) {
    list.push(new TrysteroGuestTransport({ kind: 'nostr', ...base }));
    list.push(new TrysteroGuestTransport({ kind: 'torrent', ...base }));
  }
  const relayUrl = p.relay ?? readRelayUrl();
  if (relayUrl) list.push(new RelayGuestTransport({ relayUrl, ...base }));
  return list;
}
