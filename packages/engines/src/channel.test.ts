import { describe, expect, test } from 'bun:test';
import { AsyncChannel } from './channel';

describe('AsyncChannel', () => {
  test('buffers pushes made before the consumer starts and ends after close', async () => {
    const ch = new AsyncChannel<number>();
    ch.push(1);
    ch.push(2);
    ch.close();
    const out: number[] = [];
    for await (const v of ch) out.push(v);
    expect(out).toEqual([1, 2]);
  });

  test('a waiting consumer is woken by push and by close', async () => {
    const ch = new AsyncChannel<string>();
    const it = ch[Symbol.asyncIterator]();
    const first = it.next();
    ch.push('a');
    expect(await first).toEqual({ value: 'a', done: false });
    const second = it.next();
    ch.close();
    expect((await second).done).toBe(true);
  });

  test('close(error) rejects once after the buffer is drained', async () => {
    const ch = new AsyncChannel<number>();
    ch.push(1);
    ch.close(new Error('boom'));
    const it = ch[Symbol.asyncIterator]();
    expect(await it.next()).toEqual({ value: 1, done: false });
    await expect(it.next()).rejects.toThrow('boom');
    expect((await it.next()).done).toBe(true);
  });

  test('close(error) rejects a pending next()', async () => {
    const ch = new AsyncChannel<number>();
    const pending = ch[Symbol.asyncIterator]().next();
    ch.close(new Error('late'));
    await expect(pending).rejects.toThrow('late');
  });

  test('push after close is dropped; breaking out of the loop closes the channel', async () => {
    const ch = new AsyncChannel<number>();
    ch.push(1);
    ch.push(2);
    for await (const v of ch) {
      expect(v).toBe(1);
      break;
    }
    expect(ch.closed).toBe(true);
    expect(ch.push(3)).toBe(false);
    expect(ch.size).toBe(0);
  });

  test('only one consumer is allowed and a large backlog drains in order', async () => {
    const ch = new AsyncChannel<number>();
    for (let i = 0; i < 5000; i++) ch.push(i);
    ch.close();
    expect(() => {
      ch[Symbol.asyncIterator]();
      ch[Symbol.asyncIterator]();
    }).toThrow();
    const ch2 = new AsyncChannel<number>();
    for (let i = 0; i < 5000; i++) ch2.push(i);
    ch2.close();
    let expected = 0;
    for await (const v of ch2) expect(v).toBe(expected++);
    expect(expected).toBe(5000);
  });
});
