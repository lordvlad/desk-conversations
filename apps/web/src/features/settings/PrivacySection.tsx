import { Alert, Anchor, Button, Divider, Group, List, Progress, Stack, Switch, Text, Title } from '@mantine/core';
import { IconShieldLock } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { requestPersistentStorage } from '@dc/core';
import { getEngine } from '@dc/engines';
import { deleteAllCredentials, deleteAllHistory, deleteAllVoiceProfiles, settingsStore } from '@dc/store';
import { formatBytes } from '../../components/appearance/files';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { useSettings } from '../../state/hooks';
import { usagePercent, useStorageInfo } from './storage';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type Danger = 'history' | 'secrets';
type Status = { kind: 'ok' | 'error'; text: string };

export function PrivacySection() {
  const { t, i18n } = useTranslation(['settings', 'common', 'engines']);
  const tr = t as unknown as Tr;
  const historyEnabled = useSettings((s) => s.historyEnabled);
  const engineId = useSettings((s) => s.engineId);
  const { info, refresh } = useStorageInfo();
  const [confirm, setConfirm] = useState<Danger | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const lang = i18n.language;
  const engineLabel = i18n.exists(`${engineId}:label`)
    ? tr(`${engineId}:label`)
    : i18n.exists(`engines:${engineId}.label`)
      ? tr(`engines:${engineId}.label`)
      : engineId;
  const engineConfig = useSettings((s) => s.engineConfigs[s.engineId]);
  const dynamic = getEngine(engineId)?.privacy?.(engineConfig);
  const enginePrivacy =
    dynamic && i18n.exists(dynamic.key)
      ? tr(dynamic.key, dynamic.params)
      : i18n.exists(`engines:${engineId}.privacy`)
        ? tr(`engines:${engineId}.privacy`)
        : t('engines:privacy.generic');

  const fail = () => setStatus({ kind: 'error', text: t('privacy.delete.failed') });

  const persist = async () => {
    const granted = await requestPersistentStorage().catch(() => false);
    setStatus({ kind: granted ? 'ok' : 'error', text: granted ? t('privacy.storage.persistGranted') : t('privacy.storage.persistDenied') });
    await refresh();
  };

  return (
    <Stack gap="xl">
      <Stack gap="xs">
        <Switch
          label={t('privacy.history.label')}
          description={t('privacy.history.hint')}
          checked={historyEnabled}
          onChange={(e) => settingsStore.getState().update({ historyEnabled: e.currentTarget.checked })}
        />
        <Text size="sm" c="dimmed">
          {historyEnabled ? t('privacy.history.on') : t('privacy.history.off')}
        </Text>
      </Stack>

      <Divider />

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('privacy.storage.title')}
        </Title>
        {info === undefined ? (
          <Text size="sm">{t('loading')}</Text>
        ) : !info.supported ? (
          <Text size="sm">{t('privacy.storage.unsupported')}</Text>
        ) : (
          <>
            <Text size="sm">{t('privacy.storage.usage', { used: formatBytes(info.usage, lang), quota: formatBytes(info.quota, lang) })}</Text>
            <Progress value={usagePercent(info.usage, info.quota)} aria-label={t('privacy.storage.title')} />
            <Text size="sm" c="dimmed">
              {info.persisted ? t('privacy.storage.persisted') : t('privacy.storage.notPersisted')}
            </Text>
            {info.persisted === false && (
              <Group>
                <Button variant="default" mih={44} onClick={() => void persist()}>
                  {t('privacy.storage.persist')}
                </Button>
              </Group>
            )}
          </>
        )}
      </Stack>

      <Divider />

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('privacy.delete.title')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('privacy.delete.hint')}
        </Text>
        <Group gap="sm" wrap="wrap">
          <Button color="red" variant="light" mih={44} onClick={() => setConfirm('history')}>
            {t('privacy.delete.history')}
          </Button>
          <Button color="red" variant="light" mih={44} onClick={() => setConfirm('secrets')}>
            {t('privacy.delete.secrets')}
          </Button>
        </Group>
        <Text size="sm" role={status?.kind === 'error' ? 'alert' : 'status'} c={status?.kind === 'error' ? 'red' : undefined} aria-live="polite">
          {status?.text}
        </Text>
      </Stack>

      <Divider />

      <Alert variant="light" color="blue" icon={<IconShieldLock aria-hidden="true" />} title={t('privacy.audio.title')}>
        <Stack gap="xs">
          <Text size="sm">
            {t('privacy.audio.current', { engine: engineLabel })} {enginePrivacy}
          </Text>
          <List size="sm" spacing={4}>
            <List.Item>{t('privacy.audio.local')}</List.Item>
            <List.Item>{t('privacy.audio.noTelemetry')}</List.Item>
            <List.Item>{t('privacy.audio.voiceprints')}</List.Item>
            <List.Item>{t('privacy.audio.keys')}</List.Item>
          </List>
          {/* Absolute URL: Play requires the policy inside the app, and the Android app opens it in the system browser. */}
          <Anchor
            href={`https://lordvlad.github.io/desk-conversations/privacy.html#${lang.startsWith('de') ? 'de' : 'en'}`}
            target="_blank"
            rel="noopener noreferrer"
            size="sm"
            py={8}
          >
            {t('privacy.audio.policy')}
          </Anchor>
        </Stack>
      </Alert>

      <ConfirmDialog
        opened={confirm === 'history'}
        title={t('privacy.delete.history')}
        confirmLabel={t('common:delete')}
        onConfirm={async () => {
          try {
            await deleteAllHistory();
            setStatus({ kind: 'ok', text: t('privacy.delete.historyDone') });
            await refresh();
          } catch {
            fail();
          }
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('privacy.delete.historyConfirm')}
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirm === 'secrets'}
        title={t('privacy.delete.secrets')}
        confirmLabel={t('common:delete')}
        onConfirm={async () => {
          try {
            await Promise.all([deleteAllCredentials(), deleteAllVoiceProfiles()]);
            setStatus({ kind: 'ok', text: t('privacy.delete.secretsDone') });
            await refresh();
          } catch {
            fail();
          }
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('privacy.delete.secretsConfirm')}
      </ConfirmDialog>
    </Stack>
  );
}
