import type { PluginListenerHandle } from '@capacitor/core';
import type { RuntimeEnv } from '@dc/core';
import { AsyncChannel, SttError, type Capability, type JSONSchema, type OpenOptions, type SttEngine, type SttEvent, type SttSession } from '@dc/engines';
import { PcmBatcher } from '../pcm';
import { SherpaOnnxEngine, type SherpaOnnxEnginePlugin, type SherpaResult } from '../plugins/sherpaOnnxEngine';
import { SHERPA_ASR_MODELS, SHERPA_SPEAKER_MODELS } from '../sherpaModels';
import { reasonMessage } from './reasons';

export const SHERPA_ENGINE_ID = 'sherpa-onnx';

type StartOptions = Parameters<SherpaOnnxEnginePlugin['start']>[0];

/** The slice of a catalog entry the engine needs (the real catalog entries satisfy it). */
export type AsrCatalogEntry = { id: string; languages: readonly string[]; asrKind: StartOptions['asrKind'] };
export type SpeakerCatalogEntry = { id: string };

// ───────────────────────── speaker embeddings hub ─────────────────────────

/**
 * Native speaker embedding of a finalized utterance, published for every final that carries one (diarization on).
 * `segKey` is the engine's segment key; the transcript segment id is `${sourceId}:${segKey}`. A speaker-attribution
 * consumer (P3 fusion) can subscribe with `onSherpaEmbedding` and use `label` (the engine's online-cluster id,
 * e.g. `spk-2`) plus the raw `embedding` (L2-normalisation is up to the consumer) to match or enrol voices later.
 */
export type SherpaEmbeddingEvent = { segKey: string; sourceId?: string; label: string; embedding: Float32Array; dim: number };

const embeddingListeners = new Set<(e: SherpaEmbeddingEvent) => void>();

/** Subscribes to native utterance embeddings; returns the unsubscribe function. */
export function onSherpaEmbedding(cb: (e: SherpaEmbeddingEvent) => void): () => void {
  embeddingListeners.add(cb);
  return () => {
    embeddingListeners.delete(cb);
  };
}

function publishEmbedding(e: SherpaEmbeddingEvent): void {
  for (const cb of [...embeddingListeners]) {
    try {
      cb(e);
    } catch (err) {
      console.error('sherpa embedding listener failed', err);
    }
  }
}

/** float32 little-endian base64 → Float32Array of `dim` values, `undefined` if the payload does not match `dim`. */
export function decodeEmbedding(base64: string, dim: number): Float32Array | undefined {
  if (!Number.isInteger(dim) || dim <= 0) return undefined;
  let bin: string;
  try {
    bin = atob(base64);
  } catch {
    return undefined;
  }
  if (bin.length !== dim * 4) return undefined;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(dim);
  for (let i = 0; i < dim; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

// ───────────────────────── model selection & result mapping ─────────────────────────

const baseLanguage = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0] ?? '';

/**
 * Picks the ASR model for a session: the user's choice when it is installed, else the first installed model
 * (catalog order) whose languages include the session language.
 */
export function selectAsrModel(
  language: string,
  requestedId: string | undefined,
  installedIds: readonly string[],
  catalog: readonly AsrCatalogEntry[],
): AsrCatalogEntry | undefined {
  const installed = catalog.filter((m) => installedIds.includes(m.id));
  const requested = requestedId ? installed.find((m) => m.id === requestedId) : undefined;
  if (requested) return requested;
  const base = baseLanguage(language);
  return installed.find((m) => m.languages.some((l) => baseLanguage(l) === base));
}

/** Languages (BCP 47 base tags) covered by the installed ASR models. */
export function installedAsrLanguages(installedIds: readonly string[], catalog: readonly AsrCatalogEntry[]): string[] {
  const langs = new Set<string>();
  for (const m of catalog) if (installedIds.includes(m.id)) for (const l of m.languages) langs.add(l);
  return [...langs].sort();
}

/** `SherpaResult` → `SttEvent`; `undefined` for empty text. `confidence` is the cosine similarity to the speaker centroid. */
export function mapSherpaResult(r: SherpaResult): Extract<SttEvent, { type: 'interim' | 'final' }> | undefined {
  const text = r.text.trim();
  if (!text) return undefined;
  if (!r.isFinal) {
    return { type: 'interim', segKey: r.segKey, text, t0: r.startMs, t1: r.endMs, ...(r.speakerLabel ? { providerSpeaker: r.speakerLabel } : {}) };
  }
  return {
    type: 'final',
    segKey: r.segKey,
    text,
    t0: r.startMs,
    t1: r.endMs,
    ...(r.speakerLabel ? { providerSpeaker: r.speakerLabel } : {}),
    ...(typeof r.speakerConfidence === 'number' ? { confidence: r.speakerConfidence } : {}),
  };
}

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    asrModelId: {
      type: 'string',
      default: '',
      title: 'Speech model',
      titleKey: 'engines:sherpa-onnx.config.asrModelId',
      description: 'Empty = pick an installed model that matches the speech language.',
      descriptionKey: 'engines:sherpa-onnx.config.asrModelIdHint',
    },
    diarize: {
      type: 'boolean',
      default: false,
      title: 'Separate speakers',
      titleKey: 'engines:sherpa-onnx.config.diarize',
      description: 'Labels who is speaking using a small on-device voice model. Needs the speaker model.',
      descriptionKey: 'engines:sherpa-onnx.config.diarizeHint',
    },
    speakerModelId: {
      type: 'string',
      default: '',
      title: 'Speaker model',
      titleKey: 'engines:sherpa-onnx.config.speakerModelId',
      description: 'Empty = the first installed speaker model.',
      descriptionKey: 'engines:sherpa-onnx.config.speakerModelIdHint',
    },
    numThreads: {
      type: 'integer',
      default: 2,
      minimum: 1,
      maximum: 8,
      title: 'CPU threads',
      titleKey: 'engines:sherpa-onnx.config.numThreads',
      description: 'More threads lower the delay on fast phones but use more battery.',
      descriptionKey: 'engines:sherpa-onnx.config.numThreadsHint',
    },
  },
};

