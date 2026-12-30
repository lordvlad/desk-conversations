import type {
  AttributionKind,
  Candidate,
  Participant,
  Segment,
  Session,
  Source,
  SoundEvent,
} from '@dc/core';

export type SegmentPatch = Partial<
  Pick<
    Segment,
    | 'text'
    | 'words'
    | 't0'
    | 't1'
    | 'providerSpeaker'
    | 'confidence'
    | 'speakerId'
    | 'attribution'
    | 'candidates'
    | 'p1'
    | 'margin'
    | 'edited'
  >
>;

/**
 * The transcript op log. Every mutation of the live transcript is one of these; P5 broadcasts them
 * verbatim over the WebRTC data channel (§5.7) and guests `apply` them to their own store.
 */
export type TranscriptOp =
  | { op: 'append'; segment: Segment }
  | { op: 'update'; id: string; patch: SegmentPatch }
  | { op: 'finalize'; id: string; patch?: SegmentPatch }
  | {
      op: 'reattribute';
      ids: string[];
      speakerId: string | undefined;
      attribution: AttributionKind;
      candidates?: Candidate[];
      p1?: number;
      margin?: number;
    }
  /** retracts segments that turned out to be acoustic duplicates (cross-talk); the ids leave the transcript entirely */
  | { op: 'remove'; ids: string[] }
  | { op: 'soundEvent'; event: SoundEvent }
  | { op: 'participants'; participants: Participant[] }
  /** replaces everything (guest join / sharing re-enabled) */
  | { op: 'snapshot'; session?: Session; segments: Segment[]; soundEvents: SoundEvent[]; participants: Participant[]; sources?: Source[] }
  /** clears the view (sharing disabled / new session) */
  | { op: 'clear' };

export type OpOrigin = 'local' | 'remote';
export type TimelineRef = { kind: 'segment' | 'sound'; id: string };
