import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BUILTIN_PRESETS, listPresets } from '@dc/store';

/**
 * Display name of the active appearance preset: built-ins are localized (`appearance:presets.*`), user presets are
 * looked up in the database. `undefined` means "no preset / modified" and the caller shows a generic label.
 */
export function usePresetName(presetId: string | null): string | undefined {
  const { t } = useTranslation();
  const builtin = BUILTIN_PRESETS.find((p) => p.id === presetId);
  const [userName, setUserName] = useState<string>();

  useEffect(() => {
    setUserName(undefined);
    if (!presetId || builtin) return;
    let cancelled = false;
    listPresets()
      .then((list) => {
        if (!cancelled) setUserName(list.find((p) => p.id === presetId)?.name);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [presetId, builtin]);

  // `nameKey` is a dynamic `ns:key` owned by the appearance namespace
  return builtin ? (t as unknown as (key: string) => string)(builtin.nameKey) : userName;
}
