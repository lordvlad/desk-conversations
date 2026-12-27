import { Alert, Badge, Button, Group, Loader, Paper, Stack, Switch, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconMicrophone } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { ParticipantAvatar } from '../../components/participants/ParticipantAvatar';
import { useRoster } from '../../state/hooks';
import { enrollStore, useEnroll } from './enrollStore';
import { ErrorNotice } from './ErrorNotice';
import type { PersonStatus } from './flow';

const STATUS_COLOR: Record<PersonStatus, string> = { enrolled: 'green', tooLittle: 'yellow', skipped: 'gray' };

/** Shown while the profiles are computed and saved; a failure offers "Try again" (the recordings are still in memory). */
export function ProcessingStep({ backTo }: { backTo: string }) {
  const { t } = useTranslation('enrollment');
  const saving = useEnroll((s) => s.saving);
  const error = useEnroll((s) => s.error);
  return (
    <Stack gap="lg" align="stretch">
      {error ? (
        <>
          <ErrorNotice error={error} onRetry={() => void enrollStore.getState().finalize()} />
          <Button component="a" href={`#${backTo}`} variant="subtle" size="md" mih={44}>
            {t('summary.leave')}
          </Button>
        </>
      ) : (
        <Group gap="sm" role="status" aria-live="polite" justify="center" py="xl">
          <Loader size="md" aria-hidden />
          <Text fw={600}>{saving ? t('processing.text') : t('processing.waiting')}</Text>
        </Group>
      )}
    </Stack>
  );
}

/** Result per person (✓), "Me", re-record, the "sounds similar" warnings and Done. */
export function SummaryStep({ backTo }: { backTo: string }) {
  const { t } = useTranslation('enrollment');
  const participants = useRoster((s) => s.participants);
  const sessionIds = useEnroll((s) => s.flow.sessionIds);
  const status = useEnroll((s) => s.flow.status);
  const similar = useEnroll((s) => s.similar);
  const people = sessionIds.map((id) => participants.find((p) => p.id === id)).filter((p) => p !== undefined);
  const nameOf = (id: string) => participants.find((p) => p.id === id)?.name ?? id;
  const enrolledCount = people.filter((p) => status[p.id] === 'enrolled').length;

  return (
    <Stack gap="lg">
      <Stack gap="xs">
        <Title order={2} size="h3">
          {t('summary.title')}
        </Title>
        <Text c="dimmed" role="status">
          {people.length === 0 ? t('summary.nobody') : t('summary.intro', { count: enrolledCount })}
        </Text>
      </Stack>

      {similar.length > 0 && (
        <Alert color="yellow" icon={<IconAlertTriangle aria-hidden />} title={t('summary.similarTitle')}>
          <Stack gap={4}>
            {similar.map((pair) => (
              <Text key={`${pair.a}|${pair.b}`} size="sm">
                {t('summary.similar', { a: nameOf(pair.a), b: nameOf(pair.b) })}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}

      <Stack component="ul" gap="xs" m={0} p={0} style={{ listStyle: 'none' }}>
        {people.map((p) => {
          const st = status[p.id];
          return (
            <Paper component="li" key={p.id} withBorder radius="md" p="md">
              <Stack gap="sm">
                <Group gap="sm" wrap="nowrap">
                  <ParticipantAvatar participant={p} />
                  <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                    <Text fw={600} lineClamp={1}>
                      {p.name}
                    </Text>
                    {st && (
                      <Group gap={6}>
                        <Badge
                          color={STATUS_COLOR[st]}
                          variant="light"
                          size="md"
                          leftSection={st === 'enrolled' ? <IconCheck size={12} aria-hidden /> : undefined}
                          style={{ textTransform: 'none' }}
                        >
                          {t(`summary.status.${st}`)}
                        </Badge>
                      </Group>
                    )}
                  </Stack>
                </Group>
                <Group justify="space-between" gap="sm">
                  <Switch
                    size="md"
                    label={t('summary.me')}
                    checked={p.isMe}
                    onChange={(e) => void enrollStore.getState().setMe(p.id, e.currentTarget.checked)}
                  />
                  <Button
                    variant="default"
                    size="md"
                    mih={44}
                    leftSection={<IconMicrophone size={18} aria-hidden />}
                    aria-label={t(st === 'enrolled' ? 'summary.rerecordAria' : 'summary.recordAria', { name: p.name })}
                    onClick={() => enrollStore.getState().rerecord(p.id)}
                  >
                    {t(st === 'enrolled' ? 'summary.rerecord' : 'summary.record')}
                  </Button>
                </Group>
              </Stack>
            </Paper>
          );
        })}
      </Stack>

      <Button component="a" href={`#${backTo}`} size="lg" mih={56}>
        {t('summary.done')}
      </Button>
    </Stack>
  );
}
