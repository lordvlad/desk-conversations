/**
 * Resilient streaming-STT session (DESIGN §4 "Shared adapter behaviour") shared by the cloud engines.
 *
 * An engine adapter only implements `connect()`: open ONE provider connection (WebSocket, WebRTC, …) and return a
 * {@link Link}. `createResilientSession` wraps it into an `SttSession` that adds
 *
 * - **Audio plumbing**: subscribes to `source` PCM, keeps the last ≤10 s in a {@link ReplayBuffer} and sends every
 *   live 20 ms frame to the active link. `Link.send` receives a frame that is only valid during the call — copy it
 *   if you keep it (e.g. when aggregating frames into larger chunks).
 * - **Status events** owned by this layer (`connecting → live → reconnecting → live … → closed`). Status events a
 *   link emits are dropped.
 * - **Reconnect** with exponential backoff + jitter after a non-fatal `closed()` or a rejected/failed `connect()`.
 *   Audio captured since the last frame that reached the old link (never older than the replay window, oldest
 *   audio is dropped first) is replayed — in 100 ms chunks, faster than real time — before live frames resume.
 *   The initial connection replays what was captured while connecting. The attempt counter in `ctx.attempt`
 *   restarts from 0 once a link has stayed up for `stableMs`.
 * - **Fatal errors**: `closed({ fatal: true, error })`, a `connect()` rejection with `error.fatal === true`
 *   (see {@link SttError}) or an `error` event with `fatal: true` emit `error(fatal)` then `closed` and tear the
 *   session down; nothing is retried.
 * - **Rollover** before `maxSessionMinutes`: `rolloverOverlapMs` before the limit a second link (next
 *   generation) is opened and gets the same audio for the overlap. While overlapping, interim events of the new
 *   link are suppressed and its finals are buffered. Then the old link is closed (it flushes its finals), buffered
 *   finals that duplicate finals the old link emitted since the rollover began are dropped (see
 *   {@link isDuplicateFinal}) and the new link is promoted.
 * - **segKey namespacing**: every `interim`/`final` segKey becomes `g<generation>:<segKey>` where `generation`
 *   increases with every `connect()` call, so providers restarting their numbering never collide.
 * - **Deterministic teardown**: `close()` and `signal.abort` unsubscribe from the source, clear all timers, close
 *   the links (the active link may still flush finals while closing), emit `closed` and end the event stream.
 *
 * @example
 * ```ts
 * export async function open(opts: OpenOptions): Promise<SttSession> {
 *   return createResilientSession({
 *     source: opts.source,
 *     signal: opts.signal,
 *     maxSessionMinutes: 180,
 *     async connect(handlers, { generation }) {
 *       const ws = new WebSocket(buildUrl(opts, generation));
 *       await opened(ws);
 *       ws.onmessage = (m) => {
 *         const r = parse(m.data);
 *         handlers.emit({ type: r.final ? 'final' : 'interim', segKey: r.id, text: r.text });
 *       };
 *       ws.onclose = (e) => handlers.closed(e.code === 4001 ? { fatal: true, error: new SttError('auth', 'bad key', { fatal: true }) } : undefined);
 *       return {
 *         send: (pcm) => ws.send(toInt16(pcm)),
 *         close: async () => { ws.send(terminate); await closed(ws); },
 *       };
 *     },
 *   });
 * }
 * ```
 */
import type { AudioSourceHandle } from '@dc/audio';
import { AsyncChannel } from './channel';
import { toError } from './errors';
import { ReplayBuffer } from './replay';
import type { SttEvent, SttSession } from './types';

export type Link = {
  /**
   * Called with every live frame (valid only during the call) and with replayed audio chunks. `startSample` is the
   * absolute source-timeline index of `pcm[0]` (16 kHz samples), so adapters can map provider timestamps (relative to
   * the start of their connection) onto the source timeline.
   */
  send(pcm: Float32Array, startSample: number): void;
  /** Ends the provider connection; resolve once it has flushed pending finals through `handlers.emit`. */
  close(): Promise<void>;
};

export type LinkHandlers = {
  emit(ev: SttEvent): void;
  /** The connection ended on the provider/network side. Non-fatal → reconnect, fatal → give up. */
  closed(info?: { error?: Error; fatal?: boolean }): void;
};

