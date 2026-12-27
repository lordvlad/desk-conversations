import { createStore, type StoreApi } from 'zustand/vanilla';
import type { TranscriptStore } from '@dc/store';
import { ConnectError, connectToHost, type HostConnection } from './connect';
import type { GuestTransport, RtcLink, TransportKind } from './transport';
import {
  PROTOCOL_VERSION,
  encode,
  parseHostMessage,
  type HostInfo,
  type HostToGuest,
  type SharingMode,
} from './wire';

export type GuestPhase =
  | 'connecting'
  /** connected, waiting for the host to approve */
  | 'waiting'
  | 'live'
  | 'reconnecting'
  | 'denied'
  | 'kicked'
  /** could not reach the host ("same Wi-Fi recommended") */
  | 'failed'
  /** the host ended the session */
  | 'ended';

export type GuestMicState = 'mic' | 'muted' | 'listener' | 'rejected';

export type GuestState = {
  phase: GuestPhase;
  transport?: TransportKind;
  /** the host's current "Guests see" setting; `nothing` = the transcript is paused */
  sharing: SharingMode;
  mic: GuestMicState;
  micRejected?: 'trackInput' | 'maxSessions' | 'engine';
  info?: HostInfo;
  failure?: 'unreachable' | 'timeout';
  /** reconnect attempts since the connection dropped */
  attempt: number;
};

export type GuestClientDeps = {
  guestId: string;
  profile: { name: string; color: string; listenerOnly: boolean };
  /** the guest's microphone (echoCancellation/noiseSuppression/autoGainControl on); absent = listener-only */
  mic?: MediaStream;
  transcript: TranscriptStore;
  /** fresh transports for each (re)connect attempt */
  createTransports: (o: { withMic: boolean }) => GuestTransport[];
  connectTimeoutMs?: number;
  /** rejoin attempts after a drop before giving up */
  maxRejoinAttempts?: number;
  pingEveryMs?: number;
  pongTimeoutMs?: number;
};

const PING_MS = 4000;
const PONG_TIMEOUT_MS = 12_000;

/**
 * Guest side of join-by-QR: connects to the host over whichever transport answers first, waits for approval,
 * streams the microphone (unless listener-only), mirrors the host transcript into `transcript`
 * (read-only: only `apply(op, 'remote')`) and rejoins with the same identity after a drop.
 */
export class GuestClient {
  readonly store: StoreApi<GuestState>;
  private abort = new AbortController();
  private link?: RtcLink;
  private offs: (() => void)[] = [];
  private pingTimer?: ReturnType<typeof setInterval>;
  private lastPong = 0;
  private pingN = 0;
  private stopped = false;
  private rejoinTimer?: ReturnType<typeof setTimeout>;
  private everLive = false;

  constructor(private deps: GuestClientDeps) {
    const listener = deps.profile.listenerOnly || !deps.mic;
    this.store = createStore<GuestState>(() => ({
      phase: 'connecting',
      sharing: 'whole',
      mic: listener ? 'listener' : 'mic',
      attempt: 0,
    }));
  }

  start(): void {
    void this.connect();
  }

  /** User asked to retry after `failed`. */
  retry(): void {
    if (this.stopped) return;
    this.store.setState({ phase: 'connecting', failure: undefined, attempt: 0 });
    void this.connect();
  }

  setMuted(muted: boolean): void {
    const s = this.store.getState();
    if (s.mic === 'listener' || s.mic === 'rejected') return;
    for (const t of this.deps.mic?.getAudioTracks() ?? []) t.enabled = !muted;
    this.store.setState({ mic: muted ? 'muted' : 'mic' });
    this.link?.send(encode({ t: 'mute', muted }));
  }

  /** Leaves the room; the microphone is released. */
  leave(): void {
    if (this.stopped) return;
    this.link?.send(encode({ t: 'bye' }));
    this.stop();
  }

  private stop(): void {
    this.stopped = true;
    this.abort.abort();
    clearTimeout(this.rejoinTimer);
    this.teardownLink();
    for (const t of this.deps.mic?.getTracks() ?? []) t.stop();
  }

