import { Alert, Button, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { EnrollError } from './errors';

/** One localized error box for every failure of the flow (offline, hash mismatch, no/denied microphone, save failure). */
export function ErrorNotice({ error, onRetry }: { error: EnrollError; onRetry?: () => void }) {
  const { t } = useTranslation('enrollment');
  return (
    <Alert color="red" role="alert" icon={<IconAlertTriangle aria-hidden />} title={t(`errors.${error.kind}.title`)}>
      <Stack gap="sm" align="flex-start">
        <Text size="sm">{t(`errors.${error.kind}.text`)}</Text>
        {error.detail && error.kind === 'generic' && (
          <Text size="xs" c="dimmed">
            {t('errors.detail', { detail: error.detail })}
          </Text>
        )}
        {onRetry && (
          <Button variant="default" size="md" mih={44} leftSection={<IconRefresh size={18} aria-hidden />} onClick={onRetry}>
            {t('errors.retry')}
          </Button>
        )}
      </Stack>
    </Alert>
  );
}