export type SherpaDeps = {
  plugin?: Pick<SherpaOnnxEnginePlugin, 'getInstalledModels' | 'start' | 'acceptAudio' | 'stop' | 'addListener'>;
  asrCatalog?: readonly AsrCatalogEntry[];
  speakerCatalog?: readonly SpeakerCatalogEntry[];
  /** batch tuning for tests */
  batchSamples?: number;
  maxQueuedBatches?: number;
};

const installedIdsOf = (env: RuntimeEnv): string[] => {
  const ids = env.extra.sherpaAsrModelIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
};

/** Offline streaming ASR (+ optional speaker clustering) through the SherpaOnnxEngine plugin. */
export function createSherpaEngine(deps: SherpaDeps = {}): SttEngine {
  const plugin = deps.plugin ?? SherpaOnnxEngine;
  const asrCatalog = deps.asrCatalog ?? SHERPA_ASR_MODELS;
  const speakerCatalog = deps.speakerCatalog ?? SHERPA_SPEAKER_MODELS;

  return {
    id: SHERPA_ENGINE_ID,
    label: 'On-device (Sherpa-ONNX)',
    privacyKey: 'sherpa-onnx.privacy',
    capabilities(env: RuntimeEnv, config?: Record<string, unknown>): Capability {
      return {
        streaming: true,
        interim: true,
        diarization: config?.diarize === true ? 'chunked' : 'none',
        wordTimestamps: false,
        trackInput: true,
        maxConcurrentSessions: 1,
        auth: ['none'],
        backend: 'never',
        platforms: ['android'],
        offline: true,
        languages: installedAsrLanguages(installedIdsOf(env), asrCatalog),
      };
    },
    unavailableReason(env) {
      if (env.extra.probed !== true) return undefined;
      if (env.extra.sherpa !== true) {
        return { code: 'sherpa-missing', message: reasonMessage('sherpa-missing', 'The on-device speech engine could not be loaded on this device.') };
      }
      if (installedAsrLanguages(installedIdsOf(env), asrCatalog).length === 0) {
        return { code: 'no-model', message: reasonMessage('no-model', 'Download a speech model first to use on-device recognition.') };
      }
      return undefined;
    },
    configSchema,
    async open(opts: OpenOptions): Promise<SttSession> {
      if (opts.signal.aborted) throw new SttError('aborted', 'Session start was aborted');
      const cfg = opts.config ?? {};
      const installed = (await plugin.getInstalledModels()).models;
      const asrIds = installed.filter((m) => m.kind === 'asr').map((m) => m.id);
      const asr = selectAsrModel(opts.language, typeof cfg.asrModelId === 'string' && cfg.asrModelId ? cfg.asrModelId : undefined, asrIds, asrCatalog);
      if (!asr) {
        throw new SttError('no-model', `No installed speech model supports ${opts.language}`, { fatal: true });
      }
      const wantsDiarize = cfg.diarize === true;
      const speakerIds = installed.filter((m) => m.kind === 'speaker').map((m) => m.id);
      const requestedSpeaker = typeof cfg.speakerModelId === 'string' && cfg.speakerModelId ? cfg.speakerModelId : undefined;
      const speaker =
        wantsDiarize
          ? ((requestedSpeaker && speakerIds.includes(requestedSpeaker) ? requestedSpeaker : undefined) ??
            speakerCatalog.find((m) => speakerIds.includes(m.id))?.id)
          : undefined;
      const numThreads = typeof cfg.numThreads === 'number' && Number.isFinite(cfg.numThreads) ? Math.min(8, Math.max(1, Math.round(cfg.numThreads))) : undefined;

      const session = new SherpaSession(plugin, opts, { batchSamples: deps.batchSamples, maxQueued: deps.maxQueuedBatches });
      await session.start(
        {
          asrModelId: asr.id,
          asrKind: asr.asrKind,
          diarize: wantsDiarize && speaker !== undefined,
          ...(speaker ? { speakerModelId: speaker } : {}),
          ...(numThreads !== undefined ? { numThreads } : {}),
        },
        wantsDiarize && !speaker,
      );
      return session;
    },
  };
}

