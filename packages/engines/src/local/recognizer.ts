/**
 * Main-thread side of the worker: one `PackRunner` per (pack, device) variant, shared by every caption session
 * (guests and tab audio each open a session, but the model is loaded once). Runners are reference counted and
 * terminate their worker when the last session releases them.
 */
import type { Word } from '@dc/core';
import { SttError } from '../errors';
import { variantId, type VariantRef } from './manifest';
import type { WorkerRequest, WorkerResponse, WordChunk } from './protocol';

/** `chunks` are word-level, with times in seconds relative to the start of the decoded audio */
export type DecodeResult = { text: string; chunks?: WordChunk[]; decodeMs: number };

export type LoadInfo = { device: VariantRef['device']; loadMs: number; threads: number };

export interface PackRunner {
  readonly variant: VariantRef;
  /** resolves once the model is loaded; rejects with `SttError` */
  readonly ready: Promise<LoadInfo>;
  /** decodes running or waiting for the worker */
  readonly pending: number;
  /** `audio` is 16 kHz mono; the buffer is transferred, don't reuse it */
  transcribe(audio: Float32Array, language: string, words: boolean): Promise<DecodeResult>;
  release(): void;
}

export type WorkerLike = {
  postMessage(msg: WorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
};

export type WorkerFactory = () => WorkerLike;

export const WORKER_FILE = 'workers/whisper-local.worker.js';

export const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL(WORKER_FILE, document.baseURI), { type: 'module', name: 'whisper-local' }) as unknown as WorkerLike;

const ERROR_MESSAGES: Record<string, string> = {
  'not-installed': 'The on-device model files are not downloaded.',
  'no-webgpu': 'WebGPU is not available on this device.',
  'load-failed': 'The on-device model could not be loaded.',
  'decode-failed': 'The on-device model failed while transcribing.',
};

/** Words from word-level chunks, relative to the start of the decoded audio, shifted to `offsetMs`. */
export function chunksToWords(chunks: WordChunk[] | undefined, offsetMs: number): Word[] | undefined {
  if (!chunks?.length) return undefined;
  const words = chunks
    .map((c) => ({ text: c.text.trim(), t0: Math.round(offsetMs + c.t0 * 1000), t1: Math.round(offsetMs + c.t1 * 1000) }))
    .filter((w) => w.text !== '');
  return words.length ? words : undefined;
}

class WorkerRunner implements PackRunner {
  readonly ready: Promise<LoadInfo>;
  private worker: WorkerLike | undefined;
  private seq = 0;
  private readonly waiting = new Map<number, { resolve: (m: WorkerResponse) => void; reject: (e: unknown) => void }>();
  private inFlight = 0;
  private refs = 1;

  constructor(
    readonly variant: VariantRef,
    private readonly make: WorkerFactory,
    private readonly threads: number,
    private readonly onDisposed: () => void,
  ) {
    this.ready = this.start();
    // an unhandled rejection here would be reported twice: callers await `ready`
    this.ready.catch(() => undefined);
  }

  get pending(): number {
    return this.inFlight;
  }

  private call(req: WorkerRequest, transfer?: Transferable[]): Promise<WorkerResponse> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new SttError('closed', 'The on-device recognizer was closed', { fatal: true }));
    return new Promise((resolve, reject) => {
      if ('id' in req) this.waiting.set(req.id, { resolve, reject });
      worker.postMessage(req, transfer);
    });
  }

  private async start(): Promise<LoadInfo> {
    const worker = this.make();
    this.worker = worker;
    worker.onmessage = (ev) => {
      const w = this.waiting.get(ev.data.id);
      if (!w) return;
      this.waiting.delete(ev.data.id);
      w.resolve(ev.data);
    };
    worker.onerror = (ev) => {
      const err = new SttError('worker-crashed', ev.message || 'The on-device recognizer crashed', { fatal: true });
      for (const w of this.waiting.values()) w.reject(err);
      this.waiting.clear();
    };
    const res = await this.call({ type: 'load', id: ++this.seq, pack: this.variant.pack, device: this.variant.device, threads: this.threads });
    if (res.type === 'error') {
      this.terminate();
      throw new SttError(res.code === 'not-installed' ? 'model-not-downloaded' : res.code === 'no-webgpu' ? 'no-webgpu' : 'model-load-failed', `${ERROR_MESSAGES[res.code] ?? res.message} (${res.message})`, { fatal: true });
    }
    if (res.type !== 'loaded') throw new Error(`unexpected worker reply ${res.type}`);
    return { device: res.device, loadMs: res.loadMs, threads: res.threads };
  }

  async transcribe(audio: Float32Array, language: string, words: boolean): Promise<DecodeResult> {
    await this.ready;
    this.inFlight++;
    try {
      const res = await this.call({ type: 'transcribe', id: ++this.seq, audio, language, words }, [audio.buffer]);
      if (res.type === 'error') throw new SttError('decode-failed', res.message);
      if (res.type !== 'result') throw new Error(`unexpected worker reply ${res.type}`);
      return { text: res.text, chunks: res.chunks, decodeMs: res.decodeMs };
    } finally {
      this.inFlight--;
    }
  }

  retain(): void {
    this.refs++;
  }

  release(): void {
    if (--this.refs > 0) return;
    this.terminate();
    this.onDisposed();
  }

  private terminate(): void {
    const w = this.worker;
    this.worker = undefined;
    if (!w) return;
    w.postMessage({ type: 'dispose' });
    w.terminate();
    const err = new SttError('closed', 'The on-device recognizer was closed', { fatal: true });
    for (const p of this.waiting.values()) p.reject(err);
    this.waiting.clear();
  }
}

const runners = new Map<string, WorkerRunner>();

/**
 * Shared runner for a variant (loads the model on first use). Every `acquireRunner` must be paired with `release()`.
 */
export function acquireRunner(variant: VariantRef, opts: { threads: number; factory?: WorkerFactory }): PackRunner {
  const id = variantId(variant);
  const existing = runners.get(id);
  if (existing) {
    existing.retain();
    return existing;
  }
  const runner = new WorkerRunner(variant, opts.factory ?? defaultWorkerFactory, opts.threads, () => runners.delete(id));
  runners.set(id, runner);
  return runner;
}
