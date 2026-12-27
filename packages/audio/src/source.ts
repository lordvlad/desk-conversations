import { getRuntimeEnv, newId, type SourceKind } from '@dc/core';
import { LevelMeter } from './levels';
import { createRing, LocalPcmRing, type SharedPcmRing } from './ring';
import {
  PCM_FRAME_SAMPLES,
  PCM_SAMPLE_RATE,
  type AudioSourceHandle,
  type LevelReading,
  type PcmConsumer,
  type PcmRing,
} from './types';
import { PCM_PROCESSOR_NAME, PCM_WORKLET_SOURCE } from './worklet-source';

export type AudioErrorCode = 'not-allowed' | 'not-found' | 'no-audio-track' | 'unsupported';

/** Base of all audio-source errors; `code` is stable for UI i18n mapping. */
export class AudioSourceError extends Error {
  constructor(
    readonly code: AudioErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AudioSourceError';
  }
}

/** The user (or policy) denied microphone / screen-capture permission (`NotAllowedError`). */
export class AudioPermissionError extends AudioSourceError {
  constructor(message = 'Audio capture permission denied', options?: { cause?: unknown }) {
    super('not-allowed', message, options);
    this.name = 'AudioPermissionError';
  }
}

/** No usable audio input: device missing, stream without audio track, or API unavailable. */
export class NoAudioInputError extends AudioSourceError {
  constructor(code: Exclude<AudioErrorCode, 'not-allowed'> = 'not-found', message?: string, options?: { cause?: unknown }) {
    super(code, message ?? DEFAULT_MESSAGES[code], options);
    this.name = 'NoAudioInputError';
  }
}

/** The user shared a tab/screen without sharing its audio. */
export class NoAudioTrackError extends NoAudioInputError {
  constructor(message?: string) {
    super('no-audio-track', message);
    this.name = 'NoAudioTrackError';
  }
}

const DEFAULT_MESSAGES: Record<Exclude<AudioErrorCode, 'not-allowed'>, string> = {
  'not-found': 'No audio input device found',
  'no-audio-track': 'The stream contains no audio track',
  unsupported: 'Audio capture is not supported in this environment',
};

/** Maps a getUserMedia/getDisplayMedia rejection to a typed error. */
function mapCaptureError(e: unknown): unknown {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return new AudioPermissionError(undefined, { cause: e });
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return new NoAudioInputError('not-found', undefined, { cause: e });
  }
  return e;
}

/** An {@link AudioSourceHandle} plus the live loudness heuristics of its level meter. */
export interface LiveAudioSource extends AudioSourceHandle {
  /** dBFS noise floor (running min of smoothed rms over 10 s, clamped at −80) */
  readonly noiseFloorDb: number;
  /** smoothed level is >9 dB above the noise floor */
  readonly speechActive: boolean;
}

export type SourceFromStreamOptions = {
  kind: SourceKind;
  label: string;
  id?: string;
  /** reuse an existing context (it is not closed on `stop()`); otherwise one is created and owned */
  audioContext?: AudioContext;
  /** stop the stream's tracks on `stop()` (default true; false when the caller owns the track) */
  stopTracks?: boolean;
  /** runs once at the end of `stop()` (e.g. releasing helper elements) */
  onDispose?: () => void;
};

const moduleLoads = new WeakMap<BaseAudioContext, Promise<void>>();

function loadWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = moduleLoads.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: 'text/javascript' }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    moduleLoads.set(ctx, p);
    p.catch(() => moduleLoads.delete(ctx));
  }
  return p;
}

type FrameMessage = { type: 'frame'; startSample: number; rms: number; peak: number; data?: Float32Array };

const SILENT: LevelReading = { rms: 0, peak: 0, db: -100 };

