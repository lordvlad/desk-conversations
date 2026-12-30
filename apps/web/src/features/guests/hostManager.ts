import { createStore } from 'zustand/vanilla';
import { getRuntimeEnv } from '@dc/core';
import { createTrackSource } from '@dc/audio';
import { createVad } from '@dc/analysis';
import { settingsStore, transcriptStore } from '@dc/store';
import {
  DedupFilter,
  HostRoom,
  RelayHostTransport,
  TrysteroHostTransport,
  gateSource,
  iceServers,
  sourceOriginMs,
  type HostRoomDeps,
  type HostRoomState,
  type DedupStrength,
  type HostTransport,
  type SharingMode,
} from '@dc/rtc';
import type { CaptionSession } from '../../session';
import { getActiveSession, sessionStatusStore, setEngineInputWrapper } from '../../session';
import { dedupLog } from './dedupLog';
import { readPublicSignaling, readRelayUrl, readSharing, readTurn, writeCrosstalk, writeSharing } from './settingsKeys';

export type ManagerState = {
  phase: 'idle' | 'starting' | 'open' | 'error';
  room?: HostRoom;
  error?: string;
  /** transport states at the time `start` failed (the panel explains each one) */
  failedTransports?: HostRoomState['transports'];
  /** the guests drawer is open */
  panelOpen: boolean;
};

/** Host-side guest manager: one room per capture session, created when the host opens the invitation. */
export const guestsManager = createStore<ManagerState>(() => ({ phase: 'idle', panelOpen: false }));

let bound: { session: CaptionSession; cleanups: (() => void)[] } | undefined;

export function setPanelOpen(open: boolean): void {
  guestsManager.setState({ panelOpen: open });
  if (open) void ensureRoom();
}

/** Called by the session hook: ties the manager to a session and tears the room down when it stops. */
export function bindSession(session: CaptionSession): () => Promise<void> {
  bound = { session, cleanups: [] };
  return async () => {
    const room = guestsManager.getState().room;
    for (const c of bound?.cleanups.splice(0) ?? []) c();
    bound = undefined;
    guestsManager.setState({ phase: 'idle', room: undefined, error: undefined, panelOpen: false });
    await room?.close();
  };
}

function buildTransports(roomId: string, secret: string, turn: ReturnType<typeof readTurn>): HostTransport[] {
  const ice = iceServers(turn);
  const list: HostTransport[] = [];
  if (readPublicSignaling()) {
    list.push(new TrysteroHostTransport({ kind: 'nostr', roomId, secret, iceServers: ice }));
    list.push(new TrysteroHostTransport({ kind: 'torrent', roomId, secret, iceServers: ice }));
  }
  const relay = readRelayUrl();
  if (relay) list.push(new RelayHostTransport({ relayUrl: relay, roomId, secret, iceServers: ice }));
  return list;
}

export async function ensureRoom(): Promise<HostRoom | undefined> {
  const st = guestsManager.getState();
  if (st.room || st.phase === 'starting') return st.room;
  const session = getActiveSession();
  if (!session || !bound || bound.session !== session) return undefined;
  guestsManager.setState({ phase: 'starting', error: undefined });

  const turn = readTurn();
  const relay = readRelayUrl();
  const publicSignaling = readPublicSignaling();
  if (!publicSignaling && !relay) {
    guestsManager.setState({ phase: 'error', error: 'noSignaling' });
    return undefined;
  }

  const deps: HostRoomDeps = {
    transcript: transcriptStore,
    addSource: (handle, o) => session.addSource(handle, o),
    removeSource: (id) => session.removeSource(id),
    createGuestSource: (track, o) => createTrackSource(track, { kind: 'guest', label: o.label }),
    createVad: (handle) => createVad(handle),
    capacity: () => {
      const cap = session.engine.capabilities(getRuntimeEnv(), settingsStore.getState().engineConfigs[session.engine.id]);
      return { trackInput: cap.trackInput, maxConcurrentSessions: cap.maxConcurrentSessions, activeSources: session.listSources().length };
    },
    info: () => ({
      hostId: '',
      title: session.session.title,
      language: session.session.language,
      historyEnabled: settingsStore.getState().historyEnabled,
    }),
    transports: [],
    appBase: `${location.origin}${location.pathname}`,
    ...(relay ? { relay } : {}),
    ...(turn.length ? { turn } : {}),
    publicSignaling,
    sharing: readSharing(),
  };
  const room = new HostRoom(deps);
  // transports need the generated credentials, so they are attached right after construction
  deps.transports.push(...buildTransports(room.credentials.roomId, room.credentials.secret, turn));

  // cross-talk: shared-clock envelopes + fuzzy text alignment across every source of this session, with late retraction
  const startedAt = session.session.startedAt;
  const kindOf = (id: string) => sessionStatusStore.getState().sources[id]?.kind;
  const dedup = new DedupFilter({
    bank: room.bank,
    strength: dedupLog.getState().strength,
    // when the acoustics cannot tell: a guest's own phone wins over the host mic, which wins over tab audio
    priority: (id) => (kindOf(id) === 'guest' ? 2 : kindOf(id) === 'mic' ? 1 : 0),
    onRetract: (ids) => session.retractSegments(ids),
    onDecision: (d) => dedupLog.getState().push(d),
  });
  const offStrength = dedupLog.subscribe((s, prev) => {
    if (s.strength !== prev.strength) dedup.setStrength(s.strength);
  });
  const tickTimer = setInterval(() => dedup.tick(), 100);
  const removeGate = session.addSegmentGate((e) =>
    dedup.admit({ sourceId: e.sourceId, segId: e.segId, text: e.text, final: e.final, t0: startedAt + e.t0, t1: startedAt + e.t1 }),
  );
  const observeAll = () => {
    for (const s of session.listSources()) {
      const h = session.getHandle(s.id);
      if (h) room.observe(s.id, h);
    }
  };
  observeAll();
  const offStatus = sessionStatusStore.subscribe(observeAll);
  const stopTimers = () => {
    clearInterval(tickTimer);
    offStrength();
  };
  bound.cleanups.push(removeGate, offStatus, stopTimers);

  try {
    await room.start();
  } catch (e) {
    guestsManager.setState({ phase: 'error', error: (e as Error).message, failedTransports: room.store.getState().transports });
    void room.close();
    removeGate();
    offStatus();
    stopTimers();
    return undefined;
  }
  guestsManager.setState({ phase: 'open', room });
  return room;
}

/** "Try again" after a failed start. */
export async function retryRoom(): Promise<void> {
  guestsManager.setState({ phase: 'idle', room: undefined, error: undefined, failedTransports: undefined });
  await ensureRoom();
}

export function setSharing(mode: SharingMode): void {
  guestsManager.getState().room?.setSharing(mode);
  writeSharing(mode);
}

/** Cross-talk filter strength (off / normal / strict); applies to running and future sessions. */
export function setCrosstalk(strength: DedupStrength): void {
  writeCrosstalk(strength);
  dedupLog.setState({ strength });
}

// every engine input passes the bleed gate; it stays open until a room with a second source exists
setEngineInputWrapper((handle) =>
  gateSource(handle, {
    bank: () => guestsManager.getState().room?.bank,
    strength: () => dedupLog.getState().strength,
    originMs: sourceOriginMs(handle),
  }).handle,
);
