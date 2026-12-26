import { deriveSignalKey } from './crypto';
import { relayRoomUrl } from './join';
import { PeerConnectionLink } from './peerLink';
import { SignalBus, type SigMsg } from './signalBus';
import type { GuestConnectOptions, GuestTransport, HostTransport, RtcLink } from './transport';

export type RelayTransportOptions = {
  /** relay base URL (`https://relay.example`) */
  relayUrl: string;
  roomId: string;
  secret: string;
  iceServers: RTCIceServer[];
};

const rid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

/** Adds ICE candidates that arrive before the remote description. */
class IceQueue {
  private pending: (RTCIceCandidateInit | null)[] = [];
  private ready = false;
  constructor(private pc: RTCPeerConnection) {}
  async add(c: RTCIceCandidateInit | null): Promise<void> {
    if (!this.ready) return void this.pending.push(c);
    await this.pc.addIceCandidate(c ?? undefined).catch(() => undefined);
  }
  async flush(): Promise<void> {
    this.ready = true;
    for (const c of this.pending.splice(0)) await this.pc.addIceCandidate(c ?? undefined).catch(() => undefined);
  }
}

/** Host side of the relay-signaled WebRTC path (own peer connections, signaling sealed with the room key). */
export class RelayHostTransport implements HostTransport {
  readonly kind = 'relay' as const;
  private bus?: SignalBus;
  private peers = new Map<string, { offerId: string; pc: RTCPeerConnection; ice: IceQueue; link: PeerConnectionLink }>();
  private readonly selfId = `h${rid()}`;

  constructor(private o: RelayTransportOptions) {}

  async start(onLink: (link: RtcLink) => void): Promise<void> {
    const key = await deriveSignalKey(this.o.secret, this.o.roomId);
    const bus = new SignalBus({ url: relayRoomUrl(this.o.relayUrl, this.o.roomId), key, roomId: this.o.roomId, selfId: this.selfId });
    this.bus = bus;
    bus.messages.on((m) => void this.handle(m, onLink).catch(() => undefined));
    await bus.open();
  }

  private async handle(m: SigMsg, onLink: (l: RtcLink) => void): Promise<void> {
    const bus = this.bus!;
    if (m.k === 'offer') {
      const existing = this.peers.get(m.from);
      if (existing?.offerId === m.offerId) return; // retransmission
      existing?.link.close();
      const pc = new RTCPeerConnection({ iceServers: this.o.iceServers });
      const ice = new IceQueue(pc);
      const link = new PeerConnectionLink(m.from, 'relay', pc, () => {
        if (this.peers.get(m.from)?.link === link) this.peers.delete(m.from);
      });
      this.peers.set(m.from, { offerId: m.offerId, pc, ice, link });
      pc.ondatachannel = (ev) => link.attachChannel(ev.channel);
      pc.onicecandidate = (ev) =>
        void bus.send({ k: 'ice', from: this.selfId, to: m.from, offerId: m.offerId, cand: ev.candidate ? ev.candidate.toJSON() : null });
      onLink(link);
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
      await ice.flush();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await bus.send({ k: 'answer', from: this.selfId, to: m.from, offerId: m.offerId, sdp: answer.sdp ?? '' });
    } else if (m.k === 'ice' && m.to === this.selfId) {
      const p = this.peers.get(m.from);
      if (p?.offerId === m.offerId) await p.ice.add(m.cand);
    }
  }

  close(): void {
    this.bus?.close();
    for (const p of [...this.peers.values()]) p.link.close();
    this.peers.clear();
  }
}

/** Guest side of the relay-signaled WebRTC path. */
export class RelayGuestTransport implements GuestTransport {
  readonly kind = 'relay' as const;
  private bus?: SignalBus;
  private link?: PeerConnectionLink;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private o: RelayTransportOptions) {}

  async connect(onLink: (link: RtcLink) => void, opts: GuestConnectOptions): Promise<void> {
    const selfId = `g${rid()}`;
    const offerId = rid();
    const key = await deriveSignalKey(this.o.secret, this.o.roomId);
    const bus = new SignalBus({ url: relayRoomUrl(this.o.relayUrl, this.o.roomId), key, roomId: this.o.roomId, selfId });
    this.bus = bus;
    await bus.open();
    if (opts.signal.aborted) return this.close();

    const pc = new RTCPeerConnection({ iceServers: this.o.iceServers });
    const ice = new IceQueue(pc);
    const link = new PeerConnectionLink('host', 'relay', pc, () => clearInterval(this.timer));
    this.link = link;
    const channel = pc.createDataChannel('dc', { ordered: true });
    link.attachChannel(channel);
    if (opts.withMic) link.setMicSender(pc.addTransceiver('audio', { direction: 'sendonly' }).sender);

    let hostId: string | undefined;
    let answered = false;
    pc.onicecandidate = (ev) => {
      if (hostId)
        void bus.send({ k: 'ice', from: selfId, to: hostId, offerId, cand: ev.candidate ? ev.candidate.toJSON() : null });
      else if (ev.candidate) earlyIce.push(ev.candidate.toJSON());
    };
    const earlyIce: RTCIceCandidateInit[] = [];
    bus.messages.on((m) => {
      void (async () => {
        if (m.offerId !== offerId) return;
        if (m.k === 'answer' && m.to === selfId && !answered) {
          answered = true;
          hostId = m.from;
          await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
          await ice.flush();
          for (const c of earlyIce.splice(0)) await bus.send({ k: 'ice', from: selfId, to: m.from, offerId, cand: c });
          if (pc.iceGatheringState === 'complete') await bus.send({ k: 'ice', from: selfId, to: m.from, offerId, cand: null });
        } else if (m.k === 'ice' && m.to === selfId) await ice.add(m.cand);
      })().catch(() => undefined);
    });
    opts.signal.addEventListener('abort', () => this.close(), { once: true });

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const send = () => {
      if (!answered && link.state === 'connecting') void bus.send({ k: 'offer', from: selfId, offerId, sdp: offer.sdp ?? '' });
    };
    send();
    // the host may join the room after us: retransmit the (identical) offer until it is answered
    this.timer = setInterval(send, 2500);
    onLink(link);
  }

  close(): void {
    clearInterval(this.timer);
    this.bus?.close();
    this.link?.close();
  }
}
