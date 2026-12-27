/**
 * Azure Speech: configuration parsing, endpoint resolution and static facts (languages, price, limits).
 * Pure functions only — everything here is unit-tested without the Speech SDK.
 */
import { SttError } from '../errors';
import type { EnginePricing, JSONSchema } from '../types';

export type AzureAuthMode = 'key' | 'entra';

export type AzureConfig = {
  authMode: AzureAuthMode;
  /** `westeurope`, `eastus`, … (key mode without a custom endpoint) */
  region: string;
  /** use the SDK's ConversationTranscriber (speaker labels) instead of the plain SpeechRecognizer */
  diarize: boolean;
  /** optional endpoint override (key mode) / custom-domain endpoint `https://<name>.cognitiveservices.azure.com/` (Entra) */
  endpoint: string;
  tenantId: string;
  clientId: string;
  /** full ARM id of the Speech resource; when set the token is sent as `aad#<resourceId>#<token>` */
  resourceId: string;
  /** advanced: MSAL authority override (default `https://login.microsoftonline.com/<tenant>`) */
  authority: string;
  /** optional silence (ms) that ends a phrase (`Speech_SegmentationSilenceTimeoutMs`) */
  segmentationSilenceMs: number | undefined;
};

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Reads the (untrusted, possibly partial) engine config into a complete {@link AzureConfig}. */
export function parseAzureConfig(raw?: Record<string, unknown>): AzureConfig {
  const c = raw ?? {};
  const seg = typeof c.segmentationSilenceMs === 'number' && Number.isFinite(c.segmentationSilenceMs) ? Math.round(c.segmentationSilenceMs) : undefined;
  return {
    authMode: c.authMode === 'entra' ? 'entra' : 'key',
    region: str(c.region),
    diarize: c.diarize !== false,
    endpoint: str(c.endpoint),
    tenantId: str(c.tenantId),
    clientId: str(c.clientId),
    resourceId: str(c.resourceId),
    authority: str(c.authority),
    segmentationSilenceMs: seg !== undefined && seg > 0 ? seg : undefined,
  };
}

// ───────────────────────── endpoints ─────────────────────────

/** Host suffix the Speech SDK itself uses for a region (`china*` → azure.cn, `usgov*` → azure.us). */
function hostSuffix(region: string): string {
  if (region.startsWith('china')) return '.azure.cn';
  if (region.startsWith('usgov')) return '.azure.us';
  return '.microsoft.com';
}

/** `West Europe` → `westeurope`; `undefined` when the value cannot be a region id. */
export function normalizeRegion(region: string): string | undefined {
  const r = region.trim().toLowerCase().replace(/\s+/g, '');
  return /^[a-z0-9][a-z0-9-]*$/.test(r) ? r : undefined;
}

/**
 * Regional speech-to-text endpoint of a key: `westeurope` → `{ host: 'westeurope.stt.speech.microsoft.com', url: 'wss://westeurope.stt.speech.microsoft.com' }`.
 * This is the host the SDK connects to for `SpeechConfig.fromSubscription(key, region)`.
 */
export function azureRegionEndpoint(region: string): { region: string; host: string; url: string } | undefined {
  const r = normalizeRegion(region);
  if (!r) return undefined;
  const host = `${r}.stt.speech${hostSuffix(r)}`;
  return { region: r, host, url: `wss://${host}` };
}

export type AzureTarget =
  /** `SpeechConfig.fromEndpoint(url, …)` */
  | { kind: 'endpoint'; url: URL }
  /** `SpeechConfig.fromSubscription(key, region)` */
  | { kind: 'region'; region: string };

