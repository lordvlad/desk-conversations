/** Transport abstraction: how a host and its guests find each other and exchange text + audio. */

export type TransportKind = 'nostr' | 'torrent' | 'relay';
export const PUBLIC_TRANSPORTS: readonly TransportKind[] = ['nostr', 'torrent'];

export type LinkState = 'connecting' | 'open' | 'closed';

/** A direct connection (data channel + optional audio) to one remote peer. */
export interface RtcLink {
  /** remote peer id, unique within its transport */
  readonly id: string;
  readonly transport: TransportKind;
  readonly state: LinkState;
  /** text message (any length; framed/chunked as needed) */
  send(text: string): void;
  onMessage(cb: (text: string) => void): () => void;
  onState(cb: (s: LinkState) => void): () => void;
  /** remote audio arriving from the peer */
  onTrack(cb: (track: MediaStreamTrack) => void): () => void;
  /** guest → host: start sending the microphone (only after the host approved) */
  sendMic(stream: MediaStream): Promise<void>;
  close(): void;
}

export type TransportState = 'idle' | 'connecting' | 'ready' | 'failed';
export type TransportStatus = { kind: TransportKind; state: TransportState; error?: string };

export interface HostTransport {
  readonly kind: TransportKind;
  /** joins the rendezvous; resolves when guests can find the host, rejects when signaling is unavailable */
  start(onLink: (link: RtcLink) => void): Promise<void>;
  close(): void;
}

export type GuestConnectOptions = {
  /** reserve an audio sender in the offer (renegotiation-free mic start after approval) */
  withMic: boolean;
  signal: AbortSignal;
};

export interface GuestTransport {
  readonly kind: TransportKind;
  /**
   * Emits a link for every peer found in the room. The caller identifies the host by its handshake and calls
   * `close()` on the transport when finished. Rejects when the signaling service cannot be reached.
   */
  connect(onLink: (link: RtcLink) => void, o: GuestConnectOptions): Promise<void>;
  close(): void;
}

/** Link plumbing shared by implementations. */
export class Emitter<T extends unknown[]> {
  private subs = new Set<(...a: T) => void>();
  on(cb: (...a: T) => void): () => void {
    this.subs.add(cb);
    return () => void this.subs.delete(cb);
  }
  emit(...a: T): void {
    for (const cb of [...this.subs]) {
      try {
        cb(...a);
      } catch (e) {
        queueMicrotask(() => {
          throw e;
        });
      }
    }
  }
  get size(): number {
    return this.subs.size;
  }
}