export const sherpaEngine: SttEngine = createSherpaEngine();

class SherpaSession implements SttSession {
  readonly events: AsyncIterable<SttEvent>;
  private readonly channel = new AsyncChannel<SttEvent>();
  private readonly handles: PluginListenerHandle[] = [];
  private readonly batcher: PcmBatcher;
  private unsubscribeSource: (() => void) | undefined;
  private closed = false;
  private sendFailing = false;
  /** interim text not yet finalized, by segKey; finalized as is when the session closes */
  private readonly openSegments = new Map<string, Extract<SttEvent, { type: 'interim' }>>();
  private readonly onAbort = (): void => {
    void this.close();
  };

  constructor(
    private readonly plugin: Pick<SherpaOnnxEnginePlugin, 'start' | 'acceptAudio' | 'stop' | 'addListener'>,
    private readonly opts: OpenOptions,
    tuning: { batchSamples?: number; maxQueued?: number },
  ) {
    this.events = this.channel;
    this.batcher = new PcmBatcher({
      ...(tuning.batchSamples !== undefined ? { batchSamples: tuning.batchSamples } : {}),
      ...(tuning.maxQueued !== undefined ? { maxQueued: tuning.maxQueued } : {}),
      send: async (pcm16Base64) => {
        await this.plugin.acceptAudio({ pcm16Base64 });
        this.sendFailing = false;
      },
      onOverflow: (dropped) =>
        this.pushError(false, `The speech engine fell behind; ${dropped * 100} ms of audio was skipped`, 'audio-backlog'),
      onSendError: (e) => {
        if (this.sendFailing) return;
        this.sendFailing = true;
        this.pushError(false, e instanceof Error ? e.message : 'Audio could not be delivered to the speech engine', 'audio-bridge');
      },
    });
  }

  private pushError(fatal: boolean, message: string, code: string): void {
    if (!this.closed) this.channel.push({ type: 'error', fatal, message, code });
  }

  async start(startOptions: StartOptions, speakerModelMissing: boolean): Promise<void> {
    try {
      this.handles.push(
        await this.plugin.addListener('result', (r) => this.onResult(r)),
        await this.plugin.addListener('error', (e) => {
          this.pushError(e.fatal, e.message, e.code ?? 'unknown');
          if (e.fatal) void this.close();
        }),
      );
      this.opts.signal.addEventListener('abort', this.onAbort, { once: true });
      this.channel.push({ type: 'status', state: 'connecting' });
      await this.plugin.start(startOptions);
      if (this.closed) return;
      if (speakerModelMissing) {
        this.pushError(false, 'Speaker separation is off because no speaker model is installed', 'no-speaker-model');
      }
      this.channel.push({ type: 'status', state: 'live' });
      this.unsubscribeSource = this.opts.source.subscribe((frame) => this.batcher.push(frame));
      if (this.opts.signal.aborted) await this.close();
    } catch (e) {
      await this.teardown();
      if (e instanceof SttError) throw e;
      const code = typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' ? e.code : 'unknown';
      throw new SttError(code, e instanceof Error ? e.message : 'The speech engine failed to start', { fatal: true, cause: e });
    }
  }

  private onResult(r: SherpaResult): void {
    if (this.closed) return;
    const ev = mapSherpaResult(r);
    if (!ev) return;
    this.channel.push(ev);
    if (ev.type === 'interim') this.openSegments.set(ev.segKey, ev);
    else this.openSegments.delete(ev.segKey);
    if (ev.type === 'final' && r.speakerLabel && r.speakerEmbeddingBase64 && r.speakerDim) {
      const embedding = decodeEmbedding(r.speakerEmbeddingBase64, r.speakerDim);
      if (embedding) {
        publishEmbedding({ segKey: r.segKey, sourceId: this.opts.source.id, label: r.speakerLabel, embedding, dim: r.speakerDim });
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.teardown();
    for (const seg of this.openSegments.values()) {
      this.channel.push({ ...seg, type: 'final' });
    }
    this.openSegments.clear();
    this.channel.push({ type: 'status', state: 'closed' });
    this.channel.close();
  }

  private async teardown(): Promise<void> {
    this.closed = true;
    this.opts.signal.removeEventListener('abort', this.onAbort);
    this.unsubscribeSource?.();
    this.unsubscribeSource = undefined;
    this.batcher.dispose();
    const handles = this.handles.splice(0);
    await Promise.all(handles.map((h) => h.remove().catch(() => undefined)));
    await this.plugin.stop().catch(() => undefined);
  }
}
