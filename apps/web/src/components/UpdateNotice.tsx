import { Button, Group, Paper, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { onSwUpdated } from '../pwa/register';

/** Shown when a new service worker took over after the page was already controlled (an app update). */
export function UpdateNotice() {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  useEffect(() => onSwUpdated(() => setShow(true)), []);
  if (!show) return null;
  return (
    <Paper
      role="status"
      withBorder
      shadow="md"
      p="sm"
      style={{ position: 'fixed', left: 12, right: 12, bottom: 'calc(12px + var(--dc-safe-bottom))', zIndex: 1000, maxWidth: 480, margin: '0 auto' }}
    >
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm">{t('update.available')}</Text>
        <Button size="xs" onClick={() => location.reload()}>
          {t('update.reload')}
        </Button>
      </Group>
    </Paper>
  );
}
