import {
  QualityTracker,
  QuickRound,
  type FusionEngineApi,
  type QuickRoundState,
  type VoiceFrame,
} from '@dc/analysis';

/** One VAD frame is 32 ms of audio. */
const FRAME_MS = 32;

export type QuickRoundHooks = {
  onState(state: QuickRoundState): void;
  /** ids of the people who completed their ~6 s (called once per round that completed at least one person) */
  onFinished(speakerIds: string[]): void;
};

/**
 * In-session quick round (§5.6 "Now"). While a person is "current", the fusion engine credits every window to them
 * (`forceSpeaker`, recency-weighted, segments over those windows become manual p = 1) and VAD speech frames of
 * acceptable quality count toward the 6 s target. Captions keep running the whole time.
 */
export class QuickRoundController {
  private round: QuickRound | undefined;
  private readonly quality = new QualityTracker();
  private unsub: (() => void) | undefined;

  constructor(
    private readonly fusion: FusionEngineApi,
    private readonly hooks: QuickRoundHooks,
  ) {}

  isActive(): boolean {
    return this.round?.state.active === true;
  }

  start(speakerIds: readonly string[]): void {
    this.cancel();
    this.quality.reset();
    const round = new QuickRound({
      onFinished: (result) => {
        this.fusion.forceSpeaker(undefined);
        this.unsub?.();
        this.unsub = undefined;
        if (result.done.length > 0) this.hooks.onFinished(result.done);
      },
    });
    this.round = round;
    this.unsub = round.subscribe((state) => {
      this.fusion.forceSpeaker(state.active ? state.current : undefined);
      this.hooks.onState(state);
    });
    round.start(speakerIds);
  }

  cancel(): void {
    this.round?.cancel();
    this.round = undefined;
  }

  skip(): void {
    this.round?.skip();
  }

  /** every analysis frame of every attributed source */
  onFrame(frame: VoiceFrame): void {
    if (!this.isActive()) return;
    this.quality.feedFrame(frame);
    // background noise is often exactly why the round was suggested, so only a too-quiet voice does not count
    if (frame.speech && this.quality.feedback().state !== 'tooQuiet') this.round?.feedSpeech(FRAME_MS);
  }
}
