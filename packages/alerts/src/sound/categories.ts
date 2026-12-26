/**
 * The user-facing sound categories of §7.4, built from the 521 AudioSet classes YAMNet scores (indices follow
 * `yamnet_class_map.csv`). A category's score is the highest score among its classes.
 */

export const SOUND_CATEGORY_IDS = [
  'doorbell',
  'alarm',
  'phone',
  'baby',
  'dog',
  'laughter',
  'applause',
  'music',
  'distantSpeech',
] as const;
export type SoundCategoryId = (typeof SOUND_CATEGORY_IDS)[number];

export type SoundCategoryDef = {
  id: SoundCategoryId;
  /** AudioSet class indices that count towards this category */
  classes: readonly number[];
  /** optional finer label per class (i18n key suffix `alerts:sound.<category>.<sub>`) */
  sub?: Readonly<Record<number, string>>;
  /** urgent categories flash and vibrate when they start (if the user allows it) */
  urgent: boolean;
  defaultEnabled: boolean;
  /** score (0–1) a window needs to start an event */
  defaultThreshold: number;
  /** quiet time (ms) after the last detection before the event ends and a new one may start */
  defaultHoldMs: number;
  /** consecutive windows (~0.49 s apart) at/above the threshold before an event starts */
  confirmWindows: number;
};

/** YAMNet class indices used below (see yamnet_class_map.csv). */
export const CLASS = {
  speech: 0,
  childSpeech: 1,
  conversation: 2,
  laughter: 13,
  babyLaughter: 14,
  giggle: 15,
  bellyLaugh: 17,
  chuckle: 18,
  babyCry: 20,
  clapping: 58,
  cheering: 61,
  applause: 62,
  dog: 69,
  bark: 70,
  bowWow: 73,
  music: 132,
  carAlarm: 304,
  emergencyVehicle: 316,
  policeSiren: 317,
  ambulanceSiren: 318,
  fireEngineSiren: 319,
  door: 348,
  doorbell: 349,
  dingDong: 350,
  knock: 353,
  alarm: 382,
  telephone: 383,
  telephoneBell: 384,
  ringtone: 385,
  alarmClock: 389,
  siren: 390,
  civilDefenseSiren: 391,
  smokeDetector: 393,
  fireAlarm: 394,
} as const;

export const SOUND_CATEGORIES: readonly SoundCategoryDef[] = [
  {
    id: 'doorbell',
    classes: [CLASS.doorbell, CLASS.dingDong, CLASS.knock],
    sub: { [CLASS.doorbell]: 'bell', [CLASS.dingDong]: 'bell', [CLASS.knock]: 'knock' },
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.35,
    defaultHoldMs: 6000,
    confirmWindows: 1,
  },
  {
    id: 'alarm',
    classes: [
      CLASS.alarm,
      CLASS.alarmClock,
      CLASS.siren,
      CLASS.civilDefenseSiren,
      CLASS.smokeDetector,
      CLASS.fireAlarm,
      CLASS.carAlarm,
      CLASS.emergencyVehicle,
      CLASS.policeSiren,
      CLASS.ambulanceSiren,
      CLASS.fireEngineSiren,
    ],
    sub: {
      [CLASS.smokeDetector]: 'smoke',
      [CLASS.fireAlarm]: 'smoke',
      [CLASS.siren]: 'siren',
      [CLASS.civilDefenseSiren]: 'siren',
      [CLASS.emergencyVehicle]: 'siren',
      [CLASS.policeSiren]: 'siren',
      [CLASS.ambulanceSiren]: 'siren',
      [CLASS.fireEngineSiren]: 'siren',
    },
    urgent: true,
    defaultEnabled: true,
    defaultThreshold: 0.3,
    defaultHoldMs: 10000,
    confirmWindows: 1,
  },
  {
    id: 'phone',
    classes: [CLASS.telephone, CLASS.telephoneBell, CLASS.ringtone],
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.4,
    defaultHoldMs: 8000,
    confirmWindows: 1,
  },
  {
    id: 'baby',
    classes: [CLASS.babyCry],
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.4,
    defaultHoldMs: 15000,
    confirmWindows: 2,
  },
  {
    id: 'dog',
    classes: [CLASS.dog, CLASS.bark, CLASS.bowWow],
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.4,
    defaultHoldMs: 10000,
    confirmWindows: 1,
  },
  {
    id: 'laughter',
    classes: [CLASS.laughter, CLASS.babyLaughter, CLASS.giggle, CLASS.bellyLaugh, CLASS.chuckle],
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.4,
    defaultHoldMs: 8000,
    confirmWindows: 1,
  },
  {
    id: 'applause',
    classes: [CLASS.clapping, CLASS.cheering, CLASS.applause],
    urgent: false,
    defaultEnabled: true,
    defaultThreshold: 0.4,
    defaultHoldMs: 8000,
    confirmWindows: 2,
  },
  {
    id: 'music',
    classes: [CLASS.music],
    urgent: false,
    defaultEnabled: false,
    defaultThreshold: 0.6,
    defaultHoldMs: 30000,
    confirmWindows: 3,
  },
  {
    // Not an AudioSet class: YAMNet "speech" scores while the signal is faint (see DISTANT_SPEECH_MAX_RMS).
    id: 'distantSpeech',
    classes: [CLASS.speech, CLASS.conversation, CLASS.childSpeech],
    urgent: false,
    defaultEnabled: false,
    defaultThreshold: 0.5,
    defaultHoldMs: 20000,
    confirmWindows: 3,
  },
];

export const categoryDef = (id: SoundCategoryId): SoundCategoryDef => {
  const def = SOUND_CATEGORIES.find((c) => c.id === id);
  if (!def) throw new Error(`unknown sound category ${id}`);
  return def;
};

/**
 * "Speech in another room" = speech that is present but faint: the window's RMS is below this (≈ −40 dBFS) yet above
 * the noise floor. Speech the user is part of is louder and is transcribed by the engine anyway.
 */
export const DISTANT_SPEECH_MAX_RMS = 0.01;
export const DISTANT_SPEECH_MIN_RMS = 0.0006;

export type CategoryScore = { score: number; classIndex: number };

/** Best score (and the class that produced it) per category for one window of YAMNet scores. */
export function scoreCategories(scores: ArrayLike<number>, rms: number): Record<SoundCategoryId, CategoryScore> {
  const out = {} as Record<SoundCategoryId, CategoryScore>;
  for (const def of SOUND_CATEGORIES) {
    let best: CategoryScore = { score: 0, classIndex: def.classes[0] ?? 0 };
    for (const idx of def.classes) {
      const s = scores[idx] ?? 0;
      if (s > best.score) best = { score: s, classIndex: idx };
    }
    if (def.id === 'distantSpeech' && (rms > DISTANT_SPEECH_MAX_RMS || rms < DISTANT_SPEECH_MIN_RMS)) {
      best = { score: 0, classIndex: best.classIndex };
    }
    out[def.id] = best;
  }
  return out;
}

export type CategorySettings = { enabled: boolean; threshold: number; holdMs: number };
export type SoundSettings = Record<SoundCategoryId, CategorySettings>;

export function defaultSoundSettings(): SoundSettings {
  const out = {} as SoundSettings;
  for (const c of SOUND_CATEGORIES) {
    out[c.id] = { enabled: c.defaultEnabled, threshold: c.defaultThreshold, holdMs: c.defaultHoldMs };
  }
  return out;
}
