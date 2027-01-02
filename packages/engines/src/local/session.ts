/**
 * Pseudo-streaming recognition session: audio → segmenter → (fast) interim decodes + (accurate) final decodes →
 * `SttEvent`s. The decoders are injected `PackRunner`s, so the logic is testable without a model.
 *
 * Scheduling rules
 *  - Interim decodes are best-effort: skipped while the interim runner is busy, so the live text never lags behind
 *    by more than one decode.
 *  - Final decodes are never skipped, except when more than `maxFinalBacklog` are already waiting and the utterance
 *    already shows interim text: it is then finalised as shown (graceful degradation on slow devices).
 */
import type { AudioSourceHandle } from '@dc/audio';
import { AsyncChannel } from '../channel';
import { SttError, toError } from '../errors';
import type { SttEvent, SttSession } from '../types';
import { createEnergyGate } from './energyGate';
import { TranscriptMerger } from './merge';
import { primaryLanguage } from './tiers';
import { chunksToWords, type PackRunner } from './recognizer';
import { UtteranceSegmenter, type SegmenterEvent, type SegmenterOptions, type UtteranceInfo } from './segmenter';

/** A model-based speech classifier (Silero, `@dc/analysis` `createSpeechDetector`), injected without a dependency. */
export type SpeechDetector = {
  /** resolves once the model is loaded */
  readonly ready: Promise<unknown>;
  /** is there speech at this frame? Called with consecutive frames, one at a time. */
  detect(frame: Float32Array, startSample: number): Promise<boolean>;
  close(): void;
};

/** frames waiting for the detector (20 ms each, 30 s); newer audio is dropped beyond this */
const MAX_DETECT_BACKLOG = 1500;

export type LocalSessionOptions = {
  source: Pick<AudioSourceHandle, 'subscribe'>;
  language: string;
  interim: PackRunner;
  final: PackRunner;
  /** decides what is speech; without one (or when it fails) the adaptive energy gate does, which noise can fool */
  detector?: SpeechDetector;
  wordTimestamps: boolean;
  signal: AbortSignal;
  segmenter?: SegmenterOptions;
  maxFinalBacklog?: number;
  /** diagnostics: every finished decode (also shown in the developer console of the app when `localStorage.dc.debug` is set) */
  onDecode?: (d: { role: 'interim' | 'final'; audioMs: number; decodeMs: number; turnaroundMs: number }) => void;
  /** wait this long for running final decodes on `close()` (default 6 s) */
  drainMs?: number;
};

type StatusState = Extract<SttEvent, { type: 'status' }>['state'];

export class LocalSession implements SttSession {
  readonly events: AsyncIterable<SttEvent>;

  private readonly channel = new AsyncChannel<SttEvent>();
  private readonly merger = new TranscriptMerger();
  private readonly segmenter: UtteranceSegmenter;
  private readonly gate = createEnergyGate();
  private readonly language: string;
  private readonly maxBacklog: number;
  private readonly inflight = new Set<Promise<void>>();
  private readonly begun = new Set<number>();
  private unsubscribeAudio: (() => void) | undefined;
  private detector: SpeechDetector | undefined;
  /** frames pass through the detector in order */
  private classified: Promise<void> = Promise.resolve();
  private backlog = 0;
  private stopped = false;
  private baseSample: number | undefined;
  private live = false;
  private closed = false;
  private closing: Promise<void> | undefined;

  private readonly onAbort = (): void => {
    void this.close(true);
  };

  constructor(private readonly o: LocalSessionOptions) {
    this.events = this.channel;
    this.language = primaryLanguage(o.language);
    this.maxBacklog = o.maxFinalBacklog ?? 3;
    this.segmenter = new UtteranceSegmenter((ev, info) => this.onSegment(ev, info), o.segmenter);
  }

  start(): void {
    this.status('connecting');
    if (this.o.signal.aborted) {
      void this.close(true);
      return;
    }
    this.o.signal.addEventListener('abort', this.onAbort, { once: true });
    this.detector = this.o.detector;
    this.unsubscribeAudio = this.o.source.subscribe((frame, startSample) => {
      this.baseSample ??= startSample;
      if (!this.o.detector) this.segmenter.push(frame, startSample, this.loud(frame));
      else this.detectThenPush(frame.slice(), startSample);
    });
    // a detector that fails to load is replaced by the energy gate at the first frame
    const detectorLoaded = this.detector?.ready.catch(() => undefined);
    Promise.all([this.o.interim.ready, this.o.final.ready, detectorLoaded]).then(
      () => {
        if (this.closed) return;
        this.live = true;
        this.status('live');
      },
      (e) => this.fail(e),
    );
  }

  close(immediate = false): Promise<void> {
    this.closing ??= this.shutdown(immediate);
    return this.closing;
  }

  // ───────────────────────── speech detection ─────────────────────────

  private loud(frame: Float32Array): boolean {
    return this.gate(frame, (frame.length * 1000) / 16000);
  }

