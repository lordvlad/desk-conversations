import { Select, Stack, Switch, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { settingsStore, type UiLanguage } from '@dc/store';
import { resolveLocale, speechLanguageForLocale } from '../../i18n';
import { useSettings } from '../../state/hooks';
import { speechLanguageLabel, speechLanguageOptions } from '../../lib/languages';

/** Select value meaning "follow the UI language" (`settings.speechLanguage = null`). */
const FOLLOW_UI_LANGUAGE = '__ui';

export function GeneralSection() {
  const { t, i18n } = useTranslation('settings');
  const uiLanguage = useSettings((s) => s.uiLanguage);
  const speechLanguage = useSettings((s) => s.speechLanguage);
  const keepAwake = useSettings((s) => s.keepAwake);
  const consent = useSettings((s) => s.recordingConsentReminder);
  const locale = i18n.language === 'de' ? 'de' : 'en';
  const options = speechLanguageOptions(speechLanguage);
  const followTag = speechLanguageForLocale(locale);

  return (
    <Stack gap="xl">
      <Select
        label={t('general.uiLanguage.label')}
        description={
          uiLanguage === 'auto'
            ? t('general.uiLanguage.autoHint', { language: resolveLocale('auto', navigator.language) === 'de' ? 'Deutsch' : 'English' })
            : t('general.uiLanguage.hint')
        }
        data={[
          { value: 'auto', label: t('general.uiLanguage.auto') },
          { value: 'de', label: 'Deutsch' },
          { value: 'en', label: 'English' },
        ]}
        value={uiLanguage}
        allowDeselect={false}
        onChange={(v) => v && settingsStore.getState().setUiLanguage(v as UiLanguage)}
        comboboxProps={{ withinPortal: true }}
        styles={{ input: { minHeight: 44 } }}
      />

      <Stack gap={6}>
        <Select
          label={t('general.speechLanguage.label')}
          description={t('general.speechLanguage.hint')}
          searchable
          nothingFoundMessage={t('general.speechLanguage.nothingFound')}
          data={[
            { value: FOLLOW_UI_LANGUAGE, label: t('general.speechLanguage.followUi', { language: speechLanguageLabel(followTag) }) },
            ...options,
          ]}
          value={speechLanguage ?? FOLLOW_UI_LANGUAGE}
          allowDeselect={false}
          onChange={(v) => v && settingsStore.getState().update({ speechLanguage: v === FOLLOW_UI_LANGUAGE ? null : v })}
          comboboxProps={{ withinPortal: true }}
          renderOption={({ option }) => <span lang={option.value === FOLLOW_UI_LANGUAGE ? undefined : option.value}>{option.label}</span>}
          styles={{ input: { minHeight: 44 } }}
        />
        <Text size="xs" c="dimmed">
          {t('general.speechLanguage.note')}
        </Text>
      </Stack>

      <Switch
        label={t('general.keepAwake.label')}
        description={t('general.keepAwake.hint')}
        checked={keepAwake}
        onChange={(e) => settingsStore.getState().update({ keepAwake: e.currentTarget.checked })}
      />
      <Switch
        label={t('general.consent.label')}
        description={t('general.consent.hint')}
        checked={consent}
        onChange={(e) => settingsStore.getState().update({ recordingConsentReminder: e.currentTarget.checked })}
      />
    </Stack>
  );
}
