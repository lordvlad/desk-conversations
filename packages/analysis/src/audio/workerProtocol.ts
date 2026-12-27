/**
 * Message protocol of the VAD and embedder workers, plus the transport-free handlers the worker entry files wrap
 * (`dc-vad.worker.ts`, `dc-embedder.worker.ts`). No ORT here: the entries inject the model loaders, tests inject fakes.
 */
import type { Embedder, EmbedderVariant, VadStream } from './types';

export type VadRequest =
  | { t: 'init'; baseUri: string; model: ArrayBuffer }
  | { t: 'open'; stream: number }
  | { t: 'frame'; stream: number; seq: number; frame: Float32Array }
  | { t: 'close'; stream: number };

export type VadResponse =
  | { t: 'ready' }
  | { t: 'p'; stream: number; seq: number; p: number }
  | { t: 'error'; seq?: number; message: string };

export type EmbedderRequest =
  | { t: 'init'; baseUri: string; model: ArrayBuffer; variant: EmbedderVariant }
  | { t: 'embed'; seq: number; pcm: Float32Array };

export type EmbedderResponse =
  | { t: 'ready'; dim: number; provider: string }
  | { t: 'emb'; seq: number; emb: Float32Array }
  | { t: 'error'; seq?: number; message: string };

export type Post<R> = (message: R, transfer?: Transferable[]) => void;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type VadBackend = { createStream(): VadStream; close(): Promise<void> | void };

/** One model session, any number of streams (one per `open`). */
export function createVadWorkerHandler(
  load: (model: Uint8Array, baseUri: string) => Promise<VadBackend>,
  post: Post<VadResponse>,
): (msg: VadRequest) => Promise<void> {
  let backend: VadBackend | undefined;
  const streams = new Map<number, VadStream>();
  return async (msg) => {
    switch (msg.t) {
      case 'init':
        try {
          backend = await load(new Uint8Array(msg.model), msg.baseUri);
          post({ t: 'ready' });
        } catch (e) {
          post({ t: 'error', message: messageOf(e) });
        }
        return;
      case 'open':
        if (backend) streams.set(msg.stream, backend.createStream());
        return;
      case 'frame': {
        const stream = streams.get(msg.stream);
        if (!stream) {
          post({ t: 'error', seq: msg.seq, message: `unknown VAD stream ${msg.stream}` });
          return;
        }
        try {
          post({ t: 'p', stream: msg.stream, seq: msg.seq, p: await stream.process(msg.frame) });
        } catch (e) {
          post({ t: 'error', seq: msg.seq, message: messageOf(e) });
        }
        return;
      }
      case 'close':
        streams.get(msg.stream)?.close();
        streams.delete(msg.stream);
        return;
    }
  };
}

export type EmbedderBackend = Embedder & { readonly provider: string };

export function createEmbedderWorkerHandler(
  load: (model: Uint8Array, variant: EmbedderVariant, baseUri: string) => Promise<EmbedderBackend>,
  post: Post<EmbedderResponse>,
): (msg: EmbedderRequest) => Promise<void> {
  let embedder: EmbedderBackend | undefined;
  return async (msg) => {
    if (msg.t === 'init') {
      try {
        embedder = await load(new Uint8Array(msg.model), msg.variant, msg.baseUri);
        post({ t: 'ready', dim: embedder.dim, provider: embedder.provider });
      } catch (e) {
        post({ t: 'error', message: messageOf(e) });
      }
      return;
    }
    if (!embedder) {
      post({ t: 'error', seq: msg.seq, message: 'embedder not initialised' });
      return;
    }
    try {
      const emb = await embedder.embed(msg.pcm);
      post({ t: 'emb', seq: msg.seq, emb }, [emb.buffer]);
    } catch (e) {
      post({ t: 'error', seq: msg.seq, message: messageOf(e) });
    }
  };
}
