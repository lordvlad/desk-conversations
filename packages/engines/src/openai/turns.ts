/**
 * Client-side turn segmentation for the OpenAI transcription models that have no server VAD (`gpt-live-transcribe`,
 * `gpt-transcribe`): the client appends audio and commits each turn itself.
 *
 * {@link TurnSegmenter} is pure (no timers, no I/O). It is fed 16 kHz mono Float32 audio of any chunk size with the
 * absolute source sample index of the chunk, cuts it into 20 ms analysis frames and returns what to send:
 *
 * - **only speech is sent** (cost: the realtime models bill per audio minute): the pre-roll (300 ms before the
 *   detected onset), the speech itself and a short tail (200 ms of silence after the last speech). Longer pauses
 *   inside a turn are skipped; when speech resumes, the up-to-300 ms of audio just before it is sent again as context.
 * - a turn is **committed** after `silenceMs` without speech or once it is `maxTurnMs` long (the next frames then
 *   open a new turn), and on {@link TurnSegmenter.flush}.
 * - a turn with less than {@link MIN_TURN_SAMPLES} (125 ms) of audio is **discarded** instead of committed: OpenAI
 *   rejects commits of less than 100 ms of audio (`input_audio_buffer_commit_empty`, "Expected at least 100ms of
 *   audio"; the minimum is only stated in the error message, not in the reference docs).
 *
 * Voice activity detection (energy VAD with an adaptive noise floor, all levels in dBFS of the 20 ms frame RMS):
 *
 * - noise floor = minimum frame level of the last 3 s (6 sub-windows of 0.5 s) — speech pauses are enough to track
 *   the room noise — smoothed (falls with weight 0.3 per frame, rises with 0.01, i.e. a 2 s time constant) and
 *   clamped to [-80, -40] dB. The first 10 frames (200 ms) calibrate it quickly (weight 0.3 in both directions) and
 *   are never classified as speech (the pre-roll still delivers them if speech starts right away).
 * - a frame is *speech* when its level exceeds `max(-48 dB, floor + 9 dB)`; once speech was seen (or while a turn is
 *   being sent) the lower hysteresis threshold `max(-52 dB, floor + 6 dB)` applies.
 * - a turn opens after {@link ONSET_FRAMES} consecutive speech frames (60 ms), which rejects clicks and keyboard taps.
 */

export const SAMPLE_RATE = 16000;
/** analysis frame: 20 ms */
export const FRAME_SAMPLES = 320;
const FRAME_MS = 20;
const SAMPLES_PER_MS = 16;

/** Audio before the onset that is sent along with a turn (ms). */
export const DEFAULT_PRE_ROLL_MS = 300;
/** Silence after the last speech that is still sent (ms). */
export const DEFAULT_TAIL_MS = 200;
/** Consecutive speech frames that open a turn. */
export const ONSET_FRAMES = 3;
/** Shorter turns are discarded (the API needs ≥ 100 ms; margin for resampling rounding). */
export const MIN_TURN_SAMPLES = 2000;

/** VAD thresholds, see the file header. */
export const VAD = {
  onsetAbsDb: -48,
  offsetAbsDb: -52,
  onsetMarginDb: 9,
  offsetMarginDb: 6,
  initialFloorDb: -60,
  floorMinDb: -80,
  floorMaxDb: -40,
  warmupFrames: 10,
  subWindowFrames: 25,
  subWindows: 6,
  floorFall: 0.3,
  floorRise: 0.01,
} as const;

export type TurnOptions = {
  /** silence that ends a turn */
  silenceMs: number;
  /** a turn is committed once it is this long */
  maxTurnMs: number;
  preRollMs?: number;
  tailMs?: number;
};

