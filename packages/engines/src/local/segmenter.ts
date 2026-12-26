/**
 * Utterance segmenter: turns a stream of 16 kHz PCM frames plus a per-frame speech flag into decode requests for the
 * pseudo-streaming recogniser.
 *
 * - While someone speaks it emits `interim` requests with the *whole* utterance so far, every `interimEveryMs`.
 * - `endSilenceMs` of silence closes the utterance with a `final` request (trailing silence trimmed).
 * - An utterance reaching `maxUtteranceMs` is cut at the quietest ~100 ms of its last 4 s and continues in a new
 *   utterance that starts `overlapMs` before the cut (`continuation`); the text merger removes the doubled words.
 * - Bursts shorter than `minSpeechMs` (clicks, coughs) are discarded.
 *
 * All time values are derived from sample counts, never from a wall clock, so the logic is deterministic.
 */

export const SAMPLE_RATE = 16000;

export type SegmenterOptions = {
  preRollMs?: number;
  endSilenceMs?: number;
  minSpeechMs?: number;
  maxUtteranceMs?: number;
  overlapMs?: number;
  interimEveryMs?: number;
  firstInterimMs?: number;
  /** trailing silence kept after the last speech frame of a final utterance */
  tailMs?: number;
};

export type SegmenterEvent =
  | { type: 'interim'; utt: number; seq: number; audio: Float32Array; t0: number; t1: number }
  | { type: 'final'; utt: number; audio: Float32Array; t0: number; t1: number; reason: 'silence' | 'max-length' | 'flush'; speechMs: number }
  | { type: 'discard'; utt: number };

export type UtteranceInfo = { utt: number; continuation: boolean };

const DEFAULTS: Required<SegmenterOptions> = {
  preRollMs: 320,
  endSilenceMs: 650,
  minSpeechMs: 240,
  maxUtteranceMs: 20_000,
  overlapMs: 400,
  interimEveryMs: 500,
  firstInterimMs: 400,
  tailMs: 240,
};

const msToSamples = (ms: number): number => Math.round((ms * SAMPLE_RATE) / 1000);
const samplesToMs = (n: number): number => (n * 1000) / SAMPLE_RATE;

export class UtteranceSegmenter {
  private readonly o: Required<SegmenterOptions>;
  private readonly emit: (ev: SegmenterEvent, info: UtteranceInfo) => void;

  /** idle: ring of recent frames */
  private preRoll: { frame: Float32Array; start: number; speech: boolean }[] = [];
  private preRollSamples = 0;

  private speaking = false;
  private utt = 0;
  private continuation = false;
  private buf = new Float32Array(SAMPLE_RATE * 4);
  private len = 0;
  /** source sample index of buf[0] */
  private startSample = 0;
  /** rms per 20 ms frame (for choosing a cut point) and whether the frame was speech */
  private frameRms: number[] = [];
  private frameSpeech: boolean[] = [];
  private frameSamples: number[] = [];
  private speechSamples = 0;
  private silenceSamples = 0;
  private lastSpeechEnd = 0;
  private lastInterimAt = 0;
  /** buffer length when the last interim was requested (no new interim without new speech) */
  private lastInterimLen = 0;
  private seq = 0;

  constructor(emit: (ev: SegmenterEvent, info: UtteranceInfo) => void, options: SegmenterOptions = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.emit = emit;
  }

  /** `frame` is copied; `startSample` is the absolute sample index of `frame[0]`. */
  push(frame: Float32Array, startSample: number, speech: boolean): void {
    if (!this.speaking) {
      this.pushIdle(frame, startSample, speech);
      return;
    }
    this.append(frame, startSample, speech);
    this.afterFrame(startSample + frame.length);
  }

  /** Ends a running utterance (source stopped/paused). */
  flush(): void {
    if (!this.speaking) return;
    this.finish('flush', this.len);
  }

  get active(): boolean {
    return this.speaking;
  }

  private pushIdle(frame: Float32Array, startSample: number, speech: boolean): void {
    this.preRoll.push({ frame: frame.slice(), start: startSample, speech });
    this.preRollSamples += frame.length;
    const keep = msToSamples(this.o.preRollMs);
    while (this.preRoll.length > 1 && this.preRollSamples - this.preRoll[0]!.frame.length >= keep) {
      this.preRollSamples -= this.preRoll.shift()!.frame.length;
    }
    if (!speech) return;
    // onset: start an utterance seeded with the pre-roll (which ends with this speech frame)
    this.begin(false);
    this.startSample = this.preRoll[0]!.start;
    this.lastInterimAt = this.startSample;
    for (const p of this.preRoll) this.append(p.frame, p.start, p.speech);
    this.preRoll = [];
    this.preRollSamples = 0;
    this.afterFrame(startSample + frame.length);
  }

  private begin(continuation: boolean): void {
    this.speaking = true;
    this.utt++;
    this.continuation = continuation;
    this.len = 0;
    this.frameRms = [];
    this.frameSpeech = [];
    this.frameSamples = [];
    this.speechSamples = 0;
    this.silenceSamples = 0;
    this.seq = 0;
    this.lastSpeechEnd = 0;
    this.lastInterimAt = 0;
    this.lastInterimLen = 0;
  }

  /** the consumer needs to know whether the utterance it receives continues a forced split */
  private info(): UtteranceInfo {
    return { utt: this.utt, continuation: this.continuation };
  }

