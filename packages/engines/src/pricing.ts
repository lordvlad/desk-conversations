/**
 * Public list prices of the paid STT engines, one table for every consumer (engine cards, host panel, live estimate,
 * history, monthly total). Every row carries the vendor page it was read from and the day it was checked; prices
 * the vendor does not publish for a model/feature combination are simply absent (`lookupPrice` → `undefined`, the UI
 * then shows no estimate). Free tiers, volume tiers, committed-use and promotional credits are NOT modelled.
 *
 * Checked 2026-12-30:
 * - Deepgram https://deepgram.com/pricing — pay-as-you-go, streaming, per minute. Nova-3 is currently discounted
 *   ("was $0.0077 / $0.0092"); the discounted price is what a new account pays today.
 * - OpenAI https://developers.openai.com/api/docs/pricing — per minute.
 * - Azure https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/ — the page renders its numbers
 *   client-side; values taken from the same data via https://prices.azure.com (S1 "Speech to Text" $1.00/h,
 *   "Speech to Text Enhanced Feature Audio" $0.30/h, region-independent in the sampled regions).
 * - AssemblyAI https://www.assemblyai.com/pricing — realtime rows, per hour.
 * - Speechmatics https://www.speechmatics.com/pricing — real-time self-serve rates, per hour; diarization is
 *   listed as an included feature.
 * - Google https://cloud.google.com/speech-to-text/pricing — Speech-to-Text V2 "Standard" recognition, first tier
 *   (0–500,000 min/month). Only the `long` model is named in the Standard list; Chirp 2/3 are not priced there, so
 *   they have no estimate (the user can enter a rate).
 * - Gladia publishes its prices in EUR only (https://www.gladia.io/pricing); there is no currency conversion, so no
 *   estimate (user rate override applies).
 */
import type { EnginePricing } from './types';
import { readConfig as readDeepgramConfig } from './deepgram/protocol';
import { DEFAULT_MODEL as OPENAI_DEFAULT_MODEL, OPENAI_MODELS, commitMode, type OpenAiModel } from './openai/protocol';
import { parseAzureConfig } from './azure/config';

/** Engines that bill per audio duration. Everything else (browser speech, on-device models) is free to the user. */
export const PAID_ENGINE_IDS: readonly string[] = ['deepgram', 'openai', 'azure', 'assemblyai', 'speechmatics', 'gladia', 'google'];
export const isPaidEngine = (engineId: string): boolean => PAID_ENGINE_IDS.includes(engineId);

export const PRICES_AS_OF = '2026-12-30';

const URL = {
  deepgram: 'https://deepgram.com/pricing',
  openai: 'https://developers.openai.com/api/docs/pricing',
  azure: 'https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/',
  assemblyai: 'https://www.assemblyai.com/pricing',
  speechmatics: 'https://www.speechmatics.com/pricing',
  google: 'https://cloud.google.com/speech-to-text/pricing',
} as const;

const perHour = (usd: number) => usd / 60;
const round = (v: number) => Math.round(v * 1e9) / 1e9;

type Part = { perMinuteUsd: number };

function quote(url: string, model: string, parts: Part[], noteKey?: string): EnginePricing {
  return {
    perMinuteUsd: round(parts.reduce((s, p) => s + p.perMinuteUsd, 0)),
    model,
    sourceUrl: url,
    asOf: PRICES_AS_OF,
    ...(noteKey ? { noteKey } : {}),
  };
}

const DEEPGRAM = { nova3: 0.0048, nova3Multi: 0.0058, nova2: perHour(0.35), diarization: 0.002, keyterm: 0.0013 } as const;

const OPENAI: Record<OpenAiModel, number> = {
  'gpt-live-transcribe': 0.017,
  'gpt-transcribe': 0.0045,
  'gpt-4o-transcribe': 0.006,
  'gpt-4o-mini-transcribe': 0.003,
};

const AZURE_PER_HOUR = { standard: 1.0, diarization: 0.3 } as const;

const ASSEMBLYAI_PER_HOUR: Record<string, number> = { 'assemblyai-stt-3-7-realtime': 0.3, 'assemblyai-stt-3-7-realtime-agent': 0.45 };
const ASSEMBLYAI_DIARIZATION_PER_HOUR = 0.12;

const SPEECHMATICS_PER_HOUR: Record<string, number> = { enhanced: 0.54, standard: 0.3 };

const GOOGLE_PER_MINUTE: Record<string, number> = { long: 0.016 };

/**
 * Price of one audio source for an engine and its config (as the engine would run it), or `undefined` when there is no
 * published price (unknown engine, local/browser engines, unpriced model, non-USD list price).
 */
export function lookupPrice(engineId: string, config?: Record<string, unknown>): EnginePricing | undefined {
  const c = config ?? {};
  switch (engineId) {
    case 'deepgram': {
      const d = readDeepgramConfig(c);
      const base = d.model === 'nova-2' ? DEEPGRAM.nova2 : d.multilingual ? DEEPGRAM.nova3Multi : DEEPGRAM.nova3;
      const parts: Part[] = [{ perMinuteUsd: base }];
      if (d.diarize) parts.push({ perMinuteUsd: DEEPGRAM.diarization });
      // the vocabulary is only known when a session opens: price keyterm prompting in as an upper bound
      if (d.model === 'nova-3') parts.push({ perMinuteUsd: DEEPGRAM.keyterm });
      return quote(URL.deepgram, d.model + (d.multilingual ? '-multi' : ''), parts, 'deepgram:pricing.note');
    }
    case 'openai': {
      const m = OPENAI_MODELS.includes(c.model as OpenAiModel) ? (c.model as OpenAiModel) : OPENAI_DEFAULT_MODEL;
      return quote(URL.openai, m, [{ perMinuteUsd: OPENAI[m] }], commitMode(m) === 'client' ? 'openai:pricing.note' : 'openai:pricing.noteLegacy');
    }
    case 'azure': {
      const a = parseAzureConfig(c);
      const parts = [{ perMinuteUsd: perHour(AZURE_PER_HOUR.standard) }];
      if (a.diarize) parts.push({ perMinuteUsd: perHour(AZURE_PER_HOUR.diarization) });
      return quote(URL.azure, 'standard', parts, 'azure:pricing.note');
    }
    case 'assemblyai': {
      const model = typeof c.model === 'string' ? c.model : 'assemblyai-stt-3-7-realtime';
      const hourly = ASSEMBLYAI_PER_HOUR[model];
      if (hourly === undefined) return undefined;
      const parts = [{ perMinuteUsd: perHour(hourly) }];
      if (c.diarization !== false) parts.push({ perMinuteUsd: perHour(ASSEMBLYAI_DIARIZATION_PER_HOUR) });
      return quote(URL.assemblyai, model, parts);
    }
    case 'speechmatics': {
      const model = typeof c.model === 'string' ? c.model : 'enhanced';
      const hourly = SPEECHMATICS_PER_HOUR[model];
      return hourly === undefined ? undefined : quote(URL.speechmatics, model, [{ perMinuteUsd: perHour(hourly) }]);
    }
    case 'google': {
      const model = typeof c.model === 'string' ? c.model : 'chirp_3';
      const perMinute = GOOGLE_PER_MINUTE[model];
      return perMinute === undefined ? undefined : quote(URL.google, model, [{ perMinuteUsd: perMinute }]);
    }
    default:
      return undefined;
  }
}