  private teardownLink(): void {
    clearInterval(this.pingTimer);
    for (const off of this.offs.splice(0)) off();
    const l = this.link;
    this.link = undefined;
    // give a queued `bye` a moment to flush
    if (l) setTimeout(() => l.close(), 200);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const withMic = !!this.deps.mic && !this.deps.profile.listenerOnly;
    let conn: HostConnection;
    try {
      conn = await connectToHost(this.deps.createTransports({ withMic }), {
        withMic,
        signal: this.abort.signal,
        timeoutMs: this.deps.connectTimeoutMs,
      });
    } catch (e) {
      if (this.stopped || (e instanceof ConnectError && e.reason === 'aborted')) return;
      return this.connectionLost(e instanceof ConnectError && e.reason === 'timeout' ? 'timeout' : 'unreachable');
    }
    if (this.stopped) return conn.link.close();
    this.attach(conn);
  }

  private attach(conn: HostConnection): void {
    const link = conn.link;
    this.link = link;
    this.store.setState({ transport: conn.transport, phase: 'waiting' });
    this.offs.push(link.onMessage((text) => this.onMessage(text)));
    this.offs.push(
      link.onState((s) => {
        if (s === 'closed' && this.link === link && !this.stopped) this.dropped();
      }),
    );
    link.send(
      encode({
        t: 'hello',
        v: PROTOCOL_VERSION,
        guestId: this.deps.guestId,
        name: this.deps.profile.name,
        color: this.deps.profile.color,
        listenerOnly: this.store.getState().mic === 'listener',
        muted: this.store.getState().mic === 'muted',
      }),
    );
    this.lastPong = Date.now();
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastPong > (this.deps.pongTimeoutMs ?? PONG_TIMEOUT_MS)) return link.close();
      link.send(encode({ t: 'ping', n: ++this.pingN }));
    }, this.deps.pingEveryMs ?? PING_MS);
  }

  private onMessage(text: string): void {
    const m: HostToGuest | undefined = parseHostMessage(text);
    if (!m) return;
    this.lastPong = Date.now();
    switch (m.t) {
      case 'pending':
        this.store.setState({ phase: 'waiting' });
        break;
      case 'approved':
        this.everLive = true;
        this.store.setState({ phase: 'live', sharing: m.sharing, info: m.info, attempt: 0 });
        void this.startMic();
        break;
      case 'mic':
        if (!m.accepted) this.store.setState({ mic: 'rejected', micRejected: m.reason });
        break;
      case 'ops':
        for (const op of m.ops) this.deps.transcript.getState().apply(op, 'remote');
        break;
      case 'sharingDisabled':
        this.deps.transcript.getState().apply({ op: 'clear' }, 'remote');
        this.store.setState({ sharing: 'nothing' });
        break;
      case 'sharing':
        this.store.setState({ sharing: m.sharing });
        break;
      case 'denied':
        this.finish('denied');
        break;
      case 'kicked':
        this.finish('kicked');
        break;
      case 'ended':
        this.finish('ended');
        break;
      case 'host':
      case 'pong':
        break;
    }
  }

  private finish(phase: 'denied' | 'kicked' | 'ended'): void {
    this.store.setState({ phase });
    this.stopped = true;
    this.abort.abort();
    clearTimeout(this.rejoinTimer);
    this.teardownLink();
    for (const t of this.deps.mic?.getTracks() ?? []) t.stop();
  }

  private async startMic(): Promise<void> {
    const s = this.store.getState();
    if (s.mic === 'listener' || !this.deps.mic || !this.link) return;
    try {
      await this.link.sendMic(this.deps.mic);
    } catch {
      this.store.setState({ mic: 'rejected', micRejected: 'engine' });
    }
  }

  private dropped(): void {
    this.teardownLink();
    this.connectionLost('unreachable');
  }

  private connectionLost(reason: 'unreachable' | 'timeout'): void {
    if (this.stopped) return;
    const attempt = this.store.getState().attempt + 1;
    const max = this.deps.maxRejoinAttempts ?? 12;
    if (!this.everLive || attempt > max) {
      this.store.setState({ phase: 'failed', failure: reason, attempt });
      return;
    }
    this.store.setState({ phase: 'reconnecting', attempt });
    this.rejoinTimer = setTimeout(() => void this.connect(), Math.min(1000 * 2 ** Math.min(attempt - 1, 4), 15_000));
  }
}
