import { useCallback, useEffect, useState } from 'react';

export type StorageInfo = {
  supported: boolean;
  usage: number;
  quota: number;
  /** `undefined` when the browser can't tell */
  persisted: boolean | undefined;
};

/** Share of the quota in use, 0–100 (0 when the quota is unknown). */
export function usagePercent(usage: number, quota: number): number {
  if (!(quota > 0) || !(usage >= 0)) return 0;
  return Math.min(100, (usage / quota) * 100);
}

export async function readStorageInfo(): Promise<StorageInfo> {
  const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!s?.estimate) return { supported: false, usage: 0, quota: 0, persisted: undefined };
  try {
    const [est, persisted] = await Promise.all([s.estimate(), s.persisted?.().catch(() => undefined)]);
    return { supported: true, usage: est.usage ?? 0, quota: est.quota ?? 0, persisted };
  } catch {
    return { supported: false, usage: 0, quota: 0, persisted: undefined };
  }
}

/** Storage estimate + persistence flag, with a manual `refresh`. */
export function useStorageInfo(): { info: StorageInfo | undefined; refresh(): Promise<void> } {
  const [info, setInfo] = useState<StorageInfo | undefined>();
  const refresh = useCallback(async () => setInfo(await readStorageInfo()), []);
  useEffect(() => void refresh(), [refresh]);
  return { info, refresh };
}
