import { Alert, Radio, Stack, Text } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv } from '@dc/core';
import { listEngines, subscribeEngines } from '@dc/engines';
import { settingsStore } from '@dc/store';
import { speechLanguageForLocale } from '../../i18n';
import { useSettings } from '../../state/hooks';
import { EngineCard } from './EngineCard';

/** Registered engines; re-renders when a later feature registers one. */
export function useEngines() {
  return useSyncExternalStore(
    (cb) => subscribeEngines(() => cb()),
    listEngines,
    listEngines,
  );
}

/** Engine picker (§4 "Engine picker UX"): one card per registered engine, radio selection, schema-driven config. */
export function EnginePicker() {
  const { t, i18n } = useTranslation('engines');
  const engines = useEngines();
  const selected = useSettings((s) => s.engineId);
  const speechLanguage = useSettings((s) => s.speechLanguage);
  const env = getRuntimeEnv();
  const language = speechLanguage ?? speechLanguageForLocale(i18n.language === 'de' ? 'de' : 'en');
  const known = engines.some((e) => e.id === selected);
  // engines that work without an account come first, then Deepgram (it has a guide and free sign-up credit);
  // the sort is stable, so nothing moves when the selection changes
  const rank = (e: (typeof engines)[number]) => (e.capabilities(env).auth.includes('none') ? 0 : e.id === 'deepgram' ? 1 : 2);
  const ordered = [...engines].sort((a, b) => rank(a) - rank(b));

  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {t('picker.intro')}
      </Text>
      {engines.length > 0 && !known && (
        <Alert color="orange" variant="light" icon={<IconAlertTriangle aria-hidden="true" />} role="alert">
          {t('picker.selectedMissing', { id: selected })}
        </Alert>
      )}
      <Radio.Group
        value={selected}
        onChange={(id) => settingsStore.getState().update({ engineId: id })}
        name="dc-engine"
        aria-label={t('picker.label')}
      >
        <Stack gap="md">
          {ordered.map((engine) => (
            <EngineCard key={engine.id} engine={engine} env={env} language={language} />
          ))}
        </Stack>
      </Radio.Group>
      {engines.length === 0 && <Text role="status">{t('picker.empty')}</Text>}
    </Stack>
  );
}
