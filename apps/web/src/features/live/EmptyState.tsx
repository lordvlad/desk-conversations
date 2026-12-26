import { useState } from 'react';
import { Button, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { IconEar, IconMicrophone, IconPlayerPause } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { navigate } from '../../ext/router';
import { useSessionStatus } from '../../state/hooks';
import { startCaptioning } from './hooks';

/**
 * Shown by the transcript while it has nothing to display: explains what the app is waiting for in each phase and,
 * without a session (reload, deep link), offers to start one or to go back.
 */
export function EmptyState() {
  const { t } = useTranslation('live');
  const phase = useSessionStatus((s) => s.phase);
  const [starting, setStarting] = useState(false);

  const start = async () => {
    setStarting(true);
    try {
      await startCaptioning();
    } finally {
      setStarting(false);
    }
  };

  const icon =
    phase === 'live' ? (
      <IconEar size={56} stroke={1.5} aria-hidden="true" />
    ) : phase === 'paused' ? (
      <IconPlayerPause size={56} stroke={1.5} aria-hidden="true" />
    ) : phase === 'starting' || phase === 'stopping' ? (
      <Loader size={48} aria-hidden="true" />
    ) : (
      <IconMicrophone size={56} stroke={1.5} aria-hidden="true" />
    );
  const needsStart = phase === 'idle' || phase === 'error';

  return (
    <Stack align="center" gap="sm" maw={420} className="dc-empty">
      <div className="dc-empty-icon">{icon}</div>
      <Title order={2} size="h3" ta="center">
        {t(`empty.${phase}.title`)}
      </Title>
      <Text ta="center" c="dimmed" role={phase === 'live' ? 'status' : undefined}>
        {t(`empty.${phase}.text`)}
      </Text>
      {needsStart ? (
        <Group justify="center" gap="sm" mt="xs">
          {phase === 'idle' ? (
            <Button mih={48} size="md" loading={starting} onClick={() => void start()}>
              {t('empty.start')}
            </Button>
          ) : null}
          <Button mih={48} size="md" variant="default" onClick={() => navigate('/')}>
            {t('empty.back')}
          </Button>
        </Group>
      ) : null}
    </Stack>
  );
}
