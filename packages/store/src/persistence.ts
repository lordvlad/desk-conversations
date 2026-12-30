import type { Participant, Segment, Session, Source, SoundEvent } from '@dc/core';
import { getDb, type RecoveryKind, type RecoveryRow } from './db';
import type { TranscriptState, TranscriptStore } from './transcript';

export const RECOVERY_FLUSH_MS = 2000;

export type TimerApi = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

const realTimers: TimerApi = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

export type SessionRecorderOptions = {
  /** batch window; default 2000 ms */
  flushIntervalMs?: number;
  /** injectable timers for tests */
  timers?: TimerApi;
  now?: () => number;
  /** called when a background (timer-driven) flush fails; the rows stay pending and are retried */
  onError?: (error: unknown) => void;
};

function rowId(sessionId: string, kind: RecoveryKind, entityId: string): string {
  return `${sessionId}:${kind}:${entityId}`;
}

type Pending = { kind: Exclude<RecoveryKind, 'participant'>; entityId: string };

/**
 * Crash-recovery recorder for ONE session of a transcript store.
 *
 * It watches the store (ops for segments/sound events; state diffs for the session, roster and sources), batches the
 * changes and writes them into the `recovery` table at most every `flushIntervalMs` (the timer starts with the first
 * change after a flush, so an idle recorder holds no timer). Pending rows are deduplicated by id, so a segment that
 * gets 30 interim updates in a window is written once with its latest state. `finish()` moves the data into the
 * history tables (or drops it) and wipes the recovery rows; if the app crashes before that, `listRecoverable()`
 * finds the session on the next start.
 *
 * Contract: one recorder per session; call `finish()` before `beginSession()` of another session. Entities of other
 * sessions are ignored.
 */
export class SessionRecorder {
  private readonly store: TranscriptStore;
  private readonly interval: number;
  private readonly timers: TimerApi;
  private readonly now: () => number;
  private readonly onError: (error: unknown) => void;
  private sessionId: string | undefined;
  private readonly pending = new Map<string, Pending>();
  private sessionDirty = false;
  private participantsDirty = false;
  /** segments retracted since the last flush (their recovery rows are deleted) */
  private removed = new Set<string>();
  private timer: unknown;
  private chain: Promise<void> = Promise.resolve();
  private detach: (() => void)[] = [];

  constructor(store: TranscriptStore, options: SessionRecorderOptions = {}) {
    this.store = store;
    this.interval = options.flushIntervalMs ?? RECOVERY_FLUSH_MS;
    this.timers = options.timers ?? realTimers;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? (() => {});

    this.detach.push(
      store.getState().subscribeOps((op) => {
        switch (op.op) {
          case 'append':
            this.mark('segment', op.segment.id);
            break;
          case 'update':
          case 'finalize':
            this.mark('segment', op.id);
            break;
          case 'reattribute':
            for (const id of op.ids) this.mark('segment', id);
            break;
          case 'remove':
            for (const id of op.ids) this.removed.add(id);
            this.schedule();
            break;
          case 'soundEvent':
            this.mark('sound', op.event.id);
            break;
          case 'snapshot':
            this.markAll(store.getState());
            break;
          case 'participants':
          case 'clear':
            break; // roster is diffed from state below; cleared entities are skipped at flush time
        }
      }),
    );
    let prev = store.getState();
    this.detach.push(
      store.subscribe((state) => {
        this.onState(state, prev);
        prev = state;
      }),
    );
    // adopt whatever is already in the store
    const initial = store.getState();
    if (initial.session) {
      this.sessionId = initial.session.id;
      this.markAll(initial);
    }
  }

  private onState(state: TranscriptState, prev: TranscriptState): void {
    if (!this.sessionId && state.session) {
      this.sessionId = state.session.id;
      this.markAll(state);
      return;
    }
    if (state.session !== prev.session && state.session?.id === this.sessionId) this.dirtySession();
    if (state.participants !== prev.participants || state.participantOrder !== prev.participantOrder) {
      this.participantsDirty = true;
      this.sessionDirty = true;
      this.schedule();
    }
    if (state.sources !== prev.sources) {
      for (const [id, src] of Object.entries(state.sources)) if (prev.sources[id] !== src) this.mark('source', id);
    }
  }

