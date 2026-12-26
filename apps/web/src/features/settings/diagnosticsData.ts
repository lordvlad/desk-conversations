import type { RuntimeEnv } from '@dc/core';
import { getRuntimeEnv, listCachedModels } from '@dc/core';
import type { Capability, SttEngine } from '@dc/engines';
import { listEngines } from '@dc/engines';
import { settingsStore, type SettingsData } from '@dc/store';
import { resolveConfig } from '../../components/engines/schema';
import { getIsolationState, type IsolationInfo } from '../../pwa/isolation';
import { readStorageInfo, type StorageInfo } from './storage';

export type TransportMode = 'shared' | 'postMessage';

/** The transport the audio bus picks (same rule as `createSourceFromStream`): SAB rings only when cross-origin isolated. */
export function audioTransportMode(env: Pick<RuntimeEnv, 'crossOriginIsolated' | 'sharedArrayBuffer'>): TransportMode {
  return env.crossOriginIsolated && env.sharedArrayBuffer ? 'shared' : 'postMessage';
}

export type EngineRow = {
  id: string;
  label: string;
  capability: Capability | null;
  /** thrown by `capabilities()` (a broken third-party engine must not break the panel) */
  error?: string;
};

export function engineRow(engine: SttEngine, env: RuntimeEnv, storedConfig?: unknown): EngineRow {
  try {
    return { id: engine.id, label: engine.label, capability: engine.capabilities(env, resolveConfig(engine.configSchema, storedConfig)) };
  } catch (e) {
    return { id: engine.id, label: engine.label, capability: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export type CachedModel = { id: string; version: string; bytes: number };

export type DiagnosticsReport = {
  generatedAt: string;
  userAgent: string;
  language: string;
  isolation: IsolationInfo & { audioTransport: TransportMode };
  env: RuntimeEnv;
  engines: EngineRow[];
  storage: Pick<StorageInfo, 'usage' | 'quota' | 'persisted'> | null;
  cachedModels: CachedModel[] | null;
  /** allow-listed, non-identifying settings (no vocabulary, credentials, device ids or transcripts) */
  settings: Pick<SettingsData, 'uiLanguage' | 'engineId' | 'speechLanguage' | 'historyEnabled' | 'keepAwake'> & {
    audio: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean; customDevice: boolean };
  };
};

export type ReportInput = {
  now: Date;
  userAgent: string;
  language: string;
  isolation: IsolationInfo;
  env: RuntimeEnv;
  engines: readonly SttEngine[];
  settings: SettingsData;
  storage: StorageInfo | undefined;
  cachedModels: CachedModel[] | null;
};

export function buildReport(i: ReportInput): DiagnosticsReport {
  const a = i.settings.audio;
  return {
    generatedAt: i.now.toISOString(),
    userAgent: i.userAgent,
    language: i.language,
    isolation: { ...i.isolation, audioTransport: audioTransportMode(i.env) },
    env: i.env,
    engines: i.engines.map((e) => engineRow(e, i.env, i.settings.engineConfigs[e.id])),
    storage: i.storage?.supported ? { usage: i.storage.usage, quota: i.storage.quota, persisted: i.storage.persisted } : null,
    cachedModels: i.cachedModels,
    settings: {
      uiLanguage: i.settings.uiLanguage,
      engineId: i.settings.engineId,
      speechLanguage: i.settings.speechLanguage,
      historyEnabled: i.settings.historyEnabled,
      keepAwake: i.settings.keepAwake,
      audio: {
        echoCancellation: a.echoCancellation,
        noiseSuppression: a.noiseSuppression,
        autoGainControl: a.autoGainControl,
        customDevice: a.deviceId !== undefined,
      },
    },
  };
}

/** The cached-model list, or `null` when the Cache API isn't available (insecure context, private mode). */
export async function readCachedModels(): Promise<CachedModel[] | null> {
  try {
    return await listCachedModels();
  } catch {
    return null;
  }
}

/** Gathers everything fresh (for the "Copy diagnostics" button). */
export async function collectDiagnostics(): Promise<DiagnosticsReport> {
  const [storage, cachedModels] = await Promise.all([readStorageInfo(), readCachedModels()]);
  return buildReport({
    now: new Date(),
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    language: typeof navigator === 'undefined' ? '' : navigator.language,
    isolation: getIsolationState(),
    env: getRuntimeEnv(),
    engines: listEngines(),
    settings: settingsStore.getState(),
    storage,
    cachedModels,
  });
}
