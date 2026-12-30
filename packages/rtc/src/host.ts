import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Participant, Source } from '@dc/core';
import type { AudioSourceHandle } from '@dc/audio';
import type { TranscriptStore } from '@dc/store';
import { createRoomCredentials, type RoomCredentials } from './crypto';
import { sourceOriginMs } from './clock';
import { EnvelopeBank } from './envelope';
import { buildJoinUrl } from './join';
import type { RtcLink, TransportKind, TransportStatus, HostTransport } from './transport';
import { GuestTranscriptSync } from './sync';
import { createEnergyVad, type VoiceActivity, type VoiceActivityFactory } from './vad';
import {
  PROTOCOL_VERSION,
  encode,
  parseGuestMessage,
  type GuestToHost,
  type HostInfo,
  type HostToGuest,
  type SharingMode,
} from './wire';

export type GuestStatus = 'pending' | 'connected' | 'disconnected' | 'denied';
export type MicProblem = 'trackInput' | 'maxSessions' | 'engine';

export type GuestRecord = {
  guestId: string;
  name: string;
  color: string;
  listenerOnly: boolean;
  /** guest muted their microphone */
  muted: boolean;
  status: GuestStatus;
  participantId: string;
  /** engine source id while the guest's audio is being transcribed */
  sourceId?: string;
  micProblem?: MicProblem;
  transport?: TransportKind;
  requestedAt: number;
};

export type HostRoomState = {
  phase: 'open' | 'closed';
  roomId: string;
  joinUrl: string;
  transports: Partial<Record<TransportKind, TransportStatus>>;
  guests: GuestRecord[];
  sharing: SharingMode;
};

/** What the capture session can take: the guest dialogue warns before a guest joins when this is false. */
export type SourceCapacity = { trackInput: boolean; maxConcurrentSessions: number; activeSources: number };

export type HostRoomDeps = {
  transcript: TranscriptStore;
  /** adds the guest's audio as an engine-backed source (CaptionSession.addSource) */
  addSource(handle: AudioSourceHandle, o: { participantId: string; label: string }): Promise<Source>;
  removeSource(sourceId: string): Promise<void>;
  createGuestSource(track: MediaStreamTrack, o: { label: string }): Promise<AudioSourceHandle>;
  capacity(): SourceCapacity;
  info(): HostInfo;
  transports: HostTransport[];
  appBase: string;
  relay?: string;
  turn?: import('./join').TurnServer[];
  /** `false` → guests are told not to try the public signaling strategies */
  publicSignaling: boolean;
  sharing: SharingMode;
  /** VAD for dominance gating; default `createEnergyVad` (swap for Silero) */
  createVad?: VoiceActivityFactory;
  credentials?: RoomCredentials;
  /** how long a silent guest connection survives before it is considered dropped */
  heartbeatTimeoutMs?: number;
};

type GuestRuntime = {
  rec: GuestRecord;
  link?: RtcLink;
  track?: MediaStreamTrack;
  lastSeen: number;
  handle?: AudioSourceHandle;
};

/**
 * Host side of join-by-QR (DESIGN §5.7). Owns the rooms on every transport, the approval flow, one engine-backed
 * source per guest, the guest transcript mirror and the cross-talk tracker. Framework-free; the web feature
 * supplies `HostRoomDeps` from the active `CaptionSession`.
 */
