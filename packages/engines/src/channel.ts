/**
 * Unbounded single-consumer async queue used to build `SttSession.events`.
 *
 * - `push` never blocks; items are buffered until the consumer pulls them.
 * - `close()` ends the stream after the buffer has been drained; `close(error)` makes the consumer's pending
 *   (or next, once the buffer is drained) `next()` reject with `error`, exactly once.
 * - Breaking out of a `for await` loop (iterator `return()`) closes the channel and drops the buffer.
 */
export class AsyncChannel<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private head = 0;
  private waiter: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void } | undefined;
  private isClosed = false;
  private error: { value: unknown } | undefined;
  private iterating = false;

  get closed(): boolean {
    return this.isClosed;
  }

  /** Items buffered and not yet consumed. */
  get size(): number {
    return this.queue.length - this.head;
  }

  /** Returns false (and drops the value) if the channel is already closed. */
  push(value: T): boolean {
    if (this.isClosed) return false;
    const w = this.waiter;
    if (w) {
      this.waiter = undefined;
      w.resolve({ value, done: false });
    } else {
      this.queue.push(value);
    }
    return true;
  }

  close(error?: unknown): void {
    if (this.isClosed) return;
    this.isClosed = true;
    if (error !== undefined) this.error = { value: error };
    const w = this.waiter;
    if (w) {
      this.waiter = undefined;
      const e = this.takeError();
      if (e) w.reject(e.value);
      else w.resolve({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.iterating) throw new Error('AsyncChannel supports a single consumer');
    this.iterating = true;
    return {
      next: () => this.next(),
      return: () => {
        this.close();
        this.queue = [];
        this.head = 0;
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  private takeError(): { value: unknown } | undefined {
    const e = this.error;
    this.error = undefined;
    return e;
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.head < this.queue.length) {
      const value = this.queue[this.head++] as T;
      if (this.head === this.queue.length) {
        this.queue = [];
        this.head = 0;
      } else if (this.head >= 1024 && this.head * 2 >= this.queue.length) {
        this.queue = this.queue.slice(this.head);
        this.head = 0;
      }
      return Promise.resolve({ value, done: false });
    }
    if (this.isClosed) {
      const e = this.takeError();
      return e ? Promise.reject(e.value) : Promise.resolve({ value: undefined, done: true });
    }
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }
}
