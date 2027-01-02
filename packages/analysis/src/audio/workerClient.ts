/**
 * Main-thread side of the analysis workers (no ORT import here): request/response clients for the VAD and the
 * embedder worker plus the process-wide runtime that loads the models once and shares both workers between all
 * audio sources.
 */
import { fetchModel } from '@dc/core';
import { VAD_MODEL, loadAnalysisModels, type LoadAnalysisModelsOptions, type LoadedAnalysisModels } from './models';
import type { AnalysisProgress, Embedder, EmbedderChoice, EmbedderVariant, VadStream } from './types';
import type { EmbedderRequest, EmbedderResponse, VadRequest, VadResponse } from './workerProtocol';

/** The subset of `Worker` the clients use (a fake in tests). */
export type WorkerLike = {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', cb: (e: MessageEvent) => void): void;
  addEventListener(type: 'error', cb: (e: ErrorEvent) => void): void;
  terminate(): void;
};

export type AnalysisOptions = {
  /** base URI the `workers/` folder is resolved against (default `document.baseURI`) */
  baseUri?: string;
  /** embedder variant (default `'auto'`; only the first call that starts the runtime decides) */
  embedder?: EmbedderChoice;
  /** model download progress (first call only) */
  onProgress?: (p: AnalysisProgress) => void;
  signal?: AbortSignal;
  /** worker factory (default: module workers from `workers/<file>` under `baseUri`) */
  createWorker?: (file: 'dc-vad.worker.js' | 'dc-embedder.worker.js', baseUri: string) => WorkerLike;
  /** model loader (default {@link loadAnalysisModels}; a seam for tests) */
  loadModels?: (opts: LoadAnalysisModelsOptions) => Promise<LoadedAnalysisModels>;
  /** loader of the VAD model alone (default: Cache API / download; a seam for tests) */
  loadVad?: () => Promise<Uint8Array>;
};

const defaultCreateWorker: NonNullable<AnalysisOptions['createWorker']> = (file, baseUri) =>
  new Worker(new URL(`workers/${file}`, baseUri), { type: 'module', name: file });

function resolveBaseUri(opts?: AnalysisOptions): string {
  const base = opts?.baseUri ?? (typeof document === 'undefined' ? undefined : document.baseURI);
  if (!base) throw new Error('analysis workers need a baseUri (no document in this context)');
  return base;
}