  private detectThenPush(frame: Float32Array, startSample: number): void {
    if (this.backlog >= MAX_DETECT_BACKLOG) return;
    this.backlog++;
    this.classified = this.classified.then(async () => {
      this.backlog--;
      if (this.stopped) return;
      let speech: boolean | undefined;
      if (this.detector) {
        try {
          speech = await this.detector.detect(frame, startSample);
        } catch (e) {
          if (this.stopped) return;
          console.warn('[whisper-local] speech detector failed, using the loudness gate:', e);
          this.detector.close();
          this.detector = undefined;
        }
      }
      if (!this.stopped) this.segmenter.push(frame, startSample, speech ?? this.loud(frame));
    });
  }

  // ───────────────────────── segmenter events → decodes ─────────────────────────

  private ms(sampleMs: number): number {
    return Math.max(0, Math.round(sampleMs - (this.baseSample ?? 0) / 16));
  }

  private onSegment(ev: SegmenterEvent, info: UtteranceInfo): void {
    if (this.closed) return;
    if (ev.type !== 'discard' && !this.begun.has(info.utt)) {
      this.begun.add(info.utt);
      this.merger.begin(info.utt, this.ms(ev.t0), info.continuation);
    }
    switch (ev.type) {
      case 'interim':
        this.decodeInterim(ev);
        return;
      case 'final':
        this.decodeFinal(ev);
        return;
      case 'discard': {
        const out = this.merger.discard(ev.utt);
        if (out) this.channel.push(out);
        this.begun.delete(ev.utt);
      }
    }
  }

  private track(p: Promise<void>): void {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private decodeInterim(ev: Extract<SegmenterEvent, { type: 'interim' }>): void {
    const runner = this.o.interim;
    if (!this.live || runner.pending > 0) return;
    const asked = performance.now();
    const audioMs = Math.round(ev.audio.length / 16);
    this.track(
      runner
        .transcribe(ev.audio, this.language, false)
        .then((r) => {
          this.o.onDecode?.({ role: 'interim', audioMs, decodeMs: r.decodeMs, turnaroundMs: Math.round(performance.now() - asked) });
          const out = this.merger.interim(ev.utt, ev.seq, r.text, this.ms(ev.t1));
          if (out && !this.closed) this.channel.push(out);
        })
        .catch((e) => this.decodeFailed(e)),
    );
  }

  private decodeFinal(ev: Extract<SegmenterEvent, { type: 'final' }>): void {
    const runner = this.o.final;
    const t0 = this.ms(ev.t0);
    const t1 = this.ms(ev.t1);
    this.begun.delete(ev.utt);
    if (runner.pending >= this.maxBacklog && this.merger.shown(ev.utt) !== '') {
      const out = this.merger.final(ev.utt, { text: '', t1, speechMs: ev.speechMs });
      if (out) this.channel.push(out);
      return;
    }
    const asked = performance.now();
    const audioMs = Math.round(ev.audio.length / 16);
    this.track(
      runner
        .transcribe(ev.audio, this.language, this.o.wordTimestamps)
        .then((r) => {
          this.o.onDecode?.({ role: 'final', audioMs, decodeMs: r.decodeMs, turnaroundMs: Math.round(performance.now() - asked) });
          const out = this.merger.final(ev.utt, { text: r.text, words: this.o.wordTimestamps ? chunksToWords(r.chunks, t0) : undefined, t1, speechMs: ev.speechMs });
          if (out && !this.closed) this.channel.push(out);
        })
        .catch((e) => {
          const out = this.merger.final(ev.utt, { text: '', t1, speechMs: ev.speechMs });
          if (out) this.channel.push(out);
          this.decodeFailed(e);
        }),
    );
  }

  private decodeFailed(e: unknown): void {
    if (this.closed) return;
    const err = toError(e);
    if (err instanceof SttError && err.fatal) {
      this.fail(err);
      return;
    }
    this.channel.push({ type: 'error', fatal: false, message: err.message, code: err instanceof SttError ? err.code : 'decode-failed' });
  }

  // ───────────────────────── teardown ─────────────────────────

  private status(state: StatusState): void {
    this.channel.push({ type: 'status', state });
  }

  private fail(e: unknown): void {
    if (this.closed) return;
    const err = toError(e);
    this.channel.push({ type: 'error', fatal: true, message: err.message, code: err instanceof SttError ? err.code : 'model-load-failed' });
    void this.close(true);
  }

  private async shutdown(immediate: boolean): Promise<void> {
    this.o.signal.removeEventListener('abort', this.onAbort);
    this.unsubscribeAudio?.();
    if (!immediate && this.live) {
      const { promise: drain, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, this.o.drainMs ?? 6000);
      await Promise.race([this.classified, drain]);
      this.stopped = true;
      this.segmenter.flush();
      await Promise.race([Promise.allSettled([...this.inflight]), drain]);
    }
    this.stopped = true;
    this.detector?.close();
    this.closed = true;
    for (const out of this.merger.flush()) this.channel.push(out);
    this.channel.push({ type: 'status', state: 'closed' });
    this.channel.close();
    this.o.interim.release();
    if (this.o.final !== this.o.interim) this.o.final.release();
  }
}
