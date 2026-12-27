import type { SherpaAsrKind, SherpaModelFile } from './plugins/sherpaOnnxEngine';

/**
 * Downloadable sherpa-onnx models. Nothing here is bundled: the app downloads a model on demand, after the user
 * consented (shown with its size and source host), into app storage. Every file is pinned by size and SHA-256, so a
 * moved or tampered file fails with `checksum` instead of being loaded. Hugging Face files are addressed by the commit
 * they were verified at (`/resolve/<commit>/…`), the speaker models by the (immutable-by-hash) release asset name.
 */
export interface SherpaModelEntry {
  id: string;
  kind: 'asr' | 'speaker';
  label: string;
  description: string;
  /** BCP 47 base tags; empty for language-independent models */
  languages: readonly string[];
  files: readonly SherpaModelFile[];
  /** sum of the file sizes */
  bytes: number;
}

export interface SherpaAsrModelEntry extends SherpaModelEntry {
  kind: 'asr';
  asrKind: SherpaAsrKind;
}

export interface SherpaSpeakerModelEntry extends SherpaModelEntry {
  kind: 'speaker';
}

const hf = (repo: string, commit: string) => (file: string) => `https://huggingface.co/${repo}/resolve/${commit}/${file}`;

const sum = (files: readonly SherpaModelFile[]): number => files.reduce((n, f) => n + f.bytes, 0);

function asr(e: Omit<SherpaAsrModelEntry, 'kind' | 'asrKind' | 'bytes'>): SherpaAsrModelEntry {
  return { ...e, kind: 'asr', asrKind: 'zipformer-transducer', bytes: sum(e.files) };
}

function speaker(e: Omit<SherpaSpeakerModelEntry, 'kind' | 'bytes'>): SherpaSpeakerModelEntry {
  return { ...e, kind: 'speaker', bytes: sum(e.files) };
}

const en20m = hf('csukuangfj/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', 'd42f2d9f7ca24806fb667456a18a9f1b60f70d16');
const en2023 = hf('csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26', '672fbf1b30579d6585301139bb363f42a0ad4a24');
const deKroko = hf('csukuangfj/sherpa-onnx-streaming-zipformer-de-kroko-2025-08-06', '887db3d083240198c2d2b99fb66cfcfe6948ced8');
const frKroko = hf('csukuangfj/sherpa-onnx-streaming-zipformer-fr-kroko-2025-08-06', '08b84b7b7cf519be9817e9c16919d96a7a8bad91');

const speakerAsset = (file: string) => `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${file}`;