  private markAll(state: TranscriptState): void {
    this.sessionDirty = true;
    this.participantsDirty = true;
    for (const id of Object.keys(state.sources)) this.mark('source', id);
    for (const id of Object.keys(state.segments)) this.mark('segment', id);
    for (const id of Object.keys(state.soundEvents)) this.mark('sound', id);
    this.schedule();
  }

  private dirtySession(): void {
    this.sessionDirty = true;
    this.schedule();
  }

  private mark(kind: Pending['kind'], entityId: string): void {
    this.pending.set(`${kind}:${entityId}`, { kind, entityId });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== undefined || this.detach.length === 0) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      this.flush().catch(this.onError);
    }, this.interval);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Writes all pending changes to the recovery table now. Resolves when they are stored. */
  flush(): Promise<void> {
    this.clearTimer();
    const run = this.chain.then(() => this.doFlush());
    this.chain = run.catch(() => {});
    return run;
  }

  private async doFlush(): Promise<void> {
    const sessionId = this.sessionId;
    const state = this.store.getState();
    if (!sessionId || !state.session || state.session.id !== sessionId) return;
    const pending = [...this.pending.values()];
    const sessionDirty = this.sessionDirty;
    const participantsDirty = this.participantsDirty;
    const removed = [...this.removed];
    this.removed.clear();
    if (pending.length === 0 && !sessionDirty && !participantsDirty && removed.length === 0) return;
    this.pending.clear();
    this.sessionDirty = false;
    this.participantsDirty = false;

    const updatedAt = this.now();
    const rows: RecoveryRow[] = [];
    const put = (kind: RecoveryKind, entityId: string, data: RecoveryRow['data']) =>
      rows.push({ id: rowId(sessionId, kind, entityId), sessionId, kind, data, updatedAt });

    if (sessionDirty) {
      const session: Session =
        state.participantOrder.length > 0
          ? { ...state.session, participantIds: [...state.participantOrder] }
          : state.session;
      put('session', session.id, session);
    }
    if (participantsDirty) for (const p of Object.values(state.participants)) put('participant', p.id, p);
    for (const { kind, entityId } of pending) {
      if (kind === 'segment') {
        const seg = state.segments[entityId];
        if (seg && seg.sessionId === sessionId) put('segment', entityId, seg);
      } else if (kind === 'sound') {
        const ev = state.soundEvents[entityId];
        if (ev && ev.sessionId === sessionId) put('sound', entityId, ev);
      } else {
        const src = state.sources[entityId];
        if (src && src.sessionId === sessionId) put('source', entityId, src);
      }
    }

    const db = getDb();
    try {
      await db.transaction('rw', db.recovery, async () => {
        if (participantsDirty) {
          const keep = new Set(state.participantOrder.map((id) => rowId(sessionId, 'participant', id)));
          const stale = await db.recovery
            .where('sessionId')
            .equals(sessionId)
            .filter((r) => r.kind === 'participant' && !keep.has(r.id))
            .primaryKeys();
          if (stale.length > 0) await db.recovery.bulkDelete(stale);
        }
        if (removed.length > 0) await db.recovery.bulkDelete(removed.map((id) => rowId(sessionId, 'segment', id)));
        if (rows.length > 0) await db.recovery.bulkPut(rows);
      });
    } catch (e) {
      // keep the work for the next attempt
      for (const p of pending) if (!this.pending.has(`${p.kind}:${p.entityId}`)) this.pending.set(`${p.kind}:${p.entityId}`, p);
      for (const id of removed) this.removed.add(id);
      this.sessionDirty ||= sessionDirty;
      this.participantsDirty ||= participantsDirty;
      this.schedule(); // retry in the next window
      throw e;
    }
  }

  /**
   * Final flush, then — `keep: true` — copies the session into the history tables (with `endedAt` set) in one
   * transaction; always wipes this session's recovery rows. Detaches the recorder.
   */
  async finish(opts: { keep: boolean }): Promise<void> {
    this.clearTimer();
    await this.flush();
    const sessionId = this.sessionId;
    const endedAt = this.store.getState().session?.endedAt ?? this.now();
    this.stop();
    if (!sessionId) return;
    await settleRecovery(sessionId, opts.keep, endedAt);
  }

  /** Detaches from the store and cancels the timer. Pending, unflushed changes are dropped. */
  stop(): void {
    this.clearTimer();
    for (const d of this.detach) d();
    this.detach = [];
    this.pending.clear();
  }
}

