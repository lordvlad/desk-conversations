import type { PermissionState } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ForegroundAudioService } from '../native-android/plugins/foregroundAudioService';
import { NativeSpeechRecognizer } from '../native-android/plugins/nativeSpeechRecognizer';
import type { PermissionId, PermissionSnapshot } from './permissions';

export type PermissionsApi = {
  check(id: PermissionId): Promise<PermissionState>;
  request(id: PermissionId): Promise<PermissionState>;
  openSettings(): Promise<void>;
};

export const nativePermissionsApi: PermissionsApi = {
  async check(id) {
    return id === 'microphone'
      ? (await NativeSpeechRecognizer.checkPermissions()).microphone
      : (await ForegroundAudioService.checkPermissions()).notifications;
  },
  async request(id) {
    return id === 'microphone'
      ? (await NativeSpeechRecognizer.requestPermissions()).microphone
      : (await ForegroundAudioService.requestPermissions()).notifications;
  },
  openSettings: () => NativeSpeechRecognizer.openAppSettings(),
};

export type PermissionsController = {
  snapshot: PermissionSnapshot;
  /** ids whose last request/check call failed */
  failed: ReadonlySet<PermissionId>;
  refresh(): Promise<void>;
  request(id: PermissionId): Promise<void>;
  openSettings(): Promise<void>;
};

const ALL: readonly PermissionId[] = ['microphone', 'notifications'];

/**
 * Permission states of the app, re-read when the window regains focus or becomes visible (the user may have
 * flipped a switch in the system settings after tapping "Open app settings").
 */
export function usePermissions(ids: readonly PermissionId[] = ALL, api: PermissionsApi = nativePermissionsApi): PermissionsController {
  const [snapshot, setSnapshot] = useState<PermissionSnapshot>({});
  const [failed, setFailed] = useState<ReadonlySet<PermissionId>>(new Set());
  const alive = useRef(true);
  const key = ids.join(',');

  const refresh = useCallback(async () => {
    const list = key.split(',') as PermissionId[];
    const results = await Promise.allSettled(list.map((id) => api.check(id)));
    if (!alive.current) return;
    setSnapshot((prev) => {
      const next = { ...prev };
      list.forEach((id, i) => {
        const r = results[i]!;
        if (r.status === 'fulfilled') next[id] = r.value;
      });
      return next;
    });
  }, [api, key]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const request = useCallback(
    async (id: PermissionId) => {
      try {
        const state = await api.request(id);
        if (!alive.current) return;
        setSnapshot((prev) => ({ ...prev, [id]: state }));
        setFailed((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      } catch {
        if (alive.current) setFailed((prev) => new Set(prev).add(id));
      }
    },
    [api],
  );

  const openSettings = useCallback(() => api.openSettings(), [api]);

  return { snapshot, failed, refresh, request, openSettings };
}