export async function createSourceFromStream(stream: MediaStream, opts: SourceFromStreamOptions): Promise<LiveAudioSource> {
  const track = stream.getAudioTracks()[0];
  if (!track) throw new NoAudioTrackError();
  const env = getRuntimeEnv();
  const ownsContext = !opts.audioContext;
  const ctx = opts.audioContext ?? new AudioContext({ latencyHint: 'interactive' });
  const fail = async (e: unknown): Promise<never> => {
    if (ownsContext) await ctx.close().catch(() => {});
    throw e;
  };
  if (!ctx.audioWorklet || typeof AudioWorkletNode !== 'function') {
    return fail(new NoAudioInputError('unsupported', 'AudioWorklet is not available (insecure context?)'));
  }

  const isolated = env.crossOriginIsolated && typeof SharedArrayBuffer === 'function';
  const transport: 'shared' | 'postMessage' = isolated ? 'shared' : 'postMessage';
  const ring: SharedPcmRing | LocalPcmRing = createRing({ isolated });
  const sab = ring.shared?.buffer;
  const localRing = ring instanceof LocalPcmRing ? ring : null;

  // Autoplay policy: never await (a suspended context only resumes after a user gesture).
  void ctx.resume().catch(() => {});
  try {
    await loadWorklet(ctx);
  } catch (e) {
    return fail(e);
  }

  let sourceNode: MediaStreamAudioSourceNode;
  let node: AudioWorkletNode;
  let sink: GainNode;
  try {
    sourceNode = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, PCM_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { sab, capacity: ring.capacity },
    });
    // The processor outputs silence; routing it through a muted gain makes every browser pull the graph.
    sink = ctx.createGain();
    sink.gain.value = 0;
    sourceNode.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);
  } catch (e) {
    return fail(e);
  }

  const id = opts.id ?? newId('src-');
  const meter = new LevelMeter();
  const consumers = new Set<PcmConsumer>();
  const levelListeners = new Set<(l: LevelReading) => void>();
  const endedListeners = new Set<() => void>();
  let level: LevelReading = SILENT;
  let paused = false;
  let stopped = false;
  let trackEnded = track.readyState === 'ended';

  const emitLevel = (l: LevelReading) => {
    level = l;
    for (const cb of [...levelListeners]) {
      try {
        cb(l);
      } catch (e) {
        console.error('[audio] level listener failed', e);
      }
    }
  };

  node.port.onmessage = (ev: MessageEvent<FrameMessage>) => {
    const msg = ev.data;
    if (stopped || !msg || msg.type !== 'frame') return;
    if (msg.data && localRing) localRing.write(msg.data);
    if (paused) return;
    emitLevel(meter.push(msg.rms, msg.peak));
    if (consumers.size === 0) return;
    let frame = msg.data;
    let from = msg.startSample;
    if (!frame) {
      const r = ring.read(msg.startSample, PCM_FRAME_SAMPLES);
      frame = r.data;
      from = r.from;
    }
    if (frame.length === 0) return;
    for (const c of [...consumers]) {
      try {
        c(frame, from);
      } catch (e) {
        console.error('[audio] pcm consumer failed', e);
      }
    }
  };

  const onTrackEnded = () => {
    if (trackEnded) return;
    trackEnded = true;
    meter.reset();
    emitLevel(SILENT);
    for (const cb of [...endedListeners]) {
      try {
        cb();
      } catch (e) {
        console.error('[audio] ended listener failed', e);
      }
    }
  };
  track.addEventListener('ended', onTrackEnded);

  const onVisible = () => {
    if (!stopped && document.visibilityState === 'visible' && ctx.state !== 'running' && ctx.state !== 'closed') {
      void ctx.resume().catch(() => {});
    }
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  const handle: LiveAudioSource = {
    id,
    kind: opts.kind,
    label: opts.label,
    stream,
    track,
    sampleRate: PCM_SAMPLE_RATE,
    transport,
    ring: ring as PcmRing,
    get level() {
      return level;
    },
    get ended() {
      return trackEnded || track.readyState === 'ended';
    },
    get paused() {
      return paused;
    },
    get noiseFloorDb() {
      return meter.noiseFloorDb;
    },
    get speechActive() {
      return meter.speechActive;
    },
    subscribe(consumer) {
      consumers.add(consumer);
      return () => void consumers.delete(consumer);
    },
    onLevel(cb) {
      levelListeners.add(cb);
      return () => void levelListeners.delete(cb);
    },
    onEnded(cb) {
      endedListeners.add(cb);
      return () => void endedListeners.delete(cb);
    },
    pause() {
      if (paused || stopped) return;
      paused = true;
      track.enabled = false;
      meter.reset();
      emitLevel(SILENT);
    },
    resume() {
      if (!paused || stopped) return;
      paused = false;
      track.enabled = true;
      if (ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {});
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      track.removeEventListener('ended', onTrackEnded);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      node.port.onmessage = null;
      node.port.close();
      sourceNode.disconnect();
      node.disconnect();
      sink.disconnect();
      if (opts.stopTracks !== false) for (const t of stream.getTracks()) t.stop();
      consumers.clear();
      levelListeners.clear();
      endedListeners.clear();
      try {
        if (ownsContext) await ctx.close();
      } finally {
        opts.onDispose?.();
      }
    },
  };
  return handle;
}