  private append(frame: Float32Array, start: number, speech: boolean): void {
    if (this.len === 0) this.startSample = start;
    if (this.len + frame.length > this.buf.length) {
      const grown = new Float32Array(Math.max(this.buf.length * 2, this.len + frame.length));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    this.buf.set(frame, this.len);
    this.len += frame.length;
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
    this.frameRms.push(Math.sqrt(sum / Math.max(1, frame.length)));
    this.frameSpeech.push(speech);
    this.frameSamples.push(frame.length);
    if (speech) {
      this.speechSamples += frame.length;
      this.silenceSamples = 0;
      this.lastSpeechEnd = this.len;
    } else {
      this.silenceSamples += frame.length;
    }
  }

  private afterFrame(endSample: number): void {
    const o = this.o;
    if (this.silenceSamples >= msToSamples(o.endSilenceMs)) {
      this.finish('silence', Math.min(this.len, this.lastSpeechEnd + msToSamples(o.tailMs)));
      return;
    }
    if (this.len >= msToSamples(o.maxUtteranceMs)) {
      this.forceSplit();
      return;
    }
    if (
      this.speechSamples >= msToSamples(o.firstInterimMs) &&
      endSample - this.lastInterimAt >= msToSamples(o.interimEveryMs) &&
      this.lastSpeechEnd > this.lastInterimLen
    ) {
      this.lastInterimAt = endSample;
      this.lastInterimLen = this.len;
      this.emit(
        {
          type: 'interim',
          utt: this.utt,
          seq: ++this.seq,
          audio: this.buf.slice(0, this.len),
          t0: samplesToMs(this.startSample),
          t1: samplesToMs(this.startSample + this.len),
        },
        this.info(),
      );
    }
  }

  private finish(reason: 'silence' | 'flush', end: number): void {
    const info = this.info();
    if (samplesToMs(this.speechSamples) < this.o.minSpeechMs) {
      this.emit({ type: 'discard', utt: this.utt }, info);
    } else {
      this.emit(
        {
          type: 'final',
          utt: this.utt,
          audio: this.buf.slice(0, end),
          t0: samplesToMs(this.startSample),
          t1: samplesToMs(this.startSample + end),
          reason,
          speechMs: samplesToMs(this.speechSamples),
        },
        info,
      );
    }
    this.speaking = false;
    this.len = 0;
    this.preRoll = [];
    this.preRollSamples = 0;
  }

  /** Cuts at the quietest 100 ms of the last 4 s, emits the head as final and continues with `overlapMs` of overlap. */
  private forceSplit(): void {
    const cut = this.findCut();
    const info = this.info();
    const headSpeech = this.speechBefore(cut);
    this.emit(
      {
        type: 'final',
        utt: this.utt,
        audio: this.buf.slice(0, cut),
        t0: samplesToMs(this.startSample),
        t1: samplesToMs(this.startSample + cut),
        reason: 'max-length',
        speechMs: samplesToMs(headSpeech),
      },
      info,
    );
    const from = Math.max(0, cut - msToSamples(this.o.overlapMs));
    const tail = this.buf.slice(from, this.len);
    const tailStart = this.startSample + from;
    const tailFrames = this.framesFrom(from);
    this.begin(true);
    this.startSample = tailStart;
    // re-append the carried audio frame by frame so energy/speech bookkeeping stays per frame
    let off = 0;
    for (const f of tailFrames) {
      this.append(tail.subarray(off, off + f.samples), tailStart + off, f.speech);
      off += f.samples;
    }
    this.lastInterimAt = tailStart + this.len;
    this.lastInterimLen = this.len;
  }

  private framesFrom(sample: number): { samples: number; speech: boolean }[] {
    const out: { samples: number; speech: boolean }[] = [];
    let pos = 0;
    for (let i = 0; i < this.frameSamples.length; i++) {
      const n = this.frameSamples[i]!;
      if (pos >= sample) out.push({ samples: n, speech: this.frameSpeech[i]! });
      else if (pos + n > sample) out.push({ samples: pos + n - sample, speech: this.frameSpeech[i]! });
      pos += n;
    }
    return out;
  }

  private speechBefore(cut: number): number {
    let pos = 0;
    let s = 0;
    for (let i = 0; i < this.frameSamples.length && pos < cut; i++) {
      const n = Math.min(this.frameSamples[i]!, cut - pos);
      if (this.frameSpeech[i]) s += n;
      pos += this.frameSamples[i]!;
    }
    return s;
  }

  private findCut(): number {
    const window = msToSamples(4000);
    const block = Math.max(1, Math.round(100 / 20)); // frames per 100 ms
    const first = Math.max(0, this.frameRms.length - Math.floor(window / 320));
    let best = this.len;
    let bestRms = Infinity;
    let pos = 0;
    const starts: number[] = [];
    for (const n of this.frameSamples) {
      starts.push(pos);
      pos += n;
    }
    for (let i = Math.max(first, 1); i + block <= this.frameRms.length - 1; i++) {
      let sum = 0;
      for (let j = i; j < i + block; j++) sum += this.frameRms[j]!;
      const mean = sum / block;
      if (mean < bestRms) {
        bestRms = mean;
        best = starts[i + (block >> 1)]!;
      }
    }
    return Math.min(this.len, Math.max(msToSamples(1000), best));
  }
}