/** Streaming zipformer transducers (`OnlineRecognizer`). The first model of a language is its default. */
export const SHERPA_ASR_MODELS: readonly SherpaAsrModelEntry[] = [
  asr({
    id: 'zipformer-en-20m',
    label: 'English · small (20M)',
    description: 'Streaming zipformer, int8. Fast on any phone; the default for English.',
    languages: ['en'],
    files: [
      { name: 'encoder-epoch-99-avg-1.int8.onnx', url: en20m('encoder-epoch-99-avg-1.int8.onnx'), sha256: '3810755ce7c3ab26b42a8bcf39d191308fa27fb0f53358823ba46141d03b7eb3', bytes: 42845182 },
      { name: 'decoder-epoch-99-avg-1.onnx', url: en20m('decoder-epoch-99-avg-1.onnx'), sha256: '45a7f940ecfb53d89fa270ad11b88b961e53a317203eb24b1c8e95ed208b0f30', bytes: 2092272 },
      { name: 'joiner-epoch-99-avg-1.int8.onnx', url: en20m('joiner-epoch-99-avg-1.int8.onnx'), sha256: 'e085d73b593cf9b0707f370dbd656d58327d3fe36d80d849202ef81df02cb01e', bytes: 259572 },
      { name: 'tokens.txt', url: en20m('tokens.txt'), sha256: '49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb', bytes: 5048 },
    ],
  }),
  asr({
    id: 'zipformer-en-2023-06-26',
    label: 'English · accurate',
    description: 'Streaming zipformer (2023-06-26), int8 encoder. More accurate than the small model, needs a recent phone.',
    languages: ['en'],
    files: [
      { name: 'encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx', url: en2023('encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx'), sha256: '563fde436d16cf7607cf408cd6b30909819d03162652ef389c2450ced3f45ac1', bytes: 71083163 },
      { name: 'decoder-epoch-99-avg-1-chunk-16-left-128.onnx', url: en2023('decoder-epoch-99-avg-1-chunk-16-left-128.onnx'), sha256: '7bf787f90b194b307e5a4ad6a34fadb4e748304c35f78a8d66358a05b13ee6ef', bytes: 2092621 },
      { name: 'joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx', url: en2023('joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx'), sha256: 'd944208d660d67c8d72cd2acaeac971fa5ceb8c80e76c1968148846fedd6e297', bytes: 259335 },
      { name: 'tokens.txt', url: en2023('tokens.txt'), sha256: '49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb', bytes: 5048 },
    ],
  }),
  asr({
    id: 'zipformer-de-kroko',
    label: 'Deutsch · Kroko',
    description: 'Streaming zipformer (Kroko 2025-08-06) for German.',
    languages: ['de'],
    files: [
      { name: 'encoder.onnx', url: deKroko('encoder.onnx'), sha256: '6e83993d6967ec7a3498b055b7e85ace85b5d64d1b1e8773cb29a43a11f5edb5', bytes: 70091557 },
      { name: 'decoder.onnx', url: deKroko('decoder.onnx'), sha256: '94a29592b403c53fa2231b478637da1ab4abcef7f5e46e432098416a4a3ed562', bytes: 617489 },
      { name: 'joiner.onnx', url: deKroko('joiner.onnx'), sha256: '28356bff070aea51ab1d725a3278e81d19f9300f860d3248a7014292264df15a', bytes: 336817 },
      { name: 'tokens.txt', url: deKroko('tokens.txt'), sha256: '86e8370994ff2c01149ba8c4f8709aa93cdc18914b27a717e291e96faf39a6eb', bytes: 5606 },
    ],
  }),
  asr({
    id: 'zipformer-fr-kroko',
    label: 'Français · Kroko',
    description: 'Streaming zipformer (Kroko 2025-08-06) for French.',
    languages: ['fr'],
    files: [
      { name: 'encoder.onnx', url: frKroko('encoder.onnx'), sha256: 'e02facae1daf6f1f13da67ea3ace7c722516d0868d1768d78c0580bc22cc0c5b', bytes: 70092599 },
      { name: 'decoder.onnx', url: frKroko('decoder.onnx'), sha256: '6aed547570e3ab5afc05429a017cedd3a056c16df3baa5703f02461cefa25bac', bytes: 617488 },
      { name: 'joiner.onnx', url: frKroko('joiner.onnx'), sha256: 'a51eec759bcdcaae2614686fa2a8b57417b2d420dd55a5a5558b388d35a9b2b6', bytes: 336817 },
      { name: 'tokens.txt', url: frKroko('tokens.txt'), sha256: 'fedfb9c844bfb2bf14171f8184863e3d617b815a8667bdd9fc9a3149fde73298', bytes: 5415 },
    ],
  }),
];

/** Speaker-embedding models for the on-device voice clustering (language-independent in practice). */
export const SHERPA_SPEAKER_MODELS: readonly SherpaSpeakerModelEntry[] = [
  speaker({
    id: 'speaker-wespeaker-resnet34',
    label: 'WeSpeaker ResNet34',
    description: 'Compact voice-embedding model (VoxCeleb).',
    languages: [],
    files: [
      {
        name: 'wespeaker_en_voxceleb_resnet34.onnx',
        url: speakerAsset('wespeaker_en_voxceleb_resnet34.onnx'),
        sha256: '6928c40c3b5c695352998c261cb6f2250c4e52a991e324c0f63c2e10fe7c31f8',
        bytes: 26534404,
      },
    ],
  }),
  speaker({
    id: 'speaker-3dspeaker-campplus',
    label: '3D-Speaker CAM++',
    description: 'Voice-embedding model trained on Chinese and English speech.',
    languages: [],
    files: [
      {
        name: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
        url: speakerAsset('3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'),
        sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
        bytes: 28281165,
      },
    ],
  }),
];
