import type {
  AttributionKind,
  Candidate,
  Participant,
  Segment,
  Session,
  Source,
  SoundEvent,
} from '@dc/core';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { OpOrigin, SegmentPatch, TimelineRef, TranscriptOp } from './ops';

export type SnapshotOp = Extract<TranscriptOp, { op: 'snapshot' }>;
export type OpListener = (op: TranscriptOp, origin: OpOrigin) => void;

export type TranscriptData = {
  session?: Session;
  participants: Record<string, Participant>;
  /** participant ids in roster order */
  participantOrder: string[];
  sources: Record<string, Source>;
  segments: Record<string, Segment>;
  soundEvents: Record<string, SoundEvent>;
  /** segment/sound ids in arrival order (append-only; replacing an entity keeps its slot) */
  timeline: TimelineRef[];
  /** bumped on every state change */
  rev: number;
};

export type TranscriptActions = {
  /**
   * The one mutation path. Returns `true` when the op changed state; ops that do nothing (update/finalize/
   * reattribute of unknown ids) return `false` and are NOT announced to `subscribeOps` listeners.
   */
  apply(op: TranscriptOp, origin?: OpOrigin): boolean;
  append(segment: Segment): boolean;
  update(id: string, patch: SegmentPatch): boolean;
  finalize(id: string, patch?: SegmentPatch): boolean;
  reattribute(
    ids: string[],
    speakerId: string | undefined,
    attribution: AttributionKind,
    extra?: { candidates?: Candidate[]; p1?: number; margin?: number },
  ): boolean;
  /** drops segments from the transcript (late cross-talk retraction); unknown ids are ignored */
  remove(ids: string[]): boolean;
  addSoundEvent(event: SoundEvent): boolean;
  setParticipants(participants: Participant[]): boolean;
  /** clears everything, then sets session/roster/sources (not an op: sessions are bootstrapped locally) */
  beginSession(session: Session, participants?: Participant[], sources?: Source[]): void;
  addSource(source: Source): void;
  /** stamps `session.endedAt` (default now); the transcript itself stays for viewing/export */
  endSession(endedAt?: number): void;
  clear(): void;
  snapshot(): SnapshotOp;
  /** listeners run after the state commit, for every op that changed state, in apply order */
  subscribeOps(listener: OpListener): () => void;
};

export type TranscriptState = TranscriptData & TranscriptActions;
export type TranscriptStore = StoreApi<TranscriptState>;

function emptyData(rev: number): TranscriptData {
  return {
    session: undefined,
    participants: {},
    participantOrder: [],
    sources: {},
    segments: {},
    soundEvents: {},
    timeline: [],
    rev,
  };
}

/** Merges a patch, skipping `undefined` values (they do not survive the JSON data channel either). */
function mergePatch(segment: Segment, patch: SegmentPatch | undefined): Segment {
  if (!patch) return segment;
  const next: Record<string, unknown> = { ...segment };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = v;
  return next as Segment;
}

function rosterOf(participants: readonly Participant[]) {
  const map: Record<string, Participant> = {};
  const order: string[] = [];
  for (const p of participants) {
    if (!(p.id in map)) order.push(p.id);
    map[p.id] = p;
  }
  return { map, order };
}

/** Interleaves segments and sound events by `t0` (stable; segments first on ties) for snapshot application. */
function buildTimeline(segments: readonly Segment[], sounds: readonly SoundEvent[]): TimelineRef[] {
  const refs: { ref: TimelineRef; t0: number; n: number }[] = [];
  let n = 0;
  for (const s of segments) refs.push({ ref: { kind: 'segment', id: s.id }, t0: s.t0, n: n++ });
  for (const e of sounds) refs.push({ ref: { kind: 'sound', id: e.id }, t0: e.t0, n: n++ });
  refs.sort((a, b) => a.t0 - b.t0 || a.n - b.n);
  return refs.map((r) => r.ref);
}

export type TranscriptStoreOptions = {
  /** receives errors thrown by `subscribeOps` listeners; default: rethrow asynchronously so they surface as uncaught */
  onListenerError?: (error: unknown) => void;
};