// ───────────────────────── recovery ─────────────────────────

export type RecoveredSession = {
  session: Session;
  participants: Participant[];
  sources: Source[];
  segments: Segment[];
  soundEvents: SoundEvent[];
  /** timestamp of the newest recovery row */
  updatedAt: number;
};

function bundleRows(rows: RecoveryRow[]): RecoveredSession | undefined {
  let session: Session | undefined;
  const participants: Participant[] = [];
  const sources: Source[] = [];
  const segments: Segment[] = [];
  const soundEvents: SoundEvent[] = [];
  let updatedAt = 0;
  for (const r of rows) {
    updatedAt = Math.max(updatedAt, r.updatedAt);
    switch (r.kind) {
      case 'session':
        session = r.data as Session;
        break;
      case 'participant':
        participants.push(r.data as Participant);
        break;
      case 'source':
        sources.push(r.data as Source);
        break;
      case 'segment':
        segments.push(r.data as Segment);
        break;
      case 'sound':
        soundEvents.push(r.data as SoundEvent);
        break;
    }
  }
  if (!session) return undefined;
  segments.sort((a, b) => a.t0 - b.t0);
  soundEvents.sort((a, b) => a.t0 - b.t0);
  const order = new Map(session.participantIds.map((id, i) => [id, i]));
  participants.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  return { session, participants, sources, segments, soundEvents, updatedAt };
}

/**
 * Sessions that still have recovery rows, newest first: after a clean `finish()` there are none, so anything found at
 * startup is a crash. Rows that cannot be assembled (no session row) are pruned as a side effect.
 */
export async function listRecoverable(opts: { excludeSessionId?: string } = {}): Promise<RecoveredSession[]> {
  const db = getDb();
  const rows = await db.recovery.toArray();
  const bySession = new Map<string, RecoveryRow[]>();
  for (const r of rows) {
    const list = bySession.get(r.sessionId);
    if (list) list.push(r);
    else bySession.set(r.sessionId, [r]);
  }
  const out: RecoveredSession[] = [];
  const orphans: string[] = [];
  for (const [sessionId, list] of bySession) {
    if (sessionId === opts.excludeSessionId) continue;
    const bundle = bundleRows(list);
    if (bundle) out.push(bundle);
    else orphans.push(...list.map((r) => r.id));
  }
  if (orphans.length > 0) await db.recovery.bulkDelete(orphans);
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function settleRecovery(sessionId: string, keep: boolean, endedAt: number): Promise<void> {
  const db = getDb();
  await db.transaction(
    'rw',
    [db.recovery, db.sessions, db.participants, db.sources, db.segments, db.soundEvents],
    async () => {
      if (keep) {
        const bundle = bundleRows(await db.recovery.where('sessionId').equals(sessionId).toArray());
        if (bundle) {
          await db.sessions.put({ ...bundle.session, endedAt: bundle.session.endedAt ?? endedAt });
          if (bundle.participants.length) await db.participants.bulkPut(bundle.participants);
          if (bundle.sources.length) await db.sources.bulkPut(bundle.sources);
          if (bundle.segments.length) await db.segments.bulkPut(bundle.segments);
          if (bundle.soundEvents.length) await db.soundEvents.bulkPut(bundle.soundEvents);
        }
      }
      await db.recovery.where('sessionId').equals(sessionId).delete();
    },
  );
}

/** Moves a crashed session into the history tables (`endedAt` falls back to the last recovery write). */
export async function commitRecovered(sessionId: string): Promise<void> {
  const db = getDb();
  const rows = await db.recovery.where('sessionId').equals(sessionId).toArray();
  const bundle = bundleRows(rows);
  await settleRecovery(sessionId, bundle !== undefined, bundle?.session.endedAt ?? bundle?.updatedAt ?? 0);
}

export async function discardRecovered(sessionId: string): Promise<void> {
  await getDb().recovery.where('sessionId').equals(sessionId).delete();
}

export async function discardAllRecovered(): Promise<void> {
  await getDb().recovery.clear();
}