export type MicSourceOptions = {
  deviceId?: string;
  /** default true */
  echoCancellation?: boolean;
  /** default true */
  noiseSuppression?: boolean;
  /** default true */
  autoGainControl?: boolean;
  label?: string;
  id?: string;
};

export async function createMicSource(opts: MicSourceOptions = {}): Promise<LiveAudioSource> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getUserMedia) throw new NoAudioInputError('unsupported', 'getUserMedia is not available');
  let stream: MediaStream;
  try {
    stream = await md.getUserMedia({
      audio: {
        ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
        channelCount: 1,
        echoCancellation: opts.echoCancellation ?? true,
        noiseSuppression: opts.noiseSuppression ?? true,
        autoGainControl: opts.autoGainControl ?? true,
      },
      video: false,
    });
  } catch (e) {
    throw mapCaptureError(e);
  }
  return fromOwnedStream(stream, { kind: 'mic', label: opts.label ?? stream.getAudioTracks()[0]?.label ?? 'Microphone', id: opts.id });
}

/**
 * Tab / system audio via `getDisplayMedia`. Throws {@link NoAudioTrackError} when no audio was shared.
 * `constraints` replaces the default `{ audio: true, video: true }` (e.g. to switch off audio processing or hint
 * `systemAudio: 'include'`); the video track is always discarded.
 */
export async function createTabSource(
  opts: { label?: string; id?: string; constraints?: DisplayMediaStreamOptions } = {},
): Promise<LiveAudioSource> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getDisplayMedia) throw new NoAudioInputError('unsupported', 'getDisplayMedia is not available');
  let stream: MediaStream;
  try {
    stream = await md.getDisplayMedia(opts.constraints ?? { audio: true, video: true });
  } catch (e) {
    throw mapCaptureError(e);
  }
  for (const v of stream.getVideoTracks()) {
    v.stop();
    stream.removeTrack(v);
  }
  if (stream.getAudioTracks().length === 0) {
    for (const t of stream.getTracks()) t.stop();
    throw new NoAudioTrackError('No audio was shared; enable "Share tab audio" in the picker');
  }
  return fromOwnedStream(stream, { kind: 'tab', label: opts.label ?? 'Tab audio', id: opts.id });
}

/**
 * Wraps a remote (WebRTC guest) or playback track in a new MediaStream. The track belongs to the caller
 * (e.g. its peer connection), so `stop()` detaches the graph but does not stop the track.
 */
export async function createTrackSource(
  track: MediaStreamTrack,
  opts: { kind: SourceKind; label: string; id?: string },
): Promise<LiveAudioSource> {
  const stream = new MediaStream([track]);
  // Chromium only feeds remote WebRTC tracks into Web Audio while they are also attached to a media element.
  let sinkEl: HTMLAudioElement | undefined;
  if (typeof Audio === 'function') {
    sinkEl = new Audio();
    sinkEl.muted = true;
    sinkEl.srcObject = stream;
    void sinkEl.play().catch(() => {});
  }
  try {
    return await createSourceFromStream(stream, {
      ...opts,
      stopTracks: false,
      onDispose: () => {
        if (sinkEl) {
          sinkEl.pause();
          sinkEl.srcObject = null;
        }
      },
    });
  } catch (e) {
    sinkEl?.pause();
    if (sinkEl) sinkEl.srcObject = null;
    throw e;
  }
}

async function fromOwnedStream(stream: MediaStream, opts: SourceFromStreamOptions): Promise<LiveAudioSource> {
  try {
    return await createSourceFromStream(stream, opts);
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    throw e;
  }
}

export type AudioInputDevice = { deviceId: string; label: string; groupId: string };

/** Labels are empty until microphone permission has been granted at least once. */
export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.enumerateDevices) throw new NoAudioInputError('unsupported', 'enumerateDevices is not available');
  const all = await md.enumerateDevices();
  return all
    .filter((d) => d.kind === 'audioinput')
    .map((d) => ({ deviceId: d.deviceId, label: d.label, groupId: d.groupId }));
}