export class HostRoom {
  readonly credentials: RoomCredentials;
  readonly store: StoreApi<HostRoomState>;
  readonly bank = new EnvelopeBank();
  private guests = new Map<string, GuestRuntime>();
  private approved = new Set<string>();
  private admittedParticipants = new Map<string, Participant>();
  private banned = new Set<string>();
  private sync: GuestTranscriptSync;
  private vads = new Map<string, VoiceActivity>();
  private closed = false;
  private offOps: () => void;
  private heartbeat: ReturnType<typeof setInterval>;
  private readonly hostId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);

  constructor(private deps: HostRoomDeps) {
    this.credentials = deps.credentials ?? createRoomCredentials();
    const joinUrl = buildJoinUrl(deps.appBase, {
      ...this.credentials,
      ...(deps.relay ? { relay: deps.relay } : {}),
      ...(deps.turn?.length ? { turn: deps.turn } : {}),
      publicSignaling: deps.publicSignaling,
    });
    this.store = createStore<HostRoomState>(() => ({
      phase: 'open',
      roomId: this.credentials.roomId,
      joinUrl,
      transports: {},
      guests: [],
      sharing: deps.sharing,
    }));
    this.sync = new GuestTranscriptSync(deps.transcript, (id, msg) => this.sendTo(id, msg), deps.sharing);
    this.heartbeat = setInterval(() => this.reap(), 4000);
    // roster edits on the host replace the whole participant list: put the guests back
    this.offOps = deps.transcript.getState().subscribeOps((op, origin) => {
      if (op.op === 'participants' && origin === 'local' && !this.closed) this.updateParticipants();
    });
  }

  /** Opens every transport; resolves once at least one is ready (rejects when none is). */
  async start(): Promise<void> {
    const results = await Promise.allSettled(
      this.deps.transports.map(async (t) => {
        this.setTransport({ kind: t.kind, state: 'connecting' });
        try {
          await t.start((link) => this.onLink(link));
          this.setTransport({ kind: t.kind, state: 'ready' });
        } catch (e) {
          this.setTransport({ kind: t.kind, state: 'failed', error: (e as Error).message });
          throw e;
        }
      }),
    );
    if (results.length > 0 && results.every((r) => r.status === 'rejected')) {
      throw new Error((results[0] as PromiseRejectedResult).reason?.message ?? 'signaling unavailable');
    }
  }

  private setTransport(s: TransportStatus): void {
    this.store.setState((st) => ({ transports: { ...st.transports, [s.kind]: s } }));
  }

  // ─────────────────────────── guest management ───────────────────────────

  get sharing(): SharingMode {
    return this.store.getState().sharing;
  }

  setSharing(mode: SharingMode): void {
    this.sync.setMode(mode);
    this.store.setState({ sharing: mode });
  }

  approve(guestId: string): void {
    const g = this.guests.get(guestId);
    if (!g || g.rec.status === 'connected' || !g.link) return;
    this.admit(g);
  }

  deny(guestId: string): void {
    const g = this.guests.get(guestId);
    if (!g) return;
    this.banned.add(guestId);
    this.sendTo(guestId, { t: 'denied' });
    this.patch(guestId, { status: 'denied' });
    this.drop(g);
  }

  /** Removes a guest from the room (they can't rejoin with the same identity). */
  kick(guestId: string): void {
    const g = this.guests.get(guestId);
    if (!g) return;
    this.banned.add(guestId);
    this.approved.delete(guestId);
    this.sendTo(guestId, { t: 'kicked' });
    this.removeGuest(g);
  }

  /** Forgets a disconnected/denied guest from the list. */
  dismiss(guestId: string): void {
    const g = this.guests.get(guestId);
    if (!g || g.rec.status === 'connected') return;
    this.banned.delete(guestId);
    this.removeGuest(g);
  }

  private removeGuest(g: GuestRuntime): void {
    this.drop(g);
    this.guests.delete(g.rec.guestId);
    this.sync.removeGuest(g.rec.guestId);
    this.publishGuests();
    this.updateParticipants();
  }

  // ─────────────────────────── links ───────────────────────────

  private onLink(link: RtcLink): void {
    if (this.closed) return link.close();
    let guestId: string | undefined;
    let track: MediaStreamTrack | undefined;
    link.onTrack((t) => {
      track = t;
      if (guestId) this.onTrack(guestId, link, t);
    });
    link.onMessage((text) => {
      const msg = parseGuestMessage(text);
      if (!msg) return;
      if (msg.t === 'probe') {
        link.send(encode({ t: 'host', v: PROTOCOL_VERSION, hostId: this.hostId }));
      } else if (msg.t === 'hello') {
        guestId = msg.guestId;
        this.onHello(link, msg);
        if (track) this.onTrack(msg.guestId, link, track);
      } else if (guestId) {
        this.onGuestMessage(guestId, link, msg);
      }
    });
    link.onState((s) => {
      if (s === 'closed' && guestId) this.onLinkClosed(guestId, link);
    });
  }

  private onHello(link: RtcLink, msg: Extract<GuestToHost, { t: 'hello' }>): void {
    if (this.banned.has(msg.guestId)) {
      link.send(encode({ t: 'denied' }));
      return;
    }
    let g = this.guests.get(msg.guestId);
    if (g?.link && g.link !== link) {
      // rejoin on a fresh connection: the old one is dead
      g.link.close();
    }
    if (!g) {
      const participantId = `g_${msg.guestId}`;
      g = {
        rec: {
          guestId: msg.guestId,
          name: msg.name,
          color: msg.color,
          listenerOnly: msg.listenerOnly,
          muted: msg.muted,
          status: 'pending',
          participantId,
          transport: link.transport,
          requestedAt: Date.now(),
        },
        lastSeen: Date.now(),
      };
      this.guests.set(msg.guestId, g);
    } else {
      Object.assign(g.rec, { name: msg.name, color: msg.color, listenerOnly: msg.listenerOnly, muted: msg.muted, transport: link.transport });
    }
    g.link = link;
    g.lastSeen = Date.now();
    this.publishGuests();
    if (this.approved.has(msg.guestId)) this.admit(g);
    else {
      g.rec.status = 'pending';
      this.publishGuests();
      link.send(encode({ t: 'pending' }));
    }
  }

  private onGuestMessage(guestId: string, link: RtcLink, msg: GuestToHost): void {
    const g = this.guests.get(guestId);
    if (!g || g.link !== link) return;
    g.lastSeen = Date.now();
    switch (msg.t) {
      case 'ping':
        link.send(encode({ t: 'pong', n: msg.n }));
        break;
      case 'mute':
        this.patch(guestId, { muted: msg.muted });
        break;
      case 'bye':
        this.approved.delete(guestId);
        this.drop(g);
        this.patch(guestId, { status: 'disconnected' });
        break;
    }
  }

  private onTrack(guestId: string, link: RtcLink, track: MediaStreamTrack): void {
    const g = this.guests.get(guestId);
    if (!g || g.link !== link) return;
    g.track = track;
    void this.attachAudio(g);
  }

  private onLinkClosed(guestId: string, link: RtcLink): void {
    const g = this.guests.get(guestId);
    if (!g || g.link !== link) return;
    g.link = undefined;
    void this.releaseAudio(g);
    if (g.rec.status === 'pending') {
      this.guests.delete(guestId);
      this.publishGuests();
      return;
    }
    if (g.rec.status === 'connected') this.patch(guestId, { status: 'disconnected' });
  }

  private reap(): void {
    const limit = this.deps.heartbeatTimeoutMs ?? 20_000;
    const now = Date.now();
    for (const g of this.guests.values()) {
      if (g.link && now - g.lastSeen > limit) g.link.close();
    }
  }

  // ─────────────────────────── admission + audio ───────────────────────────

  private admit(g: GuestRuntime): void {
    const { rec } = g;
    this.approved.add(rec.guestId);
    rec.status = 'connected';
    this.updateParticipants();
    this.publishGuests();
    this.sendTo(rec.guestId, {
      t: 'approved',
      participantId: rec.participantId,
      sharing: this.sharing,
      info: this.deps.info(),
    });
    this.sync.addGuest(rec.guestId);
    void this.attachAudio(g);
  }

  private async attachAudio(g: GuestRuntime): Promise<void> {
    const { rec } = g;
    if (rec.status !== 'connected' || rec.listenerOnly || g.handle || !g.track) return;
    const cap = this.deps.capacity();
    const problem: MicProblem | undefined = !cap.trackInput
      ? 'trackInput'
      : cap.activeSources >= cap.maxConcurrentSessions
        ? 'maxSessions'
        : undefined;
    if (problem) {
      this.patch(rec.guestId, { micProblem: problem });
      this.sendTo(rec.guestId, { t: 'mic', accepted: false, reason: problem });
      return;
    }
    const track = g.track;
    try {
      const handle = await this.deps.createGuestSource(track, { label: rec.name });
      if (this.closed || g.rec.status !== 'connected' || g.link === undefined) {
        await handle.stop();
        return;
      }
      g.handle = handle;
      this.observe(handle.id, handle);
      const src = await this.deps.addSource(handle, { participantId: rec.participantId, label: rec.name });
      this.patch(rec.guestId, { sourceId: src.id, micProblem: undefined });
      this.sendTo(rec.guestId, { t: 'mic', accepted: true });
    } catch (e) {
      const sid = g.handle?.id;
      await g.handle?.stop().catch(() => undefined);
      g.handle = undefined;
      if (sid) this.unobserve(sid);
      this.patch(rec.guestId, { micProblem: (e as { code?: string }).code === 'tooManySources' ? 'maxSessions' : 'engine', sourceId: undefined });
      this.sendTo(rec.guestId, {
        t: 'mic',
        accepted: false,
        reason: (e as { code?: string }).code === 'tooManySources' ? 'maxSessions' : 'engine',
      });
    }
  }

  private async releaseAudio(g: GuestRuntime): Promise<void> {
    const handle = g.handle;
    g.handle = undefined;
    g.track = undefined;
    if (!handle) return;
    this.unobserve(handle.id);
    await this.deps.removeSource(handle.id).catch(() => undefined);
    this.patch(g.rec.guestId, { sourceId: undefined });
  }

  private drop(g: GuestRuntime): void {
    const link = g.link;
    g.link = undefined;
    void this.releaseAudio(g);
    link?.close();
  }

  // ─────────────────────────── cross-talk observation ───────────────────────────

  /** Feeds a source's voice activity into the dominance tracker (host mic, tab audio and every guest). */
  observe(sourceId: string, handle: AudioSourceHandle): void {
    if (this.vads.has(sourceId) || this.closed) return;
    // VAD frame times are ms on the source's sample clock; map them to the capture clock
    const origin = sourceOriginMs(handle);
    const vad = (this.deps.createVad ?? createEnergyVad)(handle);
    vad.subscribe((f) => this.bank.push(sourceId, origin + f.t, f.speech ? f.rms : 0));
    this.vads.set(sourceId, vad);
  }

  unobserve(sourceId: string): void {
    this.vads.get(sourceId)?.close();
    this.vads.delete(sourceId);
    this.bank.removeSource(sourceId);
  }

  // ─────────────────────────── plumbing ───────────────────────────

  private sendTo(guestId: string, msg: HostToGuest): void {
    this.guests.get(guestId)?.link?.send(encode(msg));
  }

  private patch(guestId: string, p: Partial<GuestRecord>): void {
    const g = this.guests.get(guestId);
    if (!g) return;
    Object.assign(g.rec, p);
    this.publishGuests();
  }

  private publishGuests(): void {
    this.store.setState({ guests: [...this.guests.values()].map((g) => ({ ...g.rec })) });
  }

  /** guests that were admitted are participants of this session (their bubbles use name + colour) */
  private updateParticipants(): void {
    const t = this.deps.transcript.getState();
    // every guest that was ever admitted stays a participant, so what they said keeps their name after they left
    const mine = this.admittedParticipants;
    for (const g of this.guests.values()) {
      if (g.rec.status === 'pending' || g.rec.status === 'denied') continue;
      mine.set(g.rec.participantId, {
        id: g.rec.participantId,
        name: g.rec.name,
        color: g.rec.color,
        side: 'left',
        isMe: false,
        aliases: [],
      });
    }
    const keep = t.participantOrder
      .map((id) => t.participants[id])
      .filter((p): p is Participant => !!p && !p.id.startsWith('g_'));
    const next = [...keep, ...mine.values()];
    const cur = t.participantOrder.map((id) => t.participants[id]);
    if (JSON.stringify(cur) !== JSON.stringify(next)) t.setParticipants(next);
  }

  /** Tells every guest the session is over and tears everything down. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.offOps();
    for (const g of this.guests.values()) g.link?.send(encode({ t: 'ended' }));
    this.sync.dispose();
    for (const g of [...this.guests.values()]) {
      g.rec.status = g.rec.status === 'pending' ? 'denied' : 'disconnected';
      await this.releaseAudio(g);
    }
    for (const id of [...this.vads.keys()]) this.unobserve(id);
    // let the `ended` frames leave before the connections go away
    await new Promise((r) => setTimeout(r, 250));
    for (const g of this.guests.values()) g.link?.close();
    for (const t of this.deps.transports) t.close();
    this.guests.clear();
    this.store.setState({ phase: 'closed', guests: [] });
  }
}
