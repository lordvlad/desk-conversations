import { describe, expect, test } from 'bun:test';
import { Deframer, frameMessage } from './framing';

describe('data channel framing', () => {
  const ids = () => {
    let n = 0;
    return () => `m${n++}`;
  };

  test('small messages are a single frame', () => {
    const f = frameMessage('{"t":"ping"}', ids());
    expect(f).toHaveLength(1);
    expect(new Deframer().push(f[0]!)).toBe('{"t":"ping"}');
  });

  test('large messages are chunked and reassembled, also out of order and interleaved', () => {
    const next = ids();
    const a = JSON.stringify({ text: 'ä'.repeat(25_000), n: 1 });
    const b = JSON.stringify({ text: 'x'.repeat(9_000), n: 2 });
    const fa = frameMessage(a, next, 8000);
    const fb = frameMessage(b, next, 8000);
    expect(fa.length).toBe(Math.ceil(a.length / 8000));
    const d = new Deframer();
    const out: string[] = [];
    const mixed = [...fa.slice().reverse(), ...fb];
    for (const f of mixed) {
      const r = d.push(f);
      if (r !== undefined) out.push(r);
    }
    expect(out.sort()).toEqual([a, b].sort());
  });

  test('duplicate chunks do not complete a message early; junk is ignored', () => {
    const d = new Deframer();
    const f = frameMessage('z'.repeat(20), ids(), 8);
    expect(d.push(f[0]!)).toBeUndefined();
    expect(d.push(f[0]!)).toBeUndefined();
    expect(d.push('1bad')).toBeUndefined();
    expect(d.push('2x')).toBeUndefined();
    expect(d.push(f[1]!)).toBeUndefined();
    expect(d.push(f[2]!)).toBe('z'.repeat(20));
  });

  test('keeps at most maxPartial incomplete messages', () => {
    const d = new Deframer(2);
    const next = ids();
    const parts = [0, 1, 2].map(() => frameMessage('q'.repeat(20), next, 10));
    for (const p of parts) d.push(p[0]!);
    // the oldest partial (parts[0]) was evicted: finishing it never completes
    expect(d.push(parts[0]![1]!)).toBeUndefined();
    expect(d.push(parts[2]![1]!)).toBe('q'.repeat(20));
  });
});
