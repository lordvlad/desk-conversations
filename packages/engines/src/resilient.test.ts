import { describe, expect, test } from 'bun:test';
import { SttError } from './errors';
import {
  backoffDelay,
  createResilientSession,
  isDuplicateFinal,
  normalizeTokens,
  type ConnectContext,
  type Link,
  type LinkHandlers,
  type ResilientOptions,
} from './resilient';
import { collect, FakeClock, flush, statuses } from './testing';
import type { SttEvent } from './types';

const SR = 16000;

class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void): (() => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  get subscribers(): number {
    return this.consumers.size;
  }
  /** emits 20 ms frames whose samples equal their absolute index; reuses ONE buffer like the real bus */
  feed(ms: number): void {
    const frame = new Float32Array(320);
    for (let n = 0; n < ms / 20; n++) {
      for (let i = 0; i < 320; i++) frame[i] = this.cursor + i;
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
}

class FakeLink implements Link {
  readonly chunks: Float32Array[] = [];
  closeCalls = 0;
  sendError: Error | undefined;
  /** if set, close() resolves only after this promise */
  closeGate: Promise<void> | undefined;
  onClose: (() => void) | undefined;
  send(pcm: Float32Array): void {
    if (this.sendError) throw this.sendError;
    this.chunks.push(pcm.slice());
  }
  async close(): Promise<void> {
    this.closeCalls++;
    this.onClose?.();
    await this.closeGate;
  }
  get samples(): number[] {
    return this.chunks.flatMap((c) => Array.from(c));
  }
  /** asserts the received audio is one contiguous ramp and returns [first, last+1) */
  range(): [number, number] {
    const s = this.samples;
    for (let i = 1; i < s.length; i++) expect(s[i]).toBe(s[i - 1]! + 1);
    return [s[0]!, s[s.length - 1]! + 1];
  }
}

type Conn = { handlers: LinkHandlers; ctx: ConnectContext; link?: FakeLink };

function harness(over: Partial<ResilientOptions> = {}, script: (Error | 'ok')[] = []) {
  const clock = new FakeClock();
  const source = new FakeSource();
  const abort = new AbortController();
  const conns: Conn[] = [];
  const onLink: ((c: Conn) => void)[] = [];
  const session = createResilientSession({
    source,
    signal: abort.signal,
    backoff: { jitter: 0 },
    now: clock.now,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
    async connect(handlers, ctx) {
      const conn: Conn = { handlers, ctx };
      conns.push(conn);
      const step = script.shift() ?? 'ok';
      if (step !== 'ok') throw step;
      conn.link = new FakeLink();
      onLink.forEach((f) => f(conn));
      return conn.link;
    },
    ...over,
  });
  const out = collect(session.events);
  return { clock, source, abort, conns, session, out, onLink };
}

const final = (segKey: string, text: string): SttEvent => ({ type: 'final', segKey, text });
const interim = (segKey: string, text: string): SttEvent => ({ type: 'interim', segKey, text });

describe('live path', () => {
  test('connecting → live, forwards events with generation-namespaced segKeys, sends live frames', async () => {
    const h = harness();
    await flush();
    expect(statuses(h.out.items)).toEqual(['connecting', 'live']);
    h.source.feed(100);
    h.conns[0]!.handlers.emit(interim('s1', 'hel'));
    h.conns[0]!.handlers.emit(final('s1', 'hello'));
    h.conns[0]!.handlers.emit({ type: 'status', state: 'closed' }); // link status is ignored
    const link = h.conns[0]!.link!;
    expect(link.range()).toEqual([0, 1600]);
    await flush();
    const got: SttEvent[] = h.out.items.filter((e) => e.type !== 'status');
    expect(got).toEqual([interim('g0:s1', 'hel'), final('g0:s1', 'hello')]);
    await h.session.close();
    await h.out.done;
    expect(statuses(h.out.items)).toEqual(['connecting', 'live', 'closed']);
  });

  test('audio captured while connecting is replayed first, without gaps or duplicates', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({
      async connect(handlers, ctx) {
        await gate;
        const link = new FakeLink();
        h.conns.push({ handlers, ctx, link });
        return link;
      },
    });
    h.source.feed(200);
    release();
    await flush();
    h.source.feed(100);
    expect(h.conns[0]!.link!.range()).toEqual([0, 4800]);
    await h.session.close();
  });

  test('close flushes finals emitted by the closing link, then ends the stream; later frames are ignored', async () => {
    const h = harness();
    await flush();
    const conn = h.conns[0]!;
    conn.link!.onClose = () => conn.handlers.emit(final('last', 'flushed'));
    await h.session.close();
    await h.out.done;
    expect(h.out.items.at(-2)).toEqual(final('g0:last', 'flushed'));
    expect(statuses(h.out.items).at(-1)).toBe('closed');
    expect(h.source.subscribers).toBe(0);
    const before = conn.link!.samples.length;
    h.source.feed(100);
    expect(conn.link!.samples.length).toBe(before);
    expect(h.clock.pending).toBe(0);
    await h.session.close(); // idempotent
  });
});

describe('reconnect', () => {
  test('non-fatal close → reconnecting, backoff, replay of the missed audio, then live', async () => {
    const h = harness();
    await flush();
    h.source.feed(200); // link 0 receives 0..3200
    h.conns[0]!.handlers.closed();
    await flush();
    expect(statuses(h.out.items)).toEqual(['connecting', 'live', 'reconnecting']);
    expect(h.conns[0]!.link!.closeCalls).toBe(1);
    h.source.feed(300); // captured during the outage: 3200..8000
    expect(h.clock.pendingDelays).toEqual([500]);
    await h.clock.advance(500);
    expect(h.conns).toHaveLength(2);
    expect(h.conns[1]!.ctx).toEqual({ attempt: 1, generation: 1 });
    h.source.feed(100); // live: 8000..9600
    const link1 = h.conns[1]!.link!;
    expect(link1.range()).toEqual([3200, 9600]);
    expect(statuses(h.out.items)).toEqual(['connecting', 'live', 'reconnecting', 'live']);
    h.conns[1]!.handlers.emit(final('s1', 'again'));
    await flush();
    expect(h.out.items.at(-1)).toEqual(final('g1:s1', 'again'));
    await h.session.close();
    expect(h.clock.pending).toBe(0);
  });

  test('replay is bounded to the last 10 s (oldest audio dropped)', async () => {
    const h = harness();
    await flush();
    h.source.feed(100);
    h.conns[0]!.handlers.closed();
    h.source.feed(15_000);
    await h.clock.advance(500);
    const [from, to] = h.conns[1]!.link!.range();
    expect(to).toBe(h.source.cursor);
    expect(to - from).toBe(10 * SR);
    await h.session.close();
  });

  test('replay is delivered in chunks of at most 100 ms', async () => {
    const h = harness();
    await flush();
    h.conns[0]!.handlers.closed();
    h.source.feed(1000);
    await h.clock.advance(500);
    const chunks = h.conns[1]!.link!.chunks;
    expect(chunks.length).toBe(10);
    expect(Math.max(...chunks.map((c) => c.length))).toBe(1600);
    await h.session.close();
  });

  test('backoff grows exponentially up to the cap while connects keep failing', async () => {
    const failures = Array.from({ length: 8 }, () => new Error('down'));
    const h = harness({ backoff: { jitter: 0, initialMs: 500, maxMs: 4000, factor: 2 } }, failures);
    await flush();
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      delays.push(h.clock.pendingDelays[0]!);
      await h.clock.advance(h.clock.pendingDelays[0]!);
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 4000, 4000, 4000, 4000]);
    expect(h.conns.map((c) => c.ctx.attempt)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(h.conns).toHaveLength(9);
    expect(h.conns[8]!.link).toBeDefined();
    expect(statuses(h.out.items)).toEqual(['connecting', 'reconnecting', 'live']);
    await h.session.close();
  });

  test('jitter stays within ±jitter and never above maxMs; the retry counter resets after a stable link', async () => {
    expect(backoffDelay(0, { initialMs: 500, maxMs: 15000, factor: 2, jitter: 0.2 }, () => 0)).toBe(400);
    expect(backoffDelay(0, { initialMs: 500, maxMs: 15000, factor: 2, jitter: 0.2 }, () => 1)).toBe(600);
    expect(backoffDelay(10, { initialMs: 500, maxMs: 15000, factor: 2, jitter: 0.2 }, () => 1)).toBe(15000);

    const h = harness({ stableMs: 5000 }, [new Error('x'), new Error('x')]);
    await h.clock.advance(500);
    await h.clock.advance(1000);
    expect(h.conns[2]!.ctx.attempt).toBe(2);
    await h.clock.advance(6000); // stable
    h.conns[2]!.handlers.closed();
    await flush();
    expect(h.clock.pendingDelays).toEqual([500]);
    await h.clock.advance(500);
    expect(h.conns[3]!.ctx.attempt).toBe(1);
    await h.session.close();
  });

  test('an unstable link does not reset the backoff', async () => {
    const h = harness({ stableMs: 5000 });
    await flush();
    h.conns[0]!.handlers.closed();
    await h.clock.advance(500);
    await h.clock.advance(1000); // link 1 lives 1 s only
    h.conns[1]!.handlers.closed();
    await flush();
    expect(h.clock.pendingDelays).toEqual([1000]);
    await h.session.close();
  });

  test('send() throwing triggers a reconnect', async () => {
    const h = harness();
    await flush();
    h.conns[0]!.link!.sendError = new Error('socket closed');
    h.source.feed(20);
    await flush();
    expect(statuses(h.out.items).at(-1)).toBe('reconnecting');
    await h.clock.advance(500);
    expect(h.conns).toHaveLength(2);
    await h.session.close();
  });

  test('close() while waiting to reconnect cancels the timer', async () => {
    const h = harness();
    await flush();
    h.conns[0]!.handlers.closed();
    await flush();
    expect(h.clock.pending).toBe(1);
    await h.session.close();
    expect(h.clock.pending).toBe(0);
    await h.clock.advance(60_000);
    expect(h.conns).toHaveLength(1);
  });

  test('a link that connects after the session closed is closed immediately', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const late = new FakeLink();
    const h = harness({ connect: async () => (await gate, late) });
    await h.session.close();
    release();
    await flush();
    expect(late.closeCalls).toBe(1);
    expect(h.clock.pending).toBe(0);
  });
});

