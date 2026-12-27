import { joinRoom as joinNostr } from '@trystero-p2p/nostr';
import { joinRoom as joinTorrent } from '@trystero-p2p/torrent';
import type { Room } from '@trystero-p2p/nostr';
import { deriveTrysteroPassword } from './crypto';
import { Emitter, type GuestConnectOptions, type GuestTransport, type HostTransport, type LinkState, type RtcLink, type TransportKind } from './transport';

/** Application namespace on the public strategies (topics are derived from appId + room id). */
export const TRYSTERO_APP_ID = 'desk-conversations.p5';

export type TrysteroTransportOptions = {
  kind: Extract<TransportKind, 'nostr' | 'torrent'>;
  roomId: string;
  secret: string;
  iceServers: RTCIceServer[];
  /** give up when the strategy's relays cannot be reached at all */
  readyTimeoutMs?: number;
};


/**
 * One peer of a Trystero room as an `RtcLink`. Trystero encrypts its offer/answer exchange with the room
 * `password`, which is derived from the room secret (the secret itself never reaches a relay).
 */
class TrysteroLink implements RtcLink {
  state: LinkState = 'open';
  private msgEm = new Emitter<[string]>();
  private stateEm = new Emitter<[LinkState]>();
  private trackEm = new Emitter<[MediaStreamTrack]>();
  private pendingTracks: MediaStreamTrack[] = [];
  private streamsSent = new Set<MediaStream>();

  constructor(
    readonly id: string,
    readonly transport: TransportKind,
    private room: Room,
    private sendText: (text: string, peerId: string) => Promise<void>,
  ) {}

  deliver(text: string): void {
    this.msgEm.emit(text);
  }
  deliverTrack(track: MediaStreamTrack): void {
    if (this.trackEm.size === 0) this.pendingTracks.push(track);
    else this.trackEm.emit(track);
  }
  markClosed(): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.stateEm.emit('closed');
  }

  send(text: string): void {
    if (this.state === 'closed') return;
    void this.sendText(text, this.id).catch(() => undefined);
  }
  onMessage(cb: (t: string) => void): () => void {
    return this.msgEm.on(cb);
  }
  onState(cb: (s: LinkState) => void): () => void {
    return this.stateEm.on(cb);
  }
  onTrack(cb: (t: MediaStreamTrack) => void): () => void {
    const off = this.trackEm.on(cb);
    for (const t of this.pendingTracks.splice(0)) cb(t);
    return off;
  }
  async sendMic(stream: MediaStream): Promise<void> {
    if (this.streamsSent.has(stream)) return;
    this.streamsSent.add(stream);
    await this.room.addStream(stream, { target: this.id });
  }
  close(): void {
    for (const s of this.streamsSent) {
      try {
        this.room.removeStream(s, { target: this.id });
      } catch {
        /* peer already gone */
      }
    }
    this.markClosed();
  }
}

class TrysteroSession {
  private room?: Room;
  private links = new Map<string, TrysteroLink>();
  private sender?: (text: string, peerId: string) => Promise<void>;

  constructor(private o: TrysteroTransportOptions) {}

  async open(onLink: (l: RtcLink) => void): Promise<void> {
    const password = await deriveTrysteroPassword(this.o.secret, this.o.roomId);
    const join = this.o.kind === 'nostr' ? joinNostr : joinTorrent;
    const room = join(
      {
        appId: TRYSTERO_APP_ID,
        password,
        identity: 'none',
        maxUsers: 12,
        rtcConfig: { iceServers: this.o.iceServers },
      },
      this.o.roomId,
    ) as Room;
    this.room = room;
    const action = room.makeAction<string>('dc');
    this.sender = async (text, peerId) => action.send(text, { target: peerId });
    const linkFor = (peerId: string): TrysteroLink => {
      let l = this.links.get(peerId);
      if (!l) {
        l = new TrysteroLink(peerId, this.o.kind, room, this.sender!);
        this.links.set(peerId, l);
        onLink(l);
      }
      return l;
    };
    room.onPeerJoin(({ peerId }) => void linkFor(peerId));
    room.onPeerLeave(({ peerId }) => {
      this.links.get(peerId)?.markClosed();
      this.links.delete(peerId);
    });
    action.onMessage((data, { peerId }) => {
      if (typeof data === 'string') linkFor(peerId).deliver(data);
    });
    room.onPeerStream((stream, { peerId }) => {
      const l = linkFor(peerId);
      for (const t of stream.getAudioTracks()) l.deliverTrack(t);
      stream.onaddtrack = (ev) => {
        if (ev.track.kind === 'audio') l.deliverTrack(ev.track);
      };
    });
    const failed = new Promise<never>((_, reject) => {
      room.onError((e) => {
        if (e.code === 'relay-failed' && Object.keys(room.getPeers()).length === 0) reject(new Error(e.message));
      });
    });
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${this.o.kind} signaling relays unreachable`)), this.o.readyTimeoutMs ?? 12_000),
    );
    // `ready` resolves once at least one relay accepted the subscription
    await Promise.race([room.ready, failed, timeout]);
  }

  close(): void {
    for (const l of this.links.values()) l.markClosed();
    this.links.clear();
    void this.room?.leave().catch(() => undefined);
  }
}

export class TrysteroHostTransport implements HostTransport {
  readonly kind: TransportKind;
  private session: TrysteroSession;
  constructor(o: TrysteroTransportOptions) {
    this.kind = o.kind;
    this.session = new TrysteroSession(o);
  }
  async start(onLink: (l: RtcLink) => void): Promise<void> {
    try {
      await this.session.open(onLink);
    } catch (e) {
      this.session.close();
      throw e;
    }
  }
  close(): void {
    this.session.close();
  }
}

export class TrysteroGuestTransport implements GuestTransport {
  readonly kind: TransportKind;
  private session: TrysteroSession;
  constructor(o: TrysteroTransportOptions) {
    this.kind = o.kind;
    this.session = new TrysteroSession(o);
  }
  async connect(onLink: (l: RtcLink) => void, opts: GuestConnectOptions): Promise<void> {
    opts.signal.addEventListener('abort', () => this.session.close(), { once: true });
    try {
      await this.session.open(onLink);
    } catch (e) {
      this.session.close();
      throw e;
    }
  }
  close(): void {
    this.session.close();
  }
}

