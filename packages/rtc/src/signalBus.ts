import { EnvelopeError, openEnvelope, sealEnvelope, signalAad } from './crypto';
import { Emitter } from './transport';

/**
 * Signaling messages exchanged through the relay room (every one sealed with the room key before it leaves the
 * device). `offerId` identifies one connection attempt of a guest.
 */
export type SigMsg =
  | { k: 'offer'; from: string; offerId: string; sdp: string }
  | { k: 'answer'; from: string; to: string; offerId: string; sdp: string }
  | { k: 'ice'; from: string; to: string; offerId: string; cand: RTCIceCandidateInit | null };

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 20_000;

export function validateSig(m: unknown): SigMsg | undefined {
  if (!m || typeof m !== 'object') return undefined;
  const o = m as Record<string, unknown>;
  if (!isStr(o.from) || !isStr(o.offerId)) return undefined;
  if (o.k === 'offer' && isStr(o.sdp)) return { k: 'offer', from: o.from, offerId: o.offerId, sdp: o.sdp };
  if (o.k === 'answer' && isStr(o.to) && isStr(o.sdp)) return { k: 'answer', from: o.from, to: o.to, offerId: o.offerId, sdp: o.sdp };
  if (o.k === 'ice' && isStr(o.to)) {
    if (o.cand === null) return { k: 'ice', from: o.from, to: o.to, offerId: o.offerId, cand: null };
    if (o.cand && typeof o.cand === 'object' && isStr((o.cand as RTCIceCandidateInit).candidate))
      return { k: 'ice', from: o.from, to: o.to, offerId: o.offerId, cand: o.cand as RTCIceCandidateInit };
  }
  return undefined;
}

export type SignalBusOptions = {
  /** `ws(s)://…/room/<id>` */
  url: string;
  key: CryptoKey;
  roomId: string;
  selfId: string;
  WebSocketCtor?: typeof WebSocket;
  openTimeoutMs?: number;
};

/**
 * Encrypted pub/sub over the relay room contract: `WS {relay}/room/:roomId` forwards every text message verbatim
 * to all other peers in the room (≤ 64 KB, no inspection). Reconnects with backoff after the first open.
 */
export class SignalBus {
  readonly messages = new Emitter<[SigMsg]>();
  readonly states = new Emitter<['open' | 'reconnecting' | 'closed']>();
  rejected = 0;
  private ws?: WebSocket;
  private closed = false;
  private queue: string[] = [];
  private backoff = 500;
  private timer?: ReturnType<typeof setTimeout>;
  private aad: string;

  constructor(private o: SignalBusOptions) {
    this.aad = signalAad(o.roomId);
  }

  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.close();
        reject(new Error('relay did not answer'));
      }, this.o.openTimeoutMs ?? 8000);
      this.connect(
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          resolve();
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          this.close();
          reject(err);
        },
      );
    });
  }

  private connect(onOpen?: () => void, onFirstFail?: (e: Error) => void): void {
    if (this.closed) return;
    const WS = this.o.WebSocketCtor ?? WebSocket;
    const ws = new WS(this.o.url);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.backoff = 500;
      for (const m of this.queue.splice(0)) ws.send(m);
      this.states.emit('open');
      onOpen?.();
    };
    ws.onmessage = (ev) => void this.receive(typeof ev.data === 'string' ? ev.data : undefined);
    ws.onerror = () => {
      /* followed by close */
    };
    ws.onclose = () => {
      if (this.closed) return;
      if (!opened && onFirstFail) return onFirstFail(new Error('relay unreachable'));
      this.states.emit('reconnecting');
      this.timer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 8000);
    };
  }

  private async receive(text: string | undefined): Promise<void> {
    if (!text || text.length > 65_536) return;
    let sealed: unknown;
    try {
      sealed = (JSON.parse(text) as { e?: unknown }).e;
    } catch {
      return;
    }
    if (typeof sealed !== 'string') return;
    try {
      const msg = validateSig(await openEnvelope(this.o.key, sealed, this.aad));
      if (msg && msg.from !== this.o.selfId) this.messages.emit(msg);
    } catch (e) {
      if (e instanceof EnvelopeError) this.rejected++;
    }
  }

  async send(msg: SigMsg): Promise<void> {
    if (this.closed) return;
    const text = JSON.stringify({ e: await sealEnvelope(this.o.key, msg, this.aad) });
    if (text.length > 65_536) throw new Error('signaling message too large');
    if (this.ws?.readyState === 1) this.ws.send(text);
    else if (this.queue.length < 64) this.queue.push(text);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.states.emit('closed');
  }
}