export type ConnectContext = {
  /** retries so far in the current outage (0 for the first connection) */
  attempt: number;
  /** increases with every `connect()` call; used to namespace segKeys */
  generation: number;
};

export type BackoffOptions = { initialMs: number; maxMs: number; factor: number; jitter: number };

export type ResilientOptions = {
  /** only `subscribe` is used */
  source: Pick<AudioSourceHandle, 'subscribe'>;
  signal: AbortSignal;
  connect(handlers: LinkHandlers, ctx: ConnectContext): Promise<Link>;
  /** defaults: 500 ms initial, 15 s max, ×2, ±20 % jitter (never exceeds `maxMs`) */
  backoff?: Partial<BackoffOptions>;
  /** replay window, default 10 s */
  replaySeconds?: number;
  /** provider session limit; enables rollover */
  maxSessionMinutes?: number;
  /** default 2000 */
  rolloverOverlapMs?: number;
  /** a link that lived at least this long resets the retry counter, default 5000 */
  stableMs?: number;
  /** upper bound for waiting on `Link.close()`, default 5000 */
  closeTimeoutMs?: number;
  /** monotonic ms clock, default `performance.now` */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  /** uniform [0,1) source for jitter, default `Math.random` */
  random?: () => number;
};

const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 500, maxMs: 15000, factor: 2, jitter: 0.2 };
const REPLAY_CHUNK_SAMPLES = 1600; // 100 ms at 16 kHz
const SAMPLES_PER_MS = 16;