export type TurnAction =
  /** a turn begins; `startSample` is the first sample of the detected speech (source timeline) */
  | { kind: 'start'; turn: number; startSample: number }
  /** audio to append to the provider's input buffer (a private copy; consecutive actions of a turn may skip silence) */
  | { kind: 'audio'; turn: number; pcm: Float32Array; startSample: number }
  /** the buffered audio of the turn is complete; `t0Sample`/`t1Sample` bound its speech on the source timeline */
  | { kind: 'commit'; turn: number; reason: 'silence' | 'max' | 'flush'; t0Sample: number; t1Sample: number }
  /** the turn was too short to commit: clear the provider's input buffer */
  | { kind: 'discard'; turn: number };

type Frame = { pcm: Float32Array; start: number };

type Turn = { id: number; t0Sample: number; sentSamples: number; lastVoicedEnd: number };

/** Level of `frame` in dBFS (RMS), floored at -100 dB. */
export function frameDb(frame: Float32Array): number {
  if (frame.length === 0) return -100;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i]!;
    sum += v * v;
  }
  return Math.max(-100, 20 * Math.log10(Math.sqrt(sum / frame.length) + 1e-9));
}

export class TurnSegmenter {
  private readonly silenceSamples: number;
  private readonly maxTurnSamples: number;
  private readonly tailSamples: number;
  private readonly ringFrames: number;

  private leftover = new Float32Array(0);
  private leftoverStart = 0;

  private floorDb: number = VAD.initialFloorDb;
  private frameCount = 0;
  private subMin = Infinity;
  private subCount = 0;
  private readonly subMins: number[] = [];

  private voicedRun = 0;
  private voicedRunStart = 0;

  private ring: Frame[] = [];
  private turn: Turn | undefined;
  private sending = false;
  private quietSamples = 0;
  private turnCounter = 0;

  constructor(opts: TurnOptions) {
    this.silenceSamples = Math.round(opts.silenceMs * SAMPLES_PER_MS);
    this.maxTurnSamples = Math.round(opts.maxTurnMs * SAMPLES_PER_MS);
    this.tailSamples = Math.round((opts.tailMs ?? DEFAULT_TAIL_MS) * SAMPLES_PER_MS);
    this.ringFrames = Math.max(0, Math.ceil((opts.preRollMs ?? DEFAULT_PRE_ROLL_MS) / FRAME_MS));
  }

  /** `true` while a turn is open (audio was sent and no commit/discard followed yet). */
  get isOpen(): boolean {
    return this.turn !== undefined;
  }

  /** Current noise floor estimate in dBFS (diagnostics/tests). */
  get noiseFloorDb(): number {
    return this.floorDb;
  }

  push(chunk: Float32Array, startSample: number): TurnAction[] {
    const actions: TurnAction[] = [];
    let data = chunk;
    let start = startSample;
    if (this.leftover.length > 0) {
      data = new Float32Array(this.leftover.length + chunk.length);
      data.set(this.leftover);
      data.set(chunk, this.leftover.length);
      start = this.leftoverStart;
    }
    let offset = 0;
    while (data.length - offset >= FRAME_SAMPLES) {
      this.processFrame(data.subarray(offset, offset + FRAME_SAMPLES), start + offset, actions);
      offset += FRAME_SAMPLES;
    }
    this.leftover = data.slice(offset);
    this.leftoverStart = start + offset;
    return actions;
  }

  /** Ends the open turn (commit, or discard when too short) and resets the segmenter for new audio. */
  flush(): TurnAction[] {
    const actions: TurnAction[] = [];
    if (this.turn) this.finishTurn('flush', actions);
    this.leftover = new Float32Array(0);
    this.ring = [];
    this.voicedRun = 0;
    this.quietSamples = 0;
    return actions;
  }

  // ───────────────────────── internals ─────────────────────────