/** The model bytes as a transferable buffer (copied only when the view does not own its whole buffer). */
function transferable(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

type Pending<T> = { resolve(v: T): void; reject(e: Error): void };

/** Shared plumbing: sequence-numbered requests, worker death rejects everything outstanding. */
class Rpc<Res extends { t: string; seq?: number }> {
  private seq = 0;
  private readonly pending = new Map<number, Pending<Res>>();
  private dead: Error | undefined;
  private ready: Pending<Res> | undefined;

  constructor(
    protected readonly worker: WorkerLike,
    private readonly name: string,
  ) {
    worker.addEventListener('message', (e) => this.onMessage(e.data as Res));
    worker.addEventListener('error', (e) => this.fail(new Error(`${name} worker failed: ${e.message || 'unknown error'}`)));
  }

  /** resolves with the first `ready` response after `send` */
  protected init(send: () => void): Promise<Res> {
    const { promise, resolve, reject } = Promise.withResolvers<Res>();
    this.ready = { resolve, reject };
    send();
    return promise;
  }

  protected request(send: (seq: number) => void): Promise<Res> {
    if (this.dead) return Promise.reject(this.dead);
    const seq = ++this.seq;
    const { promise, resolve, reject } = Promise.withResolvers<Res>();
    this.pending.set(seq, { resolve, reject });
    send(seq);
    return promise;
  }

  private onMessage(msg: Res): void {
    if (msg.t === 'ready') {
      this.ready?.resolve(msg);
      this.ready = undefined;
      return;
    }
    if (msg.t === 'error') {
      const text = 'message' in msg && typeof msg.message === 'string' ? msg.message : 'failed';
      const err = new Error(`${this.name}: ${text}`);
      if (msg.seq === undefined) {
        this.ready?.reject(err);
        this.ready = undefined;
        return;
      }
      this.pending.get(msg.seq)?.reject(err);
      this.pending.delete(msg.seq);
      return;
    }
    if (msg.seq !== undefined) {
      this.pending.get(msg.seq)?.resolve(msg);
      this.pending.delete(msg.seq);
    }
  }

  protected fail(error: Error): void {
    this.dead = error;
    this.ready?.reject(error);
    this.ready = undefined;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  terminate(): void {
    this.fail(new Error(`${this.name} worker terminated`));
    this.worker.terminate();
  }
}

/** The VAD worker: one model, many streams. */
export class VadHost extends Rpc<VadResponse & { seq?: number }> {
  private nextStream = 1;

  static async start(worker: WorkerLike, baseUri: string, model: Uint8Array): Promise<VadHost> {
    const host = new VadHost(worker, 'VAD');
    await host.init(() => {
      const msg: VadRequest = { t: 'init', baseUri, model: transferable(model) };
      worker.postMessage(msg, [msg.model]);
    });
    return host;
  }

  openStream(): VadStream {
    const stream = this.nextStream++;
    const open: VadRequest = { t: 'open', stream };
    this.worker.postMessage(open);
    let closed = false;
    return {
      process: async (frame) => {
        if (closed) throw new Error('VAD stream closed');
        const copy = frame.slice();
        const res = await this.request((seq) => {
          const msg: VadRequest = { t: 'frame', stream, seq, frame: copy };
          this.worker.postMessage(msg, [copy.buffer]);
        });
        if (res.t !== 'p') throw new Error('unexpected VAD response');
        return res.p;
      },
      close: () => {
        if (closed) return;
        closed = true;
        const msg: VadRequest = { t: 'close', stream };
        this.worker.postMessage(msg);
      },
    };
  }
}

/** The embedder worker shared by all sources. */
export class EmbedderHost extends Rpc<EmbedderResponse & { seq?: number }> implements Embedder {
  /** filled in from the worker's `ready` message by `start` */
  dim = 0;
  provider = '';

  static async start(worker: WorkerLike, baseUri: string, model: Uint8Array, variant: EmbedderVariant): Promise<EmbedderHost> {
    const host = new EmbedderHost(worker, 'embedder');
    const ready = await host.init(() => {
      const msg: EmbedderRequest = { t: 'init', baseUri, model: transferable(model), variant };
      worker.postMessage(msg, [msg.model]);
    });
    if (ready.t !== 'ready') throw new Error('unexpected embedder response');
    host.dim = ready.dim;
    host.provider = ready.provider;
    return host;
  }

  async embed(pcm: Float32Array): Promise<Float32Array> {
    const copy = pcm.slice();
    const res = await this.request((seq) => {
      const msg: EmbedderRequest = { t: 'embed', seq, pcm: copy };
      this.worker.postMessage(msg, [copy.buffer]);
    });
    if (res.t !== 'emb') throw new Error('unexpected embedder response');
    return res.emb;
  }

  /** the embedder is shared by every pipeline: stopping the worker is `shutdownAnalysis()`'s job */
  close(): void {}
}

export type AnalysisRuntime = { vad: VadHost; embedder: EmbedderHost; variant: EmbedderVariant; provider: string };

let runtime: Promise<AnalysisRuntime> | undefined;
let vadHost: Promise<VadHost> | undefined;

function startVad(opts: AnalysisOptions | undefined, model: () => Promise<Uint8Array>): Promise<VadHost> {
  if (vadHost) return vadHost;
  const baseUri = resolveBaseUri(opts);
  const started = (async (): Promise<VadHost> => {
    const bytes = await model();
    const worker = (opts?.createWorker ?? defaultCreateWorker)('dc-vad.worker.js', baseUri);
    try {
      return await VadHost.start(worker, baseUri, bytes);
    } catch (e) {
      worker.terminate();
      throw e;
    }
  })();
  vadHost = started;
  // a failed start must not stick: the next call retries
  started.catch(() => {
    if (vadHost === started) vadHost = undefined;
  });
  return started;
}

/** The VAD alone (2 MB), for callers that don't need speaker embeddings; shared with the analysis runtime. */
export function ensureVad(opts?: AnalysisOptions): Promise<VadHost> {
  return startVad(opts, opts?.loadVad ?? (() => fetchModel(VAD_MODEL)));
}

/** Loads the models (Cache API, verified) and starts both workers — once per page; later calls share the result. */
export function ensureAnalysisRuntime(opts?: AnalysisOptions): Promise<AnalysisRuntime> {
  if (runtime) return runtime;
  const baseUri = resolveBaseUri(opts);
  const createWorker = opts?.createWorker ?? defaultCreateWorker;
  const started = (async (): Promise<AnalysisRuntime> => {
    const models = await (opts?.loadModels ?? loadAnalysisModels)({ embedder: opts?.embedder, onProgress: opts?.onProgress, signal: opts?.signal });
    const embedderWorker = createWorker('dc-embedder.worker.js', baseUri);
    try {
      const [vad, embedder] = await Promise.all([
        startVad(opts, async () => models.vad),
        EmbedderHost.start(embedderWorker, baseUri, models.embedder, models.variant),
      ]);
      return { vad, embedder, variant: models.variant, provider: embedder.provider };
    } catch (e) {
      embedderWorker.terminate();
      throw e;
    }
  })();
  runtime = started;
  // a failed start must not stick: the next call retries
  started.catch(() => {
    if (runtime === started) runtime = undefined;
  });
  return started;
}

/** Stops both workers and forgets the loaded models (e.g. when the embedder choice changes). */
export async function shutdownAnalysis(): Promise<void> {
  const current = runtime;
  const currentVad = vadHost;
  runtime = undefined;
  vadHost = undefined;
  const r = await current?.catch(() => undefined);
  r?.embedder.terminate();
  (await currentVad?.catch(() => undefined))?.terminate();
}