/** Lower-cased letter/number tokens of `text` (punctuation and spacing ignored). */
export function normalizeTokens(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function containsRun(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function jaccard(a: string[], b: string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Whether a final from a new link repeats one the old link already delivered: the candidate's tokens appear as a
 * contiguous run inside an earlier text, or the token sets have Jaccard similarity > 0.6. A candidate without any
 * word token counts as duplicate (nothing to show).
 */
export function isDuplicateFinal(candidate: string, earlier: readonly string[]): boolean {
  const c = normalizeTokens(candidate);
  if (c.length === 0) return true;
  for (const e of earlier) {
    const t = normalizeTokens(e);
    if (containsRun(t, c) || jaccard(c, t) > 0.6) return true;
  }
  return false;
}

/** Delay before retry number `retry` (0-based): `initial·factor^retry`, ±jitter, never above `maxMs`. */
export function backoffDelay(retry: number, b: BackoffOptions, random: () => number = Math.random): number {
  const base = Math.min(b.maxMs, b.initialMs * Math.pow(b.factor, retry));
  const jittered = base * (1 + b.jitter * (2 * random() - 1));
  return Math.max(0, Math.min(b.maxMs, Math.round(jittered)));
}

type FinalEvent = Extract<SttEvent, { type: 'final' }>;

/**
 * `primary`: the link whose events are forwarded and which receives audio. `next`: rollover candidate.
 * `retiring`: being closed, its events are still forwarded. `dead`: everything it says is ignored.
 */
type Role = 'primary' | 'next' | 'retiring' | 'dead';

type Slot = {
  generation: number;
  role: Role;
  /** `ctx.attempt` handed to `connect` */
  attempt: number;
  link?: Link;
  /** live frames are sent only when ready (the replay has been delivered) */
  ready: boolean;
  /** first absolute sample this link must receive (undefined = everything the replay buffer holds) */
  replayFrom: number | undefined;
  /** absolute sample one past the last audio delivered to the link */
  sentEnd: number;
  liveSince?: number;
  /** finals of a `next` link held back until it is promoted */
  buffered: FinalEvent[];
  closing?: Promise<void>;
};

class ResilientSession implements SttSession {
  readonly events: AsyncIterable<SttEvent>;

  private readonly channel = new AsyncChannel<SttEvent>();
  private readonly replay: ReplayBuffer;
  private readonly backoff: BackoffOptions;
  private readonly overlapMs: number;
  private readonly maxSessionMs: number | undefined;
  private readonly stableMs: number;
  private readonly closeTimeoutMs: number;
  private readonly now: () => number;
  private readonly setT: (fn: () => void, ms: number) => unknown;
  private readonly clearT: (h: unknown) => void;
  private readonly random: () => number;

  private unsubscribe: (() => void) | undefined;
  private phase: 'connecting' | 'live' | 'reconnecting' | 'closed' = 'connecting';
  private finished = false;
  private closePromise: Promise<void> | undefined;

  private primary: Slot | undefined;
  private next: Slot | undefined;
  private retiring: Slot | undefined;
  private generationCounter = 0;

  /** retries in the current outage */
  private retry = 0;
  /** where the next primary link resumes (undefined = from the start of the buffer) */
  private resumeSample: number | undefined;
  private rolloverFailures = 0;
  /** finals the old link delivered since the rollover began */
  private oldFinals: string[] = [];

  private reconnectTimer: unknown;
  private rolloverTimer: unknown;
  private overlapTimer: unknown;

  private readonly onAbort = (): void => {
    void this.close();
  };

  constructor(private readonly opts: ResilientOptions) {
    this.events = this.channel;
    this.replay = new ReplayBuffer(opts.replaySeconds ?? 10);
    this.backoff = { ...DEFAULT_BACKOFF, ...opts.backoff };
    this.overlapMs = opts.rolloverOverlapMs ?? 2000;
    this.maxSessionMs = opts.maxSessionMinutes !== undefined ? opts.maxSessionMinutes * 60_000 : undefined;
    this.stableMs = opts.stableMs ?? 5000;
    this.closeTimeoutMs = opts.closeTimeoutMs ?? 5000;
    this.now = opts.now ?? (() => performance.now());
    this.setT = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearT = opts.clearTimeoutFn ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.random = opts.random ?? Math.random;
  }

  start(): void {
    this.channel.push({ type: 'status', state: 'connecting' });
    if (this.opts.signal.aborted) {
      void this.close();
      return;
    }
    this.opts.signal.addEventListener('abort', this.onAbort, { once: true });
    this.unsubscribe = this.opts.source.subscribe((frame, start) => this.onFrame(frame, start));
    void this.connectPrimary();
  }

  close(): Promise<void> {
    return this.stop(true);
  }

  private stop(flush: boolean): Promise<void> {
    this.closePromise ??= this.teardown(flush);
    return this.closePromise;
  }

  // ───────────────────────── audio ─────────────────────────

  private onFrame(frame: Float32Array, start: number): void {
    if (this.finished) return;
    this.replay.push(frame, start);
    const end = start + frame.length;
    for (const slot of [this.primary, this.next]) {
      if (slot?.ready && slot.role !== 'dead') {
        slot.sentEnd = end;
        this.safeSend(slot, frame, start);
      }
    }
  }

  private safeSend(slot: Slot, pcm: Float32Array, startSample: number): boolean {
    try {
      slot.link!.send(pcm, startSample);
      return true;
    } catch (e) {
      this.onSlotDown(slot, { error: toError(e) });
      return false;
    }
  }

  // ───────────────────────── connecting ─────────────────────────

  private newSlot(role: Role, replayFrom: number | undefined, attempt: number): Slot {
    return { generation: this.generationCounter++, role, attempt, ready: false, replayFrom, sentEnd: 0, buffered: [] };
  }

  private handlersFor(slot: Slot): LinkHandlers {
    return {
      emit: (ev) => this.onLinkEvent(slot, ev),
      closed: (info) => {
        if (slot.role === 'dead' || slot.role === 'retiring') return;
        this.onSlotDown(slot, info);
      },
    };
  }

  private async connect(slot: Slot): Promise<void> {
    let link: Link;
    try {
      link = await this.opts.connect(this.handlersFor(slot), { attempt: slot.attempt, generation: slot.generation });
    } catch (e) {
      if (slot.role === 'dead' || this.finished) return;
      this.onSlotDown(slot, { error: toError(e), fatal: (e as { fatal?: unknown } | null)?.fatal === true });
      return;
    }
    if (slot.role === 'dead' || this.finished) {
      void this.closeLink(link);
      return;
    }
    slot.link = link;
    this.attach(slot);
  }

  private connectPrimary(): Promise<void> {
    const slot = this.newSlot('primary', this.resumeSample, this.retry);
    this.primary = slot;
    return this.connect(slot);
  }

  /** The link is connected: deliver the replay, then it receives live frames. */
  private attach(slot: Slot): void {
    const { data, startSample } = this.replay.takeSince(slot.replayFrom ?? 0);
    for (let i = 0; i < data.length; i += REPLAY_CHUNK_SAMPLES) {
      if (!this.safeSend(slot, data.subarray(i, i + REPLAY_CHUNK_SAMPLES), startSample + i)) return;
    }
    slot.sentEnd = this.replay.endSample;
    slot.ready = true;
    slot.liveSince = this.now();
    if (slot.role === 'primary') {
      this.setPhase('live');
      this.scheduleRolloverFor(slot);
    } else if (slot.role === 'next') {
      this.overlapTimer = this.setT(() => {
        this.overlapTimer = undefined;
        this.endOverlap();
      }, this.overlapMs);
    }
  }

  private setPhase(phase: 'connecting' | 'live' | 'reconnecting' | 'closed'): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.channel.push({ type: 'status', state: phase });
  }

  // ───────────────────────── events ─────────────────────────

  private onLinkEvent(slot: Slot, ev: SttEvent): void {
    if (slot.role === 'dead') return;
    switch (ev.type) {
      case 'status':
        return;
      case 'error':
        if (ev.fatal) {
          this.onSlotDown(slot, { fatal: true, error: Object.assign(new Error(ev.message), { code: ev.code }) });
        } else if (slot.role !== 'next') {
          this.channel.push(ev);
        }
        return;
      case 'interim':
        if (slot.role === 'next') return;
        this.channel.push({ ...ev, segKey: `g${slot.generation}:${ev.segKey}` });
        return;
      case 'final': {
        const namespaced: FinalEvent = { ...ev, segKey: `g${slot.generation}:${ev.segKey}` };
        if (slot.role === 'next') {
          slot.buffered.push(namespaced);
          return;
        }
        if (slot.role === 'retiring' || this.next) this.oldFinals.push(ev.text);
        this.channel.push(namespaced);
        return;
      }
    }
  }

  // ───────────────────────── failure handling ─────────────────────────

  private killSlot(slot: Slot): void {
    slot.role = 'dead';
    slot.ready = false;
    if (slot.link) void this.closeLink(slot.link, slot);
  }

  private onSlotDown(slot: Slot, info?: { error?: Error; fatal?: boolean }): void {
    if (slot.role === 'dead' || slot.role === 'retiring' || this.finished) return;
    const role = slot.role;
    const wasReady = slot.ready;
    this.killSlot(slot);
    if (info?.fatal) {
      const error = info.error ?? new Error('Speech recognition connection failed');
      this.channel.push({
        type: 'error',
        fatal: true,
        message: error.message,
        code: (error as { code?: unknown }).code as string | undefined,
      });
      void this.stop(false);
      return;
    }
    if (role === 'primary') this.primaryDown(slot, wasReady);
    else this.nextDown();
  }

  private primaryDown(slot: Slot, wasReady: boolean): void {
    this.primary = undefined;
    if (slot.liveSince !== undefined && this.now() - slot.liveSince >= this.stableMs) this.retry = 0;
    this.clearRollover();
    const promoted = this.next;
    if (promoted) {
      // the rollover link takes over immediately; it has been receiving audio since the rollover began
      this.clearOverlap();
      this.next = undefined;
      promoted.role = 'primary';
      this.primary = promoted;
      this.flushBuffered(promoted);
      if (promoted.ready) {
        this.scheduleRolloverFor(promoted);
      } else {
        this.resumeSample = promoted.replayFrom;
        this.setPhase('reconnecting');
      }
      return;
    }
    if (wasReady) this.resumeSample = slot.sentEnd;
    this.scheduleReconnect();
  }

  private nextDown(): void {
    this.next = undefined;
    this.clearOverlap();
    // while an old link is being flushed, `promote` notices the missing successor; otherwise try again later
    if (!this.retiring && this.primary) {
      this.scheduleRollover(backoffDelay(this.rolloverFailures++, this.backoff, this.random));
    }
  }

  private scheduleReconnect(): void {
    this.setPhase('reconnecting');
    const delay = backoffDelay(this.retry, this.backoff, this.random);
    this.retry++;
    this.reconnectTimer = this.setT(() => {
      this.reconnectTimer = undefined;
      void this.connectPrimary();
    }, delay);
  }

  // ───────────────────────── rollover ─────────────────────────

  /** Rollover is due `maxSessionMs − overlap` after the link became live. */
  private scheduleRolloverFor(slot: Slot): void {
    if (this.maxSessionMs === undefined) return;
    const age = slot.liveSince === undefined ? 0 : this.now() - slot.liveSince;
    this.scheduleRollover(this.maxSessionMs - this.overlapMs - age);
  }

  private scheduleRollover(delayMs: number): void {
    this.clearRollover();
    this.rolloverTimer = this.setT(() => {
      this.rolloverTimer = undefined;
      this.beginRollover();
    }, Math.max(0, delayMs));
  }

  private beginRollover(): void {
    if (this.finished || !this.primary?.ready || this.next || this.retiring) return;
    this.oldFinals = [];
    const slot = this.newSlot('next', this.replay.endSample, this.rolloverFailures);
    this.next = slot;
    void this.connect(slot);
  }

  private endOverlap(): void {
    const old = this.primary;
    const next = this.next;
    if (this.finished || !old || !next) return;
    // stop feeding the old link and let it flush its finals through
    old.role = 'retiring';
    this.primary = undefined;
    this.retiring = old;
    void this.closeLink(old.link!, old).then(() => {
      if (this.finished) return;
      this.retiring = undefined;
      old.role = 'dead';
      this.promote(old);
    });
  }

  private promote(old: Slot): void {
    const next = this.next;
    if (!next) {
      // the successor died while the old link was flushing
      this.oldFinals = [];
      this.resumeSample = old.sentEnd;
      this.scheduleReconnect();
      return;
    }
    this.next = undefined;
    next.role = 'primary';
    this.primary = next;
    this.retry = 0;
    this.rolloverFailures = 0;
    this.flushBuffered(next);
    this.scheduleRolloverFor(next);
  }

  private flushBuffered(slot: Slot): void {
    const earlier = this.oldFinals;
    this.oldFinals = [];
    const buffered = slot.buffered;
    slot.buffered = [];
    for (const ev of buffered) if (!isDuplicateFinal(ev.text, earlier)) this.channel.push(ev);
  }

  private clearRollover(): void {
    if (this.rolloverTimer !== undefined) this.clearT(this.rolloverTimer);
    this.rolloverTimer = undefined;
  }

  private clearOverlap(): void {
    if (this.overlapTimer !== undefined) this.clearT(this.overlapTimer);
    this.overlapTimer = undefined;
  }

  // ───────────────────────── teardown ─────────────────────────

  /** Idempotent per slot; resolves when the link has closed or `closeTimeoutMs` passed. */
  private closeLink(link: Link, slot?: Slot): Promise<void> {
    const run = async (): Promise<void> => {
      let timer: unknown;
      const timeout = new Promise<void>((resolve) => {
        timer = this.setT(resolve, this.closeTimeoutMs);
      });
      try {
        await Promise.race([(async () => link.close())().catch(() => undefined), timeout]);
      } finally {
        this.clearT(timer);
      }
    };
    if (!slot) return run();
    slot.closing ??= run();
    return slot.closing;
  }

  private async teardown(flush: boolean): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.opts.signal.removeEventListener('abort', this.onAbort);
    if (this.reconnectTimer !== undefined) this.clearT(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.clearRollover();
    this.clearOverlap();

    const slots = [this.primary, this.next, this.retiring].filter((s): s is Slot => !!s && s.role !== 'dead');
    const closing: Promise<void>[] = [];
    for (const slot of slots) {
      const keepEvents = flush && (slot.role === 'primary' || slot.role === 'retiring');
      const link = slot.link;
      slot.ready = false;
      slot.role = keepEvents ? 'retiring' : 'dead';
      if (link) closing.push(this.closeLink(link, slot));
    }
    this.primary = this.next = this.retiring = undefined;
    try {
      await Promise.all(closing);
    } finally {
      for (const slot of slots) slot.role = 'dead';
      this.phase = 'closed';
      this.channel.push({ type: 'status', state: 'closed' });
      this.channel.close();
    }
  }
}

export function createResilientSession(opts: ResilientOptions): SttSession {
  const session = new ResilientSession(opts);
  session.start();
  return session;
}
