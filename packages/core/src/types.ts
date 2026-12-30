/**
 * Shared domain types (DESIGN.md §4, §5.5, §8). Pure types plus tiny helpers; no runtime deps.
 *
 * Time base: every `t0`/`t1` in the app is **milliseconds since the session started**
 * (`Session.startedAt`), never wall-clock time.
 */

export type SourceKind = 'mic' | 'tab' | 'guest' | 'playback';

export type Word = { text: string; t0?: number; t1?: number; confidence?: number };

export type AttributionKind = 'source' | 'profile' | 'provider' | 'cluster' | 'manual';

/** §5.5 */
export type Candidate = {
  /** `'new'` = not any known/clustered speaker */
  speakerId: string | 'new';
  /** fused posterior, Σp = 1 over candidates */
  p: number;
  evidence: {
    source?: 'exact';
    profileCos?: number;
    providerLabel?: string;
    providerMapP?: number;
    clusterDist?: number;
    continuity?: number;
    /** embedding windows the segment spans */
    windows: number;
  };
};

export type Attribution = {
  /** sorted by p descending, top 4 kept */
  candidates: Candidate[];
  top: string;
  p1: number;
  /** p1 − p2 */
  margin: number;
};

/** Decrypted credential handed to an engine (§4). The at-rest form is `CredentialRecord`. */
export type Credential =
  | { kind: 'none' }
  | { kind: 'apiKey'; apiKey: string; extra?: Record<string, string> }
  | { kind: 'oauth'; accessToken: string; refreshToken?: string; expiresAt?: number; extra?: Record<string, string> };

export type ParticipantSide = 'left' | 'right' | 'center';

// ───────────────────────── §8 data model ─────────────────────────

export type Session = {
  id: string;
  title: string;
  /** epoch ms */
  startedAt: number;
  endedAt?: number;
  /** BCP-47 speech language */
  language: string;
  engineId: string;
  /** key into the persisted engine config map (settings store) */
  engineConfigRef: string;
  presetId: string;
  participantIds: string[];
  /** metered provider usage of a paid engine; `costUsd` is an estimate at list/override prices, absent when unpriced */
  billing?: { seconds: number; costUsd?: number };
};

export type Participant = {
  id: string;
  name: string;
  /** `#rrggbb` or `palette:<n>` (n-th colour of the active speaker palette) */
  color: string;
  /** emoji or short text; image avatars are future work */
  avatar?: string;
  side: ParticipantSide;
  isMe: boolean;
  aliases: string[];
  profileId?: string;
};

/** Runtime (decrypted) voice profile. Stored encrypted; see store `voiceProfiles` API. */
export type VoiceProfile = {
  id: string;
  name: string;
  centroid: Float32Array;
  /** bounded set of per-window embeddings */
  samples: Float32Array[];
  tauAccept: number;
  createdAt: number;
  updatedAt: number;
};

export type Source = {
  id: string;
  sessionId: string;
  kind: SourceKind;
  participantId?: string;
  label: string;
};

export type Segment = {
  id: string;
  sessionId: string;
  sourceId: string;
  speakerId?: string;
  providerSpeaker?: string;
  attribution: AttributionKind;
  candidates: Candidate[];
  p1: number;
  margin: number;
  text: string;
  words?: Word[];
  /** ms since session start */
  t0: number;
  t1: number;
  final: boolean;
  edited: boolean;
  /** engine-reported confidence 0..1 of a final result */
  confidence?: number;
};

export type RetrainEvent = {
  id: string;
  sessionId: string;
  at: number;
  trigger: 'lowRate' | 'confusedPair' | 'corrections' | 'newCluster';
  speakerIds: string[];
  action: 'now' | 'later' | 'dismissed';
  lowRateBefore: number;
  lowRateAfter?: number;
};

export type SoundEvent = {
  id: string;
  sessionId: string;
  sourceId: string;
  category: string;
  label: string;
  confidence: number;
  t0: number;
  t1: number;
};

/** At-rest credential row (AES-GCM). */
export type CredentialRecord = {
  id: string;
  engineId: string;
  kind: 'apiKey' | 'oauth';
  ciphertext: ArrayBuffer;
  iv: ArrayBuffer;
  createdAt: number;
  expiresAt?: number;
};

export type Preset = { id: string; name: string; appearance: AppearanceSettings };

// ───────────────────────── §7.3 appearance ─────────────────────────

export type ThemeSetting = 'light' | 'dark' | 'system' | 'hc-light' | 'hc-dark';
export type FontFamilySetting =
  | 'system'
  | 'atkinson'
  | 'inter'
  | 'lexend'
  | 'opendyslexic'
  | 'mono'
  | 'custom-google'
  | 'custom-local';
export type BubbleStyle = 'rounded' | 'square' | 'borderless' | 'outline';
export type DisplayMode = 'bubbles' | 'script' | 'big';
export type InterimStyle = 'italic' | 'dim' | 'dotted' | 'hidden';
export type TimestampMode = 'off' | 'turn' | 'bubble';
export type AutoScrollMode = 'always' | 'pause-on-scroll';
export type BackgroundType = 'solid' | 'gradient' | 'image';
export type SpeakerPalette = 'okabe-ito' | 'bright' | 'pastel';
export type SpeakerColorMode = 'tint' | 'fill' | 'accent-bar';

export type AppearanceSettings = {
  theme: ThemeSetting;
  displayMode: DisplayMode;
  fontFamily: FontFamilySetting;
  /** family name for `custom-google` */
  customGoogleFont: string;
  /** `assets` table id for `custom-local` */
  customFontAssetId: string;
  /** px, 14–120 */
  fontSize: number;
  /** unitless, 1–2.5 */
  lineHeight: number;
  /** em, -0.05–0.3 */
  letterSpacing: number;
  /** 300–900 step 100 */
  fontWeight: number;
  bubbleStyle: BubbleStyle;
  /** px 4–40 */
  bubblePadding: number;
  /** % of the transcript width, 40–100 */
  bubbleMaxWidth: number;
  /** px 0–40 */
  bubbleRadius: number;
  speakerPalette: SpeakerPalette;
  speakerColorMode: SpeakerColorMode;
  showNames: boolean;
  backgroundType: BackgroundType;
  /** `#rrggbb`, empty = theme default */
  backgroundColor: string;
  gradientFrom: string;
  gradientTo: string;
  /** deg 0–360 */
  gradientAngle: number;
  backgroundImageAssetId: string;
  /** 0–1: opacity of the gradient/image layer over the solid colour */
  backgroundOpacity: number;
  interimStyle: InterimStyle;
  lowConfidenceUnderline: boolean;
  timestamps: TimestampMode;
  autoScroll: AutoScrollMode;
  /** big-caption lines 1–3 */
  bigCaptionLines: 1 | 2 | 3;
  /** px, 32–240 */
  bigCaptionSize: number;
};
