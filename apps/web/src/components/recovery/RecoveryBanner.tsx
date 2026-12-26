import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconDeviceFloppy, IconTrash } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { commitRecovered, discardRecovered, listRecoverable, type RecoveredSession } from '@dc/store';
import { navigate } from '../../ext';
import { getActiveSession } from '../../session';
import { useSessionStatus } from '../../state/hooks';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { ExportMenu } from '../../lib/ExportMenu';
import { formatDateTime } from '../../lib/format';
import { countRecoverableSegments, partitionRecoverable } from './recoverable';

/**
 * Non-modal notice for sessions that were interrupted (tab crash, battery died): the recovery buffer still holds
 * their captions. Offers export, saving to history and discarding. Sessions without any finished caption are
 * dropped silently. Renders nothing when there is nothing to recover or while that session is the running one.
 */
export function RecoveryBanner() {
  const { t, i18n } = useTranslation('home');
  const { t: tc } = useTranslation();
  const statusSessionId = useSessionStatus((s) => s.sessionId);
  const idle = useSessionStatus((s) => s.phase === 'idle');
  const [items, setItems] = useState<RecoveredSession[]>([]);
  const [error, setError] = useState<string>();
  const [discarding, setDiscarding] = useState<RecoveredSession>();

  const refresh = useCallback(async () => {
    const excludeSessionId = getActiveSession()?.session.id ?? statusSessionId;
    const found = await listRecoverable({ excludeSessionId });
    const { offer, empty } = partitionRecoverable(found);
    await Promise.all(empty.map((r) => discardRecovered(r.session.id)));
    return offer;
  }, [statusSessionId]);

  useEffect(() => {
    let cancelled = false;
    refresh()
      .then((offer) => {
        if (!cancelled) setItems(offer);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(t('recovery.failed', { message: e instanceof Error ? e.message : String(e) }));
      });
    return () => {
      cancelled = true;
    };
    // a finished session (phase → idle) may have left nothing, a crashed one something: re-check on both ends
  }, [refresh, idle, t]);

  const save = async (item: RecoveredSession) => {
    try {
      await commitRecovered(item.session.id);
      navigate(`/history/${encodeURIComponent(item.session.id)}`);
    } catch (e) {
      setError(t('recovery.failed', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  const discard = async () => {
    const item = discarding;
    if (!item) return;
    try {
      await discardRecovered(item.session.id);
      setItems((list) => list.filter((x) => x.session.id !== item.session.id));
    } catch (e) {
      setError(t('recovery.failed', { message: e instanceof Error ? e.message : String(e) }));
    }
    setDiscarding(undefined);
  };

  if (items.length === 0 && !error) return null;

  return (
    <Stack gap="sm">
      {error && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setError(undefined)} closeButtonLabel={t('dismiss')}>
          {error}
        </Alert>
      )}
      {items.map((item) => (
        <Alert
          key={item.session.id}
          color="yellow"
          variant="light"
          icon={<IconAlertTriangle aria-hidden />}
          title={tc('recovery.title')}
          role="region"
          aria-label={tc('recovery.title')}
        >
          <Stack gap="sm">
            <Text size="sm">{tc('recovery.text')}</Text>
            <Text size="sm" fw={500}>
              {t('recovery.details', {
                title: item.session.title,
                date: formatDateTime(item.session.startedAt, i18n.language),
                count: countRecoverableSegments(item.segments),
              })}
            </Text>
            <Group gap="xs">
              <Button
                size="md"
                mih={44}
                leftSection={<IconDeviceFloppy size={18} aria-hidden />}
                onClick={() => void save(item)}
              >
                {tc('recovery.keep')}
              </Button>
              <ExportMenu
                subject={item.session.title}
                getBundle={() => item}
                onError={setError}
              />
              <Button
                size="md"
                mih={44}
                variant="subtle"
                color="red"
                leftSection={<IconTrash size={18} aria-hidden />}
                onClick={() => setDiscarding(item)}
              >
                {tc('recovery.discard')}
              </Button>
            </Group>
          </Stack>
        </Alert>
      ))}
      <ConfirmDialog
        opened={discarding !== undefined}
        title={t('recovery.discardTitle')}
        confirmLabel={tc('recovery.discard')}
        onConfirm={discard}
        onClose={() => setDiscarding(undefined)}
      >
        {t('recovery.discardText')}
      </ConfirmDialog>
    </Stack>
  );
}
