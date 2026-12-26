import { Alert, Anchor, Stack, Switch, Text } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';

/** Explains that history is opt-in (§0 Privacy) and offers the switch plus a link to Privacy settings. */
export function HistoryOffNotice({ hasStored }: { hasStored: boolean }) {
  const { t } = useTranslation('history');
  const enabled = useSettings((s) => s.historyEnabled);
  if (enabled) return null;
  return (
    <Alert color="blue" variant="light" icon={<IconInfoCircle aria-hidden />} title={t('off.title')}>
      <Stack gap="sm">
        <Text size="sm">{t('off.text')}</Text>
        {hasStored && <Text size="sm">{t('off.stored')}</Text>}
        <Switch
          size="md"
          label={t('off.switch')}
          checked={enabled}
          onChange={(e) => settingsStore.getState().update({ historyEnabled: e.currentTarget.checked })}
        />
        <Anchor href="#/settings/privacy" size="sm" py={8}>
          {t('off.privacy')}
        </Anchor>
      </Stack>
    </Alert>
  );
}
