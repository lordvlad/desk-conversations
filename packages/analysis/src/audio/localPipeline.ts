import * as defaultOrt from 'onnxruntime-web';
import type { SpeakerPipeline } from '../speakers/contracts';
import { PcmHistory } from './history';
import { OrtEmbedder, type OrtEmbedderOptions } from './ortEmbedder';
import { OrtVad, type OrtRuntime } from './ortVad';
import { createSpeakerPipelineCore, type SpeakerPipelineCoreOptions } from './pipeline';
import type { Embedder, EmbedderVariant } from './types';

export type LocalAnalysisOptions = {
  /** model bytes (already verified; see `loadAnalysisModels` or read the pinned files yourself) */
  models: { vad: Uint8Array; embedder: Uint8Array; variant: EmbedderVariant };
  /** onnxruntime-web module; default: the `onnxruntime-web` import of this file (node/wasm build under Bun) */
  ort?: OrtRuntime;
  embedderProviders?: OrtEmbedderOptions['executionProviders'];
  /** wasm threads per session (default 1, the only safe choice outside cross-origin isolation) */
  numThreads?: number;
};

/** One loaded VAD session + embedder session serving any number of per-source pipelines, entirely in-process. */
export type LocalAnalysis = {
  readonly embedder: Embedder;
  /** the execution provider the embedder runs on */
  readonly provider: string;
  /** a new, independent pipeline (own VAD stream and sample history) for `sourceId` */
  createPipeline(sourceId: string, opts?: Pick<SpeakerPipelineCoreOptions, 'regions' | 'windows' | 'onError'>): SpeakerPipeline;
  close(): Promise<void>;
};

export async function createLocalAnalysis(opts: LocalAnalysisOptions): Promise<LocalAnalysis> {
  const ort = opts.ort ?? defaultOrt;
  ort.env.wasm.numThreads = opts.numThreads ?? 1;
  const vad = await OrtVad.create(ort, opts.models.vad);
  const embedder = await OrtEmbedder.create(ort, opts.models.embedder, {
    variant: opts.models.variant,
    executionProviders: opts.embedderProviders,
  });
  return {
    embedder,
    provider: embedder.provider,
    createPipeline(sourceId, o) {
      const history = new PcmHistory();
      const core = createSpeakerPipelineCore({ sourceId, ring: history, vad: vad.createStream(), embedder, ...o });
      return {
        ...core,
        push(frame, startSample) {
          history.write(frame, startSample);
          core.push(frame, startSample);
        },
      };
    },
    async close() {
      await vad.close();
      await embedder.close();
    },
  };
}

/** Convenience: ONE source, models owned by the returned pipeline (`close()` releases the ORT sessions). */
export async function createLocalSpeakerPipeline(
  opts: LocalAnalysisOptions & { sourceId: string } & Pick<SpeakerPipelineCoreOptions, 'regions' | 'windows' | 'onError'>,
): Promise<SpeakerPipeline & { readonly provider: string; readonly embedder: Embedder }> {
  const analysis = await createLocalAnalysis(opts);
  const pipeline = analysis.createPipeline(opts.sourceId, opts);
  return {
    sourceId: pipeline.sourceId,
    provider: analysis.provider,
    embedder: analysis.embedder,
    push: pipeline.push,
    subscribe: pipeline.subscribe,
    flush: pipeline.flush,
    settle: pipeline.settle,
    close() {
      pipeline.close();
      void analysis.close();
    },
  };
}