describe('fatal errors', () => {
  test('closed({fatal}) emits error(fatal) then closed and stops everything', async () => {
    const h = harness();
    await flush();
    const err = Object.assign(new Error('invalid key'), { code: 'auth' });
    h.conns[0]!.handlers.closed({ fatal: true, error: err });
    await h.out.done;
    expect(h.out.items.slice(-2)).toEqual([
      { type: 'error', fatal: true, message: 'invalid key', code: 'auth' },
      { type: 'status', state: 'closed' },
    ]);
    expect(h.source.subscribers).toBe(0);
    await flush();
    expect(h.clock.pending).toBe(0);
    expect(h.conns[0]!.link!.closeCalls).toBe(1);
    expect(h.conns).toHaveLength(1);
  });

  test('connect() rejecting with a fatal SttError is not retried', async () => {
    const h = harness({}, [new SttError('bad-key', 'rejected', { fatal: true })]);
    await h.out.done;
    expect(h.out.items).toEqual([
      { type: 'status', state: 'connecting' },
      { type: 'error', fatal: true, message: 'rejected', code: 'bad-key' },
      { type: 'status', state: 'closed' },
    ]);
    expect(h.conns).toHaveLength(1);
    expect(h.clock.pending).toBe(0);
  });

  test('a fatal error event from the link is treated like a fatal close; non-fatal errors are forwarded', async () => {
    const h = harness();
    await flush();
    h.conns[0]!.handlers.emit({ type: 'error', fatal: false, message: 'hiccup' });
    h.conns[0]!.handlers.emit({ type: 'error', fatal: true, message: 'quota', code: 'quota' });
    await h.out.done;
    expect(h.out.items.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', fatal: false, message: 'hiccup' },
      { type: 'error', fatal: true, message: 'quota', code: 'quota' },
    ]);
    expect(statuses(h.out.items).at(-1)).toBe('closed');
  });
});

