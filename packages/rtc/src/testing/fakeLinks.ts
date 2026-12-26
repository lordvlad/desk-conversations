import { Emitter, type GuestConnectOptions, type GuestTransport, type HostTransport, type LinkState, type RtcLink, type TransportKind } from '../transport';

/** In-memory `RtcLink` pair for protocol tests (messages are delivered asynchronously like a real channel). */
export class FakeLink implements RtcLink {
  state: LinkState = 'open';
  peer!: FakeLink;
  sent: string[] = [];
  micStream?: MediaStream;
  private msgEm = new Emitter<[string]>();
  private stateEm = new Emitter<[LinkState]>();
  private trackEm = new Emitter<[MediaStreamTrack]>();

  constructor(readonly id: string, readonly transport: TransportKind) {}

  send(text: string): void {
    if (this.state === 'closed') return;
    this.sent.push(text);
    queueMicrotask(() => {
      if (this.peer.state !== 'closed') this.peer.msgEm.emit(text);
    });
  }
  onMessage(cb: (t: string) => void) {
    return this.msgEm.on(cb);
  }
  onState(cb: (s: LinkState) => void) {
    return this.stateEm.on(cb);
  }
  onTrack(cb: (t: MediaStreamTrack) => void) {
    return this.trackEm.on(cb);
  }
  async sendMic(stream: MediaStream): Promise<void> {
    this.micStream = stream;
    const track = stream.getAudioTracks()[0];
    if (track) queueMicrotask(() => this.peer.trackEm.emit(track));
  }
  close(): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.stateEm.emit('closed');
    queueMicrotask(() => this.peer.closeFromPeer());
  }
  private closeFromPeer(): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.stateEm.emit('closed');
  }
}

export function linkPair(kind: TransportKind = 'relay', id = 'peer'): { host: FakeLink; guest: FakeLink } {
  const host = new FakeLink(`g-${id}`, kind);
  const guest = new FakeLink('host', kind);
  host.peer = guest;
  guest.peer = host;
  return { host, guest };
}

/** A host transport that hands out links when `FakeNetwork.connectGuest` is called. */
export class FakeNetwork {
  hostLinks: ((l: RtcLink) => void) | undefined;
  hostTransport: HostTransport;
  failGuests = false;
  private n = 0;

  constructor(readonly kind: TransportKind = 'relay') {
    this.hostTransport = {
      kind,
      start: async (onLink) => {
        this.hostLinks = onLink;
      },
      close: () => {
        this.hostLinks = undefined;
      },
    };
  }

  guestTransport(): GuestTransport {
    const net = this;
    return {
      kind: this.kind,
      async connect(onLink: (l: RtcLink) => void, _o: GuestConnectOptions) {
        if (net.failGuests || !net.hostLinks) throw new Error('unreachable');
        const { host, guest } = linkPair(net.kind, String(net.n++));
        net.hostLinks(host);
        queueMicrotask(() => onLink(guest));
      },
      close() {},
    };
  }
}
