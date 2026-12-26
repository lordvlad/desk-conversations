import { useEffect } from 'react';
import { platform, type KeepAwakeHandle } from '@dc/platform';
import { settingsStore } from '@dc/store';
import { i18next, defaultSpeechLanguage } from '../../i18n';
import { CaptionSession } from '../../session';
import { rosterStore } from '../../state/roster';

/** Holds a screen wake lock while `active`; released on cleanup, also when the acquire resolves late. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let handle: KeepAwakeHandle | null = null;
    platform.wakeLock
      .acquire()
      .then((h) => {
        if (cancelled) void h?.release();
        else handle = h;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      void handle?.release();
    };
  }, [active]);
}

/** Sets `document.title` while mounted and restores the previous title afterwards. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/**
 * Starts a session with the user's current defaults (engine, language, roster, preset). Used by the empty state
 * when `#/live` is opened without a running session (reload, deep link). Failures end up in the session status
 * (`sessionStatusStore.error`) and are shown by the error banner.
 */
export async function startCaptioning(): Promise<void> {
  const settings = settingsStore.getState();
  if (!rosterStore.getState().loaded) await rosterStore.getState().load();
  const date = new Intl.DateTimeFormat(i18next.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
  try {
    await CaptionSession.start({
      engineId: settings.engineId,
      language: defaultSpeechLanguage(),
      title: i18next.t('live:session.title', { date }),
      participants: rosterStore.getState().participants,
      presetId: settings.activePresetId ?? 'default',
      micLabel: i18next.t('live:source.mic'),
    });
  } catch {
    // CaptionSession.start already published the failure to the session status
  }
}