export function createTranscriptStore(options: TranscriptStoreOptions = {}): TranscriptStore {
  const listeners = new Set<OpListener>();
  const onListenerError =
    options.onListenerError ??
    ((e: unknown) => {
      queueMicrotask(() => {
        throw e;
      });
    });

  return createStore<TranscriptState>()((set, get) => {
    /** computes the next data for an op, or `null` when nothing changes */
    const reduce = (op: TranscriptOp, s: TranscriptData): Partial<TranscriptData> | null => {
      switch (op.op) {
        case 'append': {
          const seg = op.segment;
          const known = seg.id in s.segments;
          return {
            segments: { ...s.segments, [seg.id]: seg },
            ...(known ? {} : { timeline: [...s.timeline, { kind: 'segment', id: seg.id } as TimelineRef] }),
          };
        }
        case 'update':
        case 'finalize': {
          const cur = s.segments[op.id];
          if (!cur) return null;
          let next = mergePatch(cur, op.patch);
          if (op.op === 'finalize') next = { ...next, final: true, t1: op.patch?.t1 ?? Math.max(cur.t1, cur.t0) };
          return { segments: { ...s.segments, [op.id]: next } };
        }
        case 'reattribute': {
          let segments: Record<string, Segment> | undefined;
          for (const id of op.ids) {
            const cur = (segments ?? s.segments)[id];
            if (!cur) continue;
            segments ??= { ...s.segments };
            const next: Segment = { ...cur, speakerId: op.speakerId, attribution: op.attribution };
            if (op.candidates !== undefined) next.candidates = op.candidates;
            if (op.p1 !== undefined) next.p1 = op.p1;
            if (op.margin !== undefined) next.margin = op.margin;
            if (op.attribution === 'manual') next.edited = true;
            segments[id] = next;
          }
          return segments ? { segments } : null;
        }
        case 'remove': {
          let segments: Record<string, Segment> | undefined;
          for (const id of op.ids) {
            if (!(id in (segments ?? s.segments))) continue;
            segments ??= { ...s.segments };
            delete segments[id];
          }
          if (!segments) return null;
          return { segments, timeline: s.timeline.filter((r) => r.kind !== 'segment' || r.id in segments!) };
        }
        case 'soundEvent': {
          const known = op.event.id in s.soundEvents;
          return {
            soundEvents: { ...s.soundEvents, [op.event.id]: op.event },
            ...(known ? {} : { timeline: [...s.timeline, { kind: 'sound', id: op.event.id } as TimelineRef] }),
          };
        }
        case 'participants': {
          const { map, order } = rosterOf(op.participants);
          return { participants: map, participantOrder: order };
        }
        case 'snapshot': {
          const { map, order } = rosterOf(op.participants);
          const segments: Record<string, Segment> = {};
          for (const seg of op.segments) segments[seg.id] = seg;
          const soundEvents: Record<string, SoundEvent> = {};
          for (const e of op.soundEvents) soundEvents[e.id] = e;
          const sources: Record<string, Source> = {};
          for (const src of op.sources ?? []) sources[src.id] = src;
          return {
            session: op.session,
            participants: map,
            participantOrder: order,
            sources,
            segments,
            soundEvents,
            timeline: buildTimeline(Object.values(segments), Object.values(soundEvents)),
          };
        }
        case 'clear':
          return emptyData(s.rev);
      }
    };

    // Notifications are queued so that an op applied from inside a listener is delivered to every listener
    // AFTER the op that triggered it (listeners always observe ops in commit order). A throwing listener neither
    // breaks the others nor the caller of `apply`: its error is rethrown asynchronously.
    const outbox: [TranscriptOp, OpOrigin][] = [];
    let delivering = false;
    const deliver = () => {
      if (delivering) return;
      delivering = true;
      try {
        for (let next = outbox.shift(); next; next = outbox.shift()) {
          // copy so a listener may unsubscribe while iterating
          for (const l of [...listeners]) {
            try {
              l(next[0], next[1]);
            } catch (e) {
              onListenerError(e);
            }
          }
        }
      } finally {
        delivering = false;
      }
    };

    const apply = (op: TranscriptOp, origin: OpOrigin = 'local'): boolean => {
      const state = get();
      const patch = reduce(op, state);
      if (!patch) return false;
      set({ ...patch, rev: state.rev + 1 });
      outbox.push([op, origin]);
      deliver();
      return true;
    };

    return {
      ...emptyData(0),
      apply,
      append: (segment) => apply({ op: 'append', segment }),
      update: (id, patch) => apply({ op: 'update', id, patch }),
      finalize: (id, patch) => apply({ op: 'finalize', id, ...(patch ? { patch } : {}) }),
      reattribute: (ids, speakerId, attribution, extra) =>
        apply({ op: 'reattribute', ids, speakerId, attribution, ...extra }),
      remove: (ids) => apply({ op: 'remove', ids }),
      addSoundEvent: (event) => apply({ op: 'soundEvent', event }),
      setParticipants: (participants) => apply({ op: 'participants', participants }),
      beginSession: (session, participants = [], sources = []) => {
        const { map, order } = rosterOf(participants);
        const srcMap: Record<string, Source> = {};
        for (const src of sources) srcMap[src.id] = src;
        set({ ...emptyData(get().rev + 1), session, participants: map, participantOrder: order, sources: srcMap });
      },
      addSource: (source) => set((s) => ({ sources: { ...s.sources, [source.id]: source }, rev: s.rev + 1 })),
      endSession: (endedAt = Date.now()) =>
        set((s) => (s.session ? { session: { ...s.session, endedAt }, rev: s.rev + 1 } : s)),
      clear: () => {
        apply({ op: 'clear' });
      },
      snapshot: () => {
        const s = get();
        const segments: Segment[] = [];
        const soundEvents: SoundEvent[] = [];
        for (const ref of s.timeline) {
          if (ref.kind === 'segment') {
            const seg = s.segments[ref.id];
            if (seg) segments.push(seg);
          } else {
            const ev = s.soundEvents[ref.id];
            if (ev) soundEvents.push(ev);
          }
        }
        return {
          op: 'snapshot',
          ...(s.session ? { session: s.session } : {}),
          segments,
          soundEvents,
          participants: s.participantOrder.flatMap((id) => (s.participants[id] ? [s.participants[id]] : [])),
          sources: Object.values(s.sources),
        };
      },
      subscribeOps: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
}

export const transcriptStore: TranscriptStore = createTranscriptStore();

// ───────────────────────── selectors ─────────────────────────

export type TimelineItem =
  | { kind: 'segment'; segment: Segment }
  | { kind: 'sound'; event: SoundEvent };

const segmentCache = new WeakMap<TimelineRef[], { rev: number; value: Segment[] }>();
const itemCache = new WeakMap<TimelineRef[], { rev: number; value: TimelineItem[] }>();

/** Segments in timeline (arrival) order. Memoised per `rev`, so it is safe as a zustand/React selector. */
export function selectSegments(state: TranscriptData): Segment[] {
  const hit = segmentCache.get(state.timeline);
  if (hit && hit.rev === state.rev) return hit.value;
  const value: Segment[] = [];
  for (const ref of state.timeline) {
    if (ref.kind !== 'segment') continue;
    const seg = state.segments[ref.id];
    if (seg) value.push(seg);
  }
  segmentCache.set(state.timeline, { rev: state.rev, value });
  return value;
}

/** Segments and sound events interleaved in timeline order, memoised per `rev`. */
export function selectTimelineItems(state: TranscriptData): TimelineItem[] {
  const hit = itemCache.get(state.timeline);
  if (hit && hit.rev === state.rev) return hit.value;
  const value: TimelineItem[] = [];
  for (const ref of state.timeline) {
    if (ref.kind === 'segment') {
      const segment = state.segments[ref.id];
      if (segment) value.push({ kind: 'segment', segment });
    } else {
      const event = state.soundEvents[ref.id];
      if (event) value.push({ kind: 'sound', event });
    }
  }
  itemCache.set(state.timeline, { rev: state.rev, value });
  return value;
}

const rosterCache = new WeakMap<Record<string, Participant>, { order: string[]; value: Participant[] }>();

/** Participants in roster order, memoised on the roster identity (stable between unrelated changes). */
export function selectParticipants(state: TranscriptData): Participant[] {
  const hit = rosterCache.get(state.participants);
  if (hit && hit.order === state.participantOrder) return hit.value;
  const value = state.participantOrder.flatMap((id) => (state.participants[id] ? [state.participants[id]] : []));
  rosterCache.set(state.participants, { order: state.participantOrder, value });
  return value;
}
