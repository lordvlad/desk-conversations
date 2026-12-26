import { Deframer, frameMessage } from './framing';
import { Emitter, type LinkState, type RtcLink, type TransportKind } from './transport';

const BUFFER_HIGH = 1 << 20;
const BUFFER_LOW = 1 << 18;

/** Text channel over one RTCDataChannel with chunking and back-pressure. */
export class ChannelPipe {
  private deframer = new Deframer();
  private queue: string[] = [];
  private frameSeq = 0;
  readonly messages = new Emitter<[string]>();
  readonly opened = new Emitter<[]>();
  readonly closed = new Emitter<[]>();

  constructor(readonly channel: RTCDataChannel, private idPrefix: string) {
    channel.bufferedAmountLowThreshold = BUFFER_LOW;
    channel.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      const msg = this.deframer.push(ev.data);
      if (msg !== undefined) this.messages.emit(msg);
    };
    channel.onopen = () => {
      this.opened.emit();
      this.drain();
    };
    channel.onclose = () => this.closed.emit();
    channel.onbufferedamountlow = () => this.drain();
  }

  get isOpen(): boolean {
    return this.channel.readyState === 'open';
  }

  send(text: string): void {
    for (const f of frameMessage(text, () => `${this.idPrefix}${(this.frameSeq++).toString(36)}`)) this.queue.push(f);
    this.drain();
  }

  private drain(): void {
    if (this.channel.readyState !== 'open') return;
    while (this.queue.length && this.channel.bufferedAmount < BUFFER_HIGH) {
      try {
        this.channel.send(this.queue.shift()!);
      } catch {
        return;
      }
    }
  }
}

/**
 * An `RtcLink` backed by an RTCPeerConnection that this package manages itself (relay transport).
 * `pc` signaling is done by the owner; the link wires the data channel, remote tracks and connection state.
 */
export class PeerConnectionLink implements RtcLink {
  state: LinkState = 'connecting';
  private pipe?: ChannelPipe;
  private msgEm = new Emitter<[string]>();
  private stateEm = new Emitter<[LinkState]>();
  private trackEm = new Emitter<[MediaStreamTrack]>();
  private pendingTracks: MediaStreamTrack[] = [];
  private micSender?: RTCRtpSender;
  private outbox: string[] = [];

  constructor(
    readonly id: string,
    readonly transport: TransportKind,
    readonly pc: RTCPeerConnection,
    private onClose: () => void,
  ) {
    pc.ontrack = (ev) => {
      if (ev.track.kind !== 'audio') return;
      if (this.trackEm.size === 0) this.pendingTracks.push(ev.track);
      else this.trackEm.emit(ev.track);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.setState('closed');
    };
  }

  /** the guest owns the data channel; the host receives it */
  attachChannel(channel: RTCDataChannel): void {
    const pipe = new ChannelPipe(channel, this.transport[0]!);
    this.pipe = pipe;
    pipe.messages.on((m) => this.msgEm.emit(m));
    pipe.opened.on(() => {
      this.setState('open');
      for (const m of this.outbox.splice(0)) pipe.send(m);
    });
    pipe.closed.on(() => this.setState('closed'));
    if (pipe.isOpen) this.setState('open');
  }

  /** the audio sender reserved in the guest's offer */
  setMicSender(sender: RTCRtpSender): void {
    this.micSender = sender;
  }

  private setState(s: LinkState): void {
    if (this.state === s || this.state === 'closed') return;
    this.state = s;
    this.stateEm.emit(s);
    if (s === 'closed') this.dispose();
  }

  send(text: string): void {
    if (this.state === 'closed') return;
    if (this.pipe?.isOpen) this.pipe.send(text);
    else this.outbox.push(text);
  }

  onMessage(cb: (text: string) => void): () => void {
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
    const track = stream.getAudioTracks()[0];
    if (!track || !this.micSender) throw new Error('no audio sender reserved for this link');
    await this.micSender.replaceTrack(track);
  }

  close(): void {
    this.setState('closed');
  }

  private dispose(): void {
    try {
      this.pipe?.channel.close();
    } catch {
      /* already closed */
    }
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.onClose();
  }
}
