import { Anchor, Group, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { SttEngine } from '@dc/engines';
import { formatBytes } from '../../components/appearance/files';
import { LOCAL_MODELS_SECTION } from './settings';
import { useLocalModels } from './useLocalModels';
import { installedPacks } from '@dc/engines';

/** Inside the engine card: how much is downloaded for the current language, and where to manage it. */
export function LocalEngineCardExtra(_props: { engine: SttEngine }) {
  const { t, i18n } = useTranslation('localModels');
  const m = useLocalModels();
  const ready = m.tiers.some((x) => x.support.ok && x.plan && x.complete);
  const bytes = installedPacks(m.installed).reduce((n, p) => n + p.bytes, 0);
  return (
    <Stack gap={4} aria-labelledby="dc-local-extra-title" role="group">
      <Text id="dc-local-extra-title" fw={600} size="sm">
        {t('card.title')}
      </Text>
      <Group gap="sm" wrap="wrap">
        <Text size="sm" role="status">
          {!m.ready ? t('card.checking') : ready ? t('card.ready') : t('card.notReady')}
          {bytes > 0 ? ` · ${t('card.stored', { size: formatBytes(bytes, i18n.language) })}` : ''}
        </Text>
        <Anchor href={`#/settings/${LOCAL_MODELS_SECTION}`} size="sm" py={8}>
          {t('card.manage')}
        </Anchor>
      </Group>
    </Stack>
  );
}