describe('abort', () => {
  test('signal.abort tears everything down deterministically', async () => {
    const h = harness();
    await flush();
    h.source.feed(100);
    h.abort.abort();
    await h.out.done;
    expect(statuses(h.out.items)).toEqual(['connecting', 'live', 'closed']);
    expect(h.conns[0]!.link!.closeCalls).toBe(1);
    expect(h.source.subscribers).toBe(0);
    expect(h.clock.pending).toBe(0);
  });

  test('an already aborted signal never connects', async () => {
    const abort = new AbortController();
    abort.abort();
    const clock = new FakeClock();
    let connects = 0;
    const source = new FakeSource();
    const session = createResilientSession({
      source,
      signal: abort.signal,
      setTimeoutFn: clock.setTimeout,
      clearTimeoutFn: clock.clearTimeout,
      connect: async () => {
        connects++;
        return new FakeLink();
      },
    });
    const out = collect(session.events);
    await out.done;
    expect(connects).toBe(0);
    expect(statuses(out.items)).toEqual(['connecting', 'closed']);
    expect(source.subscribers).toBe(0);
  });

  test('a link whose close() hangs cannot block close() beyond closeTimeoutMs', async () => {
    const h = harness({ closeTimeoutMs: 3000 });
    await flush();
    h.conns[0]!.link!.closeGate = new Promise(() => {});
    let closed = false;
    const p = h.session.close().then(() => (closed = true));
    await h.clock.advance(2999);
    expect(closed).toBe(false);
    await h.clock.advance(1);
    await p;
    expect(closed).toBe(true);
    expect(h.clock.pending).toBe(0);
  });
});

