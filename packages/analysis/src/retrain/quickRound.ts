import type { QuickRoundState } from '../speakers/contracts';

/** default amount of clean speech collected per person in a quick round (§5.6) */
export const QUICK_ROUND_TARGET_MS = 6000;

export type QuickRoundResult = {
  /** speakers that reached the target, in order */
  done: string[];
  /** speakers that were skipped, or still queued when the round was cancelled */
  skipped: string[];
  cancelled: boolean;
};

export type QuickRoundOptions = {
  /** clean speech per person (ms), default `QUICK_ROUND_TARGET_MS` */
  targetMs?: number;
  /** a person reached the target */
  onSpeakerDone?: (speakerId: string) => void;
  /** the queue is empty (all done / skipped) or the round was cancelled */
  onFinished?: (result: QuickRoundResult) => void;
};

/**
 * In-session quick re-training round (§5.6 "Now"): a queue of speakers who each speak ~6 s while captions keep
 * running. The caller decides what counts as clean speech and feeds only that through `feedSpeech(ms)` (VAD speech
 * while the quality tracker says `ok` and the audio is attributed to the current person).
 */
export class QuickRound {
  private readonly targetMs: number;
  private readonly onSpeakerDone: ((speakerId: string) => void) | undefined;
  private readonly onFinished: ((result: QuickRoundResult) => void) | undefined;
  private readonly listeners = new Set<(s: QuickRoundState) => void>();
  private queue: string[] = [];
  private done: string[] = [];
  private skipped: string[] = [];
  private collectedMs = 0;
  private active = false;

  constructor(opts: QuickRoundOptions = {}) {
    this.targetMs = opts.targetMs !== undefined && opts.targetMs > 0 ? opts.targetMs : QUICK_ROUND_TARGET_MS;
    this.onSpeakerDone = opts.onSpeakerDone;
    this.onFinished = opts.onFinished;
  }

  /** a fresh snapshot */
  get state(): QuickRoundState {
    const current = this.queue[0];
    const s: QuickRoundState = {
      active: this.active,
      queue: [...this.queue],
      collectedMs: this.collectedMs,
      targetMs: this.targetMs,
      done: [...this.done],
    };
    if (current !== undefined) s.current = current;
    return s;
  }

  /**
   * Starts a round for exactly these speakers (duplicates dropped, order kept). A running round is cancelled first.
   * Returns false (and stays idle) for an empty list.
   */
  start(speakerIds: readonly string[]): boolean {
    if (this.active) this.cancel();
    const ids = [...new Set(speakerIds)];
    this.done = [];
    this.skipped = [];
    this.collectedMs = 0;
    if (ids.length === 0) {
      this.queue = [];
      this.active = false;
      this.emit();
      return false;
    }
    this.queue = ids;
    this.active = true;
    this.emit();
    return true;
  }

  /** adds clean speech (ms) for the current person; excess beyond the target is discarded (never leaks to the next person) */
  feedSpeech(ms: number): void {
    if (!this.active || !(ms > 0) || !Number.isFinite(ms)) return;
    const current = this.queue[0];
    if (current === undefined) return;
    this.collectedMs = Math.min(this.targetMs, this.collectedMs + ms);
    if (this.collectedMs < this.targetMs) {
      this.emit();
      return;
    }
    this.queue.shift();
    this.done.push(current);
    this.collectedMs = 0;
    this.onSpeakerDone?.(current);
    this.advance(false);
  }

  /** gives up on the current person (not here / does not want to) and moves on */
  skip(): void {
    if (!this.active) return;
    const current = this.queue.shift();
    if (current === undefined) return;
    this.skipped.push(current);
    this.collectedMs = 0;
    this.advance(false);
  }

  /** ends the round; everyone still queued counts as skipped */
  cancel(): void {
    if (!this.active) return;
    this.skipped.push(...this.queue);
    this.queue = [];
    this.collectedMs = 0;
    this.advance(true);
  }

  subscribe(cb: (s: QuickRoundState) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private advance(cancelled: boolean): void {
    if (this.queue.length === 0) {
      this.active = false;
      this.emit();
      this.onFinished?.({ done: [...this.done], skipped: [...this.skipped], cancelled });
      return;
    }
    this.emit();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const s = this.state;
    for (const cb of [...this.listeners]) cb(s);
  }
}
