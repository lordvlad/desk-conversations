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

/** Structural copy of P3's `VoiceActivity` (`@dc/analysis`) so a Silero VAD can be injected without a dependency. */
export type VoiceActivityLike = {
  subscribe(cb: (f: { t: number; speech: boolean; p: number; rms: number }) => void): () => void;
  close(): void;
};

export type LocalSessionOptions = {
  source: Pick<AudioSourceHandle, 'subscribe'>;
  language: string;
  interim: PackRunner;
  final: PackRunner;
  /** per-frame speech classifier, e.g. Silero; defaults to the adaptive energy gate */
  vad?: VoiceActivityLike;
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
  private unsubscribeVad: (() => void) | undefined;
  private vadSpeech = false;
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
    if (this.o.vad) {
      this.unsubscribeVad = this.o.vad.subscribe((f) => {
        this.vadSpeech = f.speech;
      });
    }
    this.unsubscribeAudio = this.o.source.subscribe((frame, startSample) => {
      this.baseSample ??= startSample;
      const speech = this.o.vad ? this.vadSpeech : this.gate(frame, (frame.length * 1000) / 16000);
      this.segmenter.push(frame, startSample, speech);
    });
    Promise.all([this.o.interim.ready, this.o.final.ready]).then(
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
    this.unsubscribeVad?.();
    this.o.vad?.close();
    if (!immediate && this.live) {
      this.segmenter.flush();
      const drain = new Promise<void>((resolve) => setTimeout(resolve, this.o.drainMs ?? 6000));
      await Promise.race([Promise.allSettled([...this.inflight]), drain]);
    }
    this.closed = true;
    for (const out of this.merger.flush()) this.channel.push(out);
    this.channel.push({ type: 'status', state: 'closed' });
    this.channel.close();
    this.o.interim.release();
    if (this.o.final !== this.o.interim) this.o.final.release();
  }
}