describe('rollover', () => {
  const rolloverHarness = () => {
    const h = harness({ maxSessionMinutes: 1, rolloverOverlapMs: 2000 });
    return h;
  };

  test('opens a second link overlap-before the limit, dedupes finals, flushes the old link, promotes the new one', async () => {
    const h = rolloverHarness();
    await flush();
    h.source.feed(1000); // 0..16000
    const old = h.conns[0]!;
    old.handlers.emit(final('s0', 'before the rollover'));
    await h.clock.advance(57_999);
    expect(h.conns).toHaveLength(1);
    await h.clock.advance(1); // 58 s: rollover begins
    expect(h.conns).toHaveLength(2);
    const next = h.conns[1]!;
    expect(next.ctx.generation).toBe(1);
    expect(statuses(h.out.items)).toEqual(['connecting', 'live']); // no status churn

    // overlap: both links hear the same audio
    h.source.feed(500);
    expect(old.link!.range()[1]).toBe(h.source.cursor);
    expect(next.link!.range()).toEqual([16000, h.source.cursor]);

    // the old link delivers finals; the new one produces interims (suppressed) and finals (buffered)
    old.handlers.emit(interim('s1', 'the quick brown'));
    old.handlers.emit(final('s1', 'The quick brown fox.'));
    next.handlers.emit(interim('s1', 'the quick'));
    next.handlers.emit(final('s1', 'the quick brown fox'));
    next.handlers.emit(final('s2', 'jumps over'));
    await flush();
    const visible = h.out.items.filter((e) => e.type !== 'status').map((e) => `${e.type}:${'segKey' in e ? e.segKey : ''}`);
    expect(visible).toEqual(['final:g0:s0', 'interim:g0:s1', 'final:g0:s1']);

    // the old link flushes one more final while closing
    old.link!.onClose = () => old.handlers.emit(final('s3', 'and so on'));
    await h.clock.advance(2000);
    expect(old.link!.closeCalls).toBe(1);
    // promoted: buffered duplicates dropped, unique final delivered, from now on events flow directly
    const finals = h.out.items.filter((e) => e.type === 'final').map((e) => (e as { segKey: string; text: string }).segKey + '=' + (e as { text: string }).text);
    expect(finals).toEqual([
      'g0:s0=before the rollover',
      'g0:s1=The quick brown fox.',
      'g0:s3=and so on',
      'g1:s2=jumps over',
    ]);
    next.handlers.emit(interim('s5', 'live again'));
    await flush();
    expect(h.out.items.at(-1)).toEqual(interim('g1:s5', 'live again'));
    // the old link no longer receives audio, the new one keeps getting it
    const oldEnd = old.link!.range()[1];
    h.source.feed(100);
    expect(old.link!.range()[1]).toBe(oldEnd);
    expect(next.link!.range()[1]).toBe(h.source.cursor);
    expect(statuses(h.out.items)).toEqual(['connecting', 'live']);

    // a later event from the replaced link is ignored
    old.handlers.emit(final('zombie', 'ghost'));
    await flush();
    expect(h.out.items.some((e) => e.type === 'final' && e.text === 'ghost')).toBe(false);

    // the next rollover is scheduled again from the new link
    await h.clock.advance(60_000);
    expect(h.conns).toHaveLength(3);
    await h.session.close();
    expect(h.clock.pending).toBe(0);
  });

  test('segKeys of the two generations never collide even when the provider reuses its keys', async () => {
    const h = rolloverHarness();
    await flush();
    await h.clock.advance(58_000);
    const [a, b] = h.conns;
    h.source.feed(100);
    a!.handlers.emit(final('seg-1', 'completely different words here'));
    b!.handlers.emit(final('seg-1', 'unrelated text appears'));
    await h.clock.advance(2000);
    const keys = h.out.items.filter((e) => e.type === 'final').map((e) => (e as { segKey: string }).segKey);
    expect(keys).toEqual(['g0:seg-1', 'g1:seg-1']);
    await h.session.close();
  });

  test('a failing rollover connect keeps the old link and retries with backoff', async () => {
    const h = harness({ maxSessionMinutes: 1 }, ['ok', new Error('503')]);
    await flush();
    await h.clock.advance(58_000);
    expect(h.conns).toHaveLength(2);
    expect(h.conns[1]!.link).toBeUndefined();
    expect(statuses(h.out.items)).toEqual(['connecting', 'live']);
    expect(h.clock.pendingDelays).toEqual([500]);
    await h.clock.advance(500);
    expect(h.conns).toHaveLength(3);
    expect(h.conns[2]!.ctx.attempt).toBe(1);
    await h.clock.advance(2000);
    expect(h.conns[0]!.link!.closeCalls).toBe(1);
    h.conns[2]!.handlers.emit(interim('x', 'now primary'));
    await flush();
    expect(h.out.items.at(-1)).toEqual(interim('g2:x', 'now primary'));
    await h.session.close();
  });

  test('if the old link dies during the overlap the ready successor takes over without a reconnect', async () => {
    const h = rolloverHarness();
    await flush();
    await h.clock.advance(58_000);
    h.source.feed(100);
    h.conns[1]!.handlers.emit(final('n1', 'buffered from the new link'));
    h.conns[0]!.handlers.closed();
    await flush();
    expect(statuses(h.out.items)).toEqual(['connecting', 'live']);
    expect(h.out.items.at(-1)).toEqual(final('g1:n1', 'buffered from the new link'));
    h.source.feed(100);
    expect(h.conns[1]!.link!.range()[1]).toBe(h.source.cursor);
    await h.session.close();
    expect(h.clock.pending).toBe(0);
  });

  test('if the successor dies while the old link flushes, the session reconnects and replays from the old link\'s end', async () => {
    const h = rolloverHarness();
    await flush();
    await h.clock.advance(58_000);
    h.source.feed(100);
    h.conns[0]!.link!.closeGate = new Promise((r) => setTimeout(r, 5));
    await h.clock.advance(2000); // old link is retiring (close pending on the gate)
    const oldEnd = h.conns[0]!.link!.range()[1];
    h.conns[1]!.handlers.closed();
    h.source.feed(100);
    await new Promise((r) => setTimeout(r, 20));
    await flush();
    expect(statuses(h.out.items).at(-1)).toBe('reconnecting');
    await h.clock.advance(500);
    expect(h.conns).toHaveLength(3);
    expect(h.conns[2]!.link!.range()).toEqual([oldEnd, h.source.cursor]);
    await h.session.close();
  });
});

describe('duplicate detection helpers', () => {
  test('normalizeTokens ignores case, punctuation and spacing', () => {
    expect(normalizeTokens('  Hello, WORLD!! 42 ')).toEqual(['hello', 'world', '42']);
    expect(normalizeTokens('…')).toEqual([]);
  });

  test('containment or Jaccard > 0.6 counts as duplicate', () => {
    const earlier = ['The quick brown fox jumps over the lazy dog.'];
    expect(isDuplicateFinal('quick brown fox', earlier)).toBe(true); // contained run
    expect(isDuplicateFinal('The quick brown fox jumped over the lazy dog', earlier)).toBe(true); // jaccard 7/10... > 0.6
    expect(isDuplicateFinal('brown quick', earlier)).toBe(false); // not a contiguous run, low overlap
    expect(isDuplicateFinal('something else entirely', earlier)).toBe(false);
    expect(isDuplicateFinal('anything', [])).toBe(false);
    expect(isDuplicateFinal('...', earlier)).toBe(true); // nothing to show
  });
});
