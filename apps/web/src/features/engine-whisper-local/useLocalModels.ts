import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv } from '@dc/core';
import {
  DownloadError,
  deleteAllLocalModels,
  deletePack,
  deviceProfile,
  downloadTodo,
  downloadResources,
  overviewTiers,
  PACKS,
  packVariants,
  probeWebGpu,
  readInstalled,
  runtimeResources,
  variantResources,
  verifyResources,
  type DeviceProfile,
  type DownloadProgress,
  type InstalledState,
  type PackId,
  type TierOverview,
  type VariantRef,
} from '@dc/engines';
import { speechLanguageForLocale } from '../../i18n';
import { useSettings } from '../../state/hooks';
import { readStorageInfo, type StorageInfo } from '../settings/storage';

export type DownloadState =
  | { phase: 'idle' }
  | { phase: 'running'; tier: string; progress: DownloadProgress }
  | { phase: 'error'; tier: string; code: DownloadError['code'] | 'unknown' }
  | { phase: 'done'; tier: string };

const EMPTY: InstalledState = { runtime: false, variants: new Set(), keys: new Map() };

/** Online/offline as the browser reports it. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** BCP-47 language the next session will use (the setting, or the UI language's default). */
export function useSpeechLanguage(): string {
  const { i18n } = useTranslation();
  const setting = useSettings((s) => s.speechLanguage);
  return setting ?? speechLanguageForLocale(i18n.language === 'de' ? 'de' : 'en');
}

/** Device facts, installed models, storage and download control for the model manager. */
export function useLocalModels() {
  const language = useSpeechLanguage();
  const [device, setDevice] = useState<DeviceProfile>(() => deviceProfile(getRuntimeEnv(), false));
  const [installed, setInstalled] = useState<InstalledState>(EMPTY);
  const [ready, setReady] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | undefined>();
  const [download, setDownload] = useState<DownloadState>({ phase: 'idle' });
  const abort = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    const [inst, info] = await Promise.all([readInstalled().catch(() => EMPTY), readStorageInfo()]);
    setInstalled(inst);
    setStorage(info);
    setReady(true);
  }, []);

  useEffect(() => {
    void refresh();
    const env = getRuntimeEnv();
    void (env.webgpu ? probeWebGpu() : Promise.resolve(false)).then((gpu) => setDevice(deviceProfile(env, gpu)));
  }, [refresh]);

  useEffect(() => () => abort.current?.abort(), []);

  const tiers: TierOverview[] = useMemo(() => overviewTiers(language, device, installed), [language, device, installed]);

  const startDownload = useCallback(
    async (tier: string, variants: readonly VariantRef[]) => {
      if (abort.current) return;
      const ctrl = new AbortController();
      abort.current = ctrl;
      const todo = downloadTodo(variants, installed);
      try {
        setDownload({ phase: 'running', tier, progress: { loadedBytes: 0, totalBytes: todo.reduce((n, r) => n + r.bytes, 0), file: '', fileIndex: 0, fileCount: todo.length } });
        await downloadResources(todo, {
          signal: ctrl.signal,
          onProgress: (progress) => setDownload({ phase: 'running', tier, progress }),
        });
        setDownload({ phase: 'done', tier });
      } catch (e) {
        if (e instanceof DownloadError && e.code === 'aborted') setDownload({ phase: 'idle' });
        else setDownload({ phase: 'error', tier, code: e instanceof DownloadError ? e.code : 'unknown' });
      } finally {
        abort.current = null;
        await refresh();
      }
    },
    [installed, refresh],
  );

  const cancelDownload = useCallback(() => abort.current?.abort(), []);

  const removePack = useCallback(
    async (pack: PackId) => {
      await deletePack(pack);
      await refresh();
    },
    [refresh],
  );

  const removeAll = useCallback(async () => {
    await deleteAllLocalModels();
    setDownload({ phase: 'idle' });
    await refresh();
  }, [refresh]);

  /** re-hashes every cached file; resolves with the labels of the corrupt ones (which are evicted) */
  const verify = useCallback(
    async (onProgress: (done: number, total: number) => void): Promise<string[]> => {
      const all = [...runtimeResources(), ...PACKS.flatMap((p) => packVariants(p.id).flatMap(variantResources))];
      const bad = await verifyResources(
        all.filter((r) => installed.keys.has(r.key)),
        { onProgress },
      );
      await refresh();
      return bad;
    },
    [installed, refresh],
  );

  return { language, device, installed, ready, storage, tiers, download, startDownload, cancelDownload, removePack, removeAll, verify, refresh, setDownload };
}