  private processFrame(view: Float32Array, start: number, actions: TurnAction[]): void {
    const db = frameDb(view);
    const voiced = this.classify(db);
    this.updateFloor(db);

    if (voiced) {
      if (this.voicedRun === 0) this.voicedRunStart = start;
      this.voicedRun++;
    } else {
      this.voicedRun = 0;
    }
    const frame: Frame = { pcm: view.slice(), start };
    const end = start + FRAME_SAMPLES;

    const turn = this.turn;
    if (!turn) {
      this.pushRing(frame);
      if (this.voicedRun >= ONSET_FRAMES) this.openTurn(end, actions);
      return;
    }

    const speech = voiced && (this.sending || this.voicedRun >= ONSET_FRAMES);
    if (speech) {
      this.quietSamples = 0;
      turn.lastVoicedEnd = end;
    } else {
      this.quietSamples += FRAME_SAMPLES;
    }

    if (this.sending) {
      this.emitAudio(turn, frame, actions);
      if (!speech && this.quietSamples >= this.tailSamples) this.sending = false;
    } else {
      this.pushRing(frame);
      if (speech) this.resumeSending(turn, actions);
    }

    if (this.quietSamples >= this.silenceSamples) this.finishTurn('silence', actions);
    else if (end - turn.t0Sample >= this.maxTurnSamples) this.finishTurn('max', actions);
  }

  private classify(db: number): boolean {
    if (this.frameCount < VAD.warmupFrames) return false;
    const inSpeech = this.voicedRun > 0 || this.sending;
    const threshold = inSpeech
      ? Math.max(VAD.offsetAbsDb, this.floorDb + VAD.offsetMarginDb)
      : Math.max(VAD.onsetAbsDb, this.floorDb + VAD.onsetMarginDb);
    return db > threshold;
  }

  private updateFloor(db: number): void {
    this.frameCount++;
    if (this.frameCount <= VAD.warmupFrames) {
      this.floorDb += (db - this.floorDb) * VAD.floorFall;
    } else {
      this.subMin = Math.min(this.subMin, db);
      this.subCount++;
      let target = this.subMin;
      for (const m of this.subMins) target = Math.min(target, m);
      this.floorDb += (target - this.floorDb) * (target < this.floorDb ? VAD.floorFall : VAD.floorRise);
      if (this.subCount >= VAD.subWindowFrames) {
        this.subMins.push(this.subMin);
        if (this.subMins.length > VAD.subWindows) this.subMins.shift();
        this.subMin = Infinity;
        this.subCount = 0;
      }
    }
    this.floorDb = Math.min(VAD.floorMaxDb, Math.max(VAD.floorMinDb, this.floorDb));
  }

  private pushRing(frame: Frame): void {
    // the pre-roll comes on top of the frames that made up the onset itself
    this.ring.push(frame);
    if (this.ring.length > this.ringFrames + ONSET_FRAMES) this.ring.shift();
  }

  private emitAudio(turn: Turn, frame: Frame, actions: TurnAction[]): void {
    turn.sentSamples += frame.pcm.length;
    actions.push({ kind: 'audio', turn: turn.id, pcm: frame.pcm, startSample: frame.start });
  }

  private openTurn(end: number, actions: TurnAction[]): void {
    // after a max-length commit the speech run began in the previous turn: this turn starts with the audio left in the ring
    const t0 = Math.max(this.voicedRunStart, this.ring[0]?.start ?? this.voicedRunStart);
    const turn: Turn = { id: ++this.turnCounter, t0Sample: t0, sentSamples: 0, lastVoicedEnd: end };
    this.turn = turn;
    this.quietSamples = 0;
    actions.push({ kind: 'start', turn: turn.id, startSample: turn.t0Sample });
    this.resumeSending(turn, actions);
  }

  /** Sends everything buffered in the ring (it only holds audio that was not sent yet) and goes live. */
  private resumeSending(turn: Turn, actions: TurnAction[]): void {
    for (const frame of this.ring) this.emitAudio(turn, frame, actions);
    this.ring = [];
    this.sending = true;
  }

  private finishTurn(reason: 'silence' | 'max' | 'flush', actions: TurnAction[]): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    this.sending = false;
    this.quietSamples = 0;
    if (turn.sentSamples < MIN_TURN_SAMPLES) {
      actions.push({ kind: 'discard', turn: turn.id });
      return;
    }
    actions.push({ kind: 'commit', turn: turn.id, reason, t0Sample: turn.t0Sample, t1Sample: turn.lastVoicedEnd });
  }
}