/** Parses the optional endpoint field; accepts https/wss (production) and http/ws (local mock servers). */
export function parseAzureEndpoint(endpoint: string): URL | undefined {
  if (endpoint === '') return undefined;
  try {
    const url = new URL(endpoint);
    return ['https:', 'wss:', 'http:', 'ws:'].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** What to connect to for a config; throws a fatal `bad-config` SttError when the config cannot work. */
export function resolveAzureTarget(cfg: AzureConfig): AzureTarget {
  if (cfg.endpoint !== '') {
    const url = parseAzureEndpoint(cfg.endpoint);
    if (!url) throw new SttError('bad-config', `Azure endpoint "${cfg.endpoint}" is not a valid URL`, { fatal: true });
    return { kind: 'endpoint', url };
  }
  if (cfg.authMode === 'entra') {
    throw new SttError('bad-config', 'Microsoft Entra sign-in needs the custom-domain endpoint of the Speech resource', { fatal: true });
  }
  const region = normalizeRegion(cfg.region);
  if (!region) throw new SttError('bad-config', 'Azure Speech needs a region (for example "westeurope") or an endpoint', { fatal: true });
  return { kind: 'region', region };
}

/**
 * Authenticated no-op request that tells a rejected key from a network problem: the token endpoint
 * `/sts/v1.0/issueToken` of the resource (`POST` with `Ocp-Apim-Subscription-Key`; 401/403 = bad key, 200 = fine).
 * Browsers hide the HTTP status of a refused WebSocket upgrade, so this is how a wrong key becomes a fatal `auth` error.
 */
export function azureProbeUrl(target: AzureTarget): string {
  const path = '/sts/v1.0/issueToken';
  if (target.kind === 'endpoint') {
    const url = new URL(target.url.href);
    url.protocol = url.protocol === 'wss:' || url.protocol === 'https:' ? 'https:' : 'http:';
    return `${url.origin}${path}`;
  }
  const suffix = target.region.startsWith('china') ? '.api.cognitive.azure.cn' : target.region.startsWith('usgov') ? '.api.cognitive.microsoft.us' : '.api.cognitive.microsoft.com';
  return `https://${target.region}${suffix}${path}`;
}

/** Host + region shown in the "where does audio go" line. Never throws. */
export function azurePrivacyParams(cfg: AzureConfig): { host: string; region: string } {
  const url = parseAzureEndpoint(cfg.endpoint);
  if (url) return { host: url.host, region: cfg.region !== '' ? cfg.region : '—' };
  const regional = azureRegionEndpoint(cfg.region);
  if (regional) return { host: regional.host, region: regional.region };
  return { host: 'speech.microsoft.com', region: '—' };
}

// ───────────────────────── Entra token format ─────────────────────────

const RESOURCE_ID = /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.CognitiveServices\/accounts\/[^/]+$/i;

/** Whether `value` looks like the full ARM id `/subscriptions/…/providers/Microsoft.CognitiveServices/accounts/<name>`. */
export function isAzureResourceId(value: string): boolean {
  return RESOURCE_ID.test(value);
}

/** `aad#<resourceId>#<entra access token>` — the value of `SpeechConfig.authorizationToken` / `recognizer.authorizationToken`. */
export function formatAadToken(resourceId: string, token: string): string {
  return `aad#${resourceId}#${token}`;
}

// ───────────────────────── static facts ─────────────────────────

/** Documented real-time locales (a representative subset of https://learn.microsoft.com/azure/ai-services/speech-service/language-support). */
export const AZURE_LANGUAGES: string[] = [
  'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'en-IE', 'en-NZ', 'en-ZA',
  'de-DE', 'de-AT', 'de-CH',
  'fr-FR', 'fr-CA', 'fr-CH', 'fr-BE',
  'es-ES', 'es-MX', 'es-US', 'es-AR', 'es-CO', 'es-CL',
  'it-IT', 'pt-BR', 'pt-PT', 'nl-NL', 'nl-BE', 'ca-ES', 'gl-ES', 'eu-ES',
  'sv-SE', 'nb-NO', 'da-DK', 'fi-FI', 'is-IS',
  'pl-PL', 'cs-CZ', 'sk-SK', 'sl-SI', 'hr-HR', 'hu-HU', 'ro-RO', 'bg-BG', 'el-GR', 'et-EE', 'lv-LV', 'lt-LT',
  'tr-TR', 'ru-RU', 'uk-UA',
  'ar-SA', 'ar-EG', 'ar-AE', 'he-IL', 'fa-IR',
  'hi-IN', 'ta-IN', 'te-IN', 'bn-IN',
  'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW', 'zh-HK',
  'th-TH', 'vi-VN', 'id-ID', 'ms-MY', 'fil-PH',
];

/** Documented hard limit of one real-time diarization (ConversationTranscriber) session: 240 minutes. */
export const AZURE_DIARIZATION_MAX_MINUTES = 240;

/**
 * Indicative list price, USD per audio hour (US regions, pay-as-you-go): standard real-time speech-to-text $1.00,
 * plus the "enhanced add-on" real-time diarization $0.30 per hour. Figures are third-party quotes of the Azure pricing
 * page, whose numbers are rendered client-side (https://azure.microsoft.com/pricing/details/speech/); the page does
 * list "Enhanced add-on features: … Diarization — Real-time: per hour per feature" under pay-as-you-go.
 */
const STANDARD_PER_HOUR_USD = 1.0;
const DIARIZATION_ADDON_PER_HOUR_USD = 0.3;

export function azurePricing(cfg: AzureConfig): EnginePricing {
  const perHour = STANDARD_PER_HOUR_USD + (cfg.diarize ? DIARIZATION_ADDON_PER_HOUR_USD : 0);
  return { perMinuteUsd: perHour / 60, noteKey: 'azure:pricing.note' };
}

// ───────────────────────── schema ─────────────────────────

export const azureConfigSchema: JSONSchema = {
  type: 'object',
  properties: {
    authMode: {
      type: 'string',
      enum: ['key', 'entra'],
      default: 'key',
      title: 'Sign-in method',
      titleKey: 'azure:config.authMode',
      description: 'Speech resource key, or Microsoft Entra ID sign-in.',
      descriptionKey: 'azure:config.authModeHint',
    },
    region: {
      type: 'string',
      title: 'Region',
      titleKey: 'azure:config.region',
      description: 'Region of your Speech resource, for example westeurope.',
      descriptionKey: 'azure:config.regionHint',
    },
    diarize: {
      type: 'boolean',
      default: true,
      title: 'Label speakers',
      titleKey: 'azure:config.diarize',
      description: 'Uses Azure real-time diarization (conversation transcription). Billed extra.',
      descriptionKey: 'azure:config.diarizeHint',
    },
    endpoint: {
      type: 'string',
      title: 'Endpoint',
      titleKey: 'azure:config.endpoint',
      description: 'Custom-domain endpoint, for example https://my-speech.cognitiveservices.azure.com/. Required for Entra ID.',
      descriptionKey: 'azure:config.endpointHint',
    },
    tenantId: {
      type: 'string',
      title: 'Tenant ID',
      titleKey: 'azure:config.tenantId',
      description: 'Microsoft Entra tenant (directory) ID or domain. Entra ID only.',
      descriptionKey: 'azure:config.tenantIdHint',
    },
    clientId: {
      type: 'string',
      title: 'Application (client) ID',
      titleKey: 'azure:config.clientId',
      description: 'Client ID of your own single-page-application registration. Entra ID only.',
      descriptionKey: 'azure:config.clientIdHint',
    },
    resourceId: {
      type: 'string',
      title: 'Speech resource ID',
      titleKey: 'azure:config.resourceId',
      description: 'Full Azure resource ID. Only needed for the legacy aad# token format; leave empty to use the standard token path.',
      descriptionKey: 'azure:config.resourceIdHint',
    },
    authority: {
      type: 'string',
      title: 'Authority (advanced)',
      titleKey: 'azure:config.authority',
      description: 'Overrides https://login.microsoftonline.com/<tenant>, for sovereign clouds and test servers.',
      descriptionKey: 'azure:config.authorityHint',
    },
    segmentationSilenceMs: {
      type: 'integer',
      minimum: 100,
      title: 'Phrase silence (ms, advanced)',
      titleKey: 'azure:config.segmentationSilenceMs',
      description: 'Silence that ends a phrase. Leave empty for the service default.',
      descriptionKey: 'azure:config.segmentationSilenceMsHint',
    },
  },
};
