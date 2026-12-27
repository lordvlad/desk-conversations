/** Test doubles shared by the cloud-engine suites (not exported from the package). */
import type { AudioSourceHandle } from '@dc/audio';
import type { Credential } from '@dc/core';
import { collect } from '../testing';
import type { OpenOptions, SttEngine, SttEvent, SttSession } from '../types';

/** Emits 20 ms frames of a 440 Hz-ish tone on demand, like the real audio bus (one reused buffer). */
export class FakeSource {
  private readonly consumers = new Set<(frame: Float32Array, start: number) => void>();
  cursor = 0;
  subscribe = (cb: (frame: Float32Array, start: number) => void): (() => void) => {
    this.consumers.add(cb);
    return () => this.consumers.delete(cb);
  };
  feed(ms: number): void {
    const frame = new Float32Array(320);
    for (let n = 0; n < ms / 20; n++) {
      for (let i = 0; i < 320; i++) frame[i] = 0.5 * Math.sin(((this.cursor + i) / 16) * 0.4);
      for (const c of [...this.consumers]) c(frame, this.cursor);
      this.cursor += 320;
    }
  }
  asHandle(): AudioSourceHandle {
    return this as unknown as AudioSourceHandle;
  }
}

export async function until(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

export function openEngine(
  engine: SttEngine,
  source: FakeSource,
  extra: Partial<OpenOptions> & { credentials: Credential },
): Promise<{ session: SttSession; events: SttEvent[]; abort: AbortController; done: Promise<void> }> {
  const abort = new AbortController();
  return engine
    .open({ source: source.asHandle(), language: 'en-US', signal: abort.signal, ...extra })
    .then((session) => {
      const { items, done } = collect(session.events);
      return { session, events: items, abort, done };
    });
}

export function pcmSamples(bytes: ArrayBuffer | Uint8Array): Int16Array {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
}
