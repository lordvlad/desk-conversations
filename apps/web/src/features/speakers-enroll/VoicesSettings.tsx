import { Alert, Badge, Button, Divider, Group, List, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { IconFingerprint, IconMicrophone, IconShieldLock, IconTrash } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listVoiceProfiles } from '@dc/store';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { useRoster } from '../../state/hooks';
import { deleteAllVoices, deleteStoredProfile, useVoiceConsent } from './voices';

type Row = { id: string; name: string; createdAt: number; updatedAt: number };
type Pending = { kind: 'one'; row: Row } | { kind: 'all' };

/** Settings → "Voices (Regulars)": consent, the stored voiceprints, per-person and delete-all. */
export function VoicesSettings() {
  const { t, i18n } = useTranslation('enrollment');
  const consent = useVoiceConsent();
  const participants = useRoster((s) => s.participants);
  // reload when a link between participant and profile changes (enrolled / deleted elsewhere)
  const linkKey = participants.map((p) => `${p.id}:${p.profileId ?? ''}`).join('|');
  const [rows, setRows] = useState<Row[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string }>();
  const date = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }), [i18n.language]);

  const load = useCallback(async () => {
    try {
      const profiles = await listVoiceProfiles();
      setRows(profiles.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt })));
      setLoadFailed(false);
    } catch {
      setRows([]);
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, linkKey]);

  const confirm = async () => {
    const action = pending;
    if (!action) return;
    try {
      if (action.kind === 'one') {
        await deleteStoredProfile(action.row.id);
        setStatus({ kind: 'ok', text: t('settings.deletedOne', { name: action.row.name }) });
      } else {
        await deleteAllVoices();
        setStatus({ kind: 'ok', text: t('settings.deletedAll') });
      }
      await load();
    } catch {
      setStatus({ kind: 'error', text: t('settings.deleteFailed') });
    }
    setPending(undefined);
  };

  const shown = pending?.kind === 'one' ? pending.row.name : '';

  return (
    <Stack gap="xl">
      <Stack gap="sm">
        <Group gap="xs" justify="space-between" wrap="nowrap" align="flex-start">
          <Title order={3} size="h4">
            {t('settings.consent.title')}
          </Title>
          <Badge color={consent ? 'green' : 'gray'} variant="light" size="lg" style={{ textTransform: 'none' }}>
            {consent ? t('settings.consent.given') : t('settings.consent.missing')}
          </Badge>
        </Group>
        <Text size="sm">{t('settings.consent.text')}</Text>
        <List size="sm" spacing={4} icon={<IconShieldLock size={16} aria-hidden />}>
          <List.Item>{t('consent.points.biometric')}</List.Item>
          <List.Item>{t('consent.points.encrypted')}</List.Item>
          <List.Item>{t('consent.points.neverUploaded')}</List.Item>
          <List.Item>{t('consent.points.delete')}</List.Item>
        </List>
        {!consent && <Text size="sm" c="dimmed">{t('settings.consent.askLater')}</Text>}
      </Stack>

      <Divider />

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('settings.stored.title')}
        </Title>
        {rows === undefined ? (
          <Loader size="sm" aria-label={t('settings.loading')} />
        ) : loadFailed ? (
          <Alert color="red" role="alert" title={t('settings.loadFailed.title')}>
            {t('settings.loadFailed.text')}
          </Alert>
        ) : rows.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t('settings.stored.none')}
          </Text>
        ) : (
          <Stack component="ul" gap="xs" className="dc-enroll-voices">
            {rows.map((row) => (
              <Paper component="li" key={row.id} withBorder radius="md" p="sm">
                <Group wrap="nowrap" justify="space-between" gap="sm">
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text fw={600} lineClamp={1}>
                      {row.name}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t('settings.stored.created', { date: date.format(row.createdAt) })}
                      {row.updatedAt > row.createdAt + 60_000 && ` · ${t('settings.stored.updated', { date: date.format(row.updatedAt) })}`}
                    </Text>
                  </Stack>
                  <Button
                    variant="subtle"
                    color="red"
                    size="md"
                    mih={44}
                    leftSection={<IconTrash size={18} aria-hidden />}
                    aria-label={t('settings.stored.deleteAria', { name: row.name })}
                    onClick={() => setPending({ kind: 'one', row })}
                  >
                    {t('settings.stored.delete')}
                  </Button>
                </Group>
              </Paper>
            ))}
          </Stack>
        )}

        <Group gap="xs">
          <Button component="a" href="#/enroll" variant="light" size="md" mih={44} leftSection={<IconMicrophone size={18} aria-hidden />}>
            {t('settings.record')}
          </Button>
          <Button
            variant="light"
            color="red"
            size="md"
            mih={44}
            leftSection={<IconTrash size={18} aria-hidden />}
            disabled={!consent && (rows?.length ?? 0) === 0}
            onClick={() => setPending({ kind: 'all' })}
          >
            {t('settings.deleteAll')}
          </Button>
        </Group>
        {status && (
          <Text size="sm" role="status" c={status.kind === 'error' ? 'red' : undefined}>
            {status.text}
          </Text>
        )}
      </Stack>

      <Divider />

      <Alert variant="light" color="blue" icon={<IconFingerprint aria-hidden />} title={t('settings.privacy.title')}>
        <Stack gap={4}>
          <Text size="sm">{t('settings.privacy.storage')}</Text>
          <Text size="sm">{t('settings.privacy.usage')}</Text>
        </Stack>
      </Alert>

      <ConfirmDialog
        opened={pending?.kind === 'one'}
        title={t('settings.confirmOne.title', { name: shown })}
        confirmLabel={t('settings.stored.delete')}
        onConfirm={confirm}
        onClose={() => setPending(undefined)}
      >
        {t('settings.confirmOne.text')}
      </ConfirmDialog>
      <ConfirmDialog
        opened={pending?.kind === 'all'}
        title={t('settings.confirmAll.title')}
        confirmLabel={t('settings.confirmAll.confirm')}
        onConfirm={confirm}
        onClose={() => setPending(undefined)}
      >
        {t('settings.confirmAll.text')}
      </ConfirmDialog>
    </Stack>
  );
}
