import { Alert, Badge, Button, Divider, Group, Progress, Select, Stack, Switch, Text, Title } from '@mantine/core';
import { IconCloudOff, IconPlugConnected, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { requestPersistentStorage } from '@dc/core';
import { installedPacks, runtimeCachedBytes, tierSupport, TIER_IDS, type TierId } from '@dc/engines';
import { formatBytes } from '../../components/appearance/files';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { usagePercent } from '../settings/storage';
import { TierCard, languageName } from './TierCard';
import './localModels.css';
import { saveLocalEngineSettings, useLocalEngineSettings, isTierSetting } from './settings';
import { useLocalModels, useOnline } from './useLocalModels';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type Status = { kind: 'ok' | 'error'; text: string };

/** Settings → On-device models: tiers by device capability, consented download, storage, deletion. */
export function LocalModelsSection() {
  const { t, i18n } = useTranslation('localModels');
  const tr = t as unknown as Tr;
  const m = useLocalModels();
  const online = useOnline();
  const settings = useLocalEngineSettings();
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmPack, setConfirmPack] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [verifying, setVerifying] = useState<number | null>(null);
  const lang = i18n.language;

  const packs = installedPacks(m.installed);
  const runtimeBytes = runtimeCachedBytes(m.installed);
  const usable = m.tiers.filter((x) => x.support.ok && x.plan);
  const ready = usable.some((x) => x.complete);
  const noTier = m.ready && usable.length === 0;

  const tierOptions = [
    { value: 'auto', label: t('settings.tier.auto') },
    ...TIER_IDS.map((id) => ({ value: id, label: t(`tiers.${id}.name`), disabled: !tierSupport(id, m.device).ok })),
  ];

  const persist = async () => {
    const granted = await requestPersistentStorage().catch(() => false);
    setStatus({ kind: granted ? 'ok' : 'error', text: granted ? t('storage.persistGranted') : t('storage.persistDenied') });
    await m.refresh();
  };

  const verify = async () => {
    setVerifying(0);
    setStatus(null);
    try {
      const bad = await m.verify((done, total) => setVerifying(total > 0 ? (done / total) * 100 : 0));
      setStatus(bad.length === 0 ? { kind: 'ok', text: t('verify.ok') } : { kind: 'error', text: t('verify.bad', { count: bad.length }) });
    } catch {
      setStatus({ kind: 'error', text: t('verify.failed') });
    } finally {
      setVerifying(null);
    }
  };

  return (
    <Stack gap="xl">
      <Stack gap="xs">
        <Text size="sm">{t('intro')}</Text>
        <Group gap="xs" role="status" aria-live="polite">
          {online ? (
            <Badge color="blue" leftSection={<IconPlugConnected size={12} aria-hidden="true" />}>
              {t('offline.online')}
            </Badge>
          ) : (
            <Badge color="orange" leftSection={<IconCloudOff size={12} aria-hidden="true" />}>
              {t('offline.offline')}
            </Badge>
          )}
          <Badge color={ready ? 'green' : 'gray'} variant="light">
            {ready ? t('offline.ready', { language: languageName(m.language, lang) }) : t('offline.notReady', { language: languageName(m.language, lang) })}
          </Badge>
        </Group>
        <Text size="sm" c="dimmed">
          {online ? t('offline.hintOnline') : t('offline.hintOffline')}
        </Text>
      </Stack>

      {noTier && (
        <Alert color="orange" variant="light" role="alert">
          {tr(`problem.${m.tiers[0]?.support.ok === false ? m.tiers[0].support.problem : 'no-model'}`, { language: languageName(m.language, lang) })}
        </Alert>
      )}

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('settings.title')}
        </Title>
        <Select
          label={t('settings.tier.label')}
          description={t('settings.tier.hint')}
          data={tierOptions}
          value={settings.tier}
          allowDeselect={false}
          onChange={(v) => v && isTierSetting(v) && saveLocalEngineSettings({ tier: v })}
          comboboxProps={{ withinPortal: true }}
          maw={420}
          styles={{ input: { minHeight: 44 } }}
        />
        <Switch
          label={t('settings.wordTimestamps.label')}
          description={t('settings.wordTimestamps.hint')}
          checked={settings.wordTimestamps}
          onChange={(e) => saveLocalEngineSettings({ wordTimestamps: e.currentTarget.checked })}
        />
      </Stack>

      <Divider />

      <Stack gap="sm" component="section" aria-labelledby="dc-local-tiers">
        <Title order={3} size="h4" id="dc-local-tiers">
          {t('tiers.title', { language: languageName(m.language, lang) })}
        </Title>
        <Text size="sm" c="dimmed">
          {t('tiers.hint', { cores: m.device.cores, memory: m.device.memoryGB ?? '?', webgpu: m.device.webgpu ? t('tiers.yes') : t('tiers.no') })}
        </Text>
        {m.tiers.map((o) => (
          <TierCard
            key={o.tier}
            overview={o}
            installed={m.installed}
            language={m.language}
            download={m.download}
            online={online}
            onCancel={m.cancelDownload}
            onDownload={() => o.plan && void m.startDownload(o.tier, o.entries.filter((e) => !e.installed).map((e) => e.ref))}
          />
        ))}
      </Stack>

      <Divider />

      <Stack gap="sm" component="section" aria-labelledby="dc-local-installed">
        <Title order={3} size="h4" id="dc-local-installed">
          {t('installed.title')}
        </Title>
        {packs.length === 0 && runtimeBytes === 0 ? (
          <Text size="sm">{t('installed.empty')}</Text>
        ) : (
          <Stack gap="xs" role="list">
            {packs.map((p) => (
              <Group key={p.pack} gap="xs" justify="space-between" wrap="wrap" role="listitem">
                <Text size="sm" style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  <strong>{tr(`packs.${p.pack}`)}</strong> · {p.devices.map((d) => tr(`device.${d}`)).join(', ')} · {formatBytes(p.bytes, lang)}
                </Text>
                <Button
                  variant="default"
                  mih={44}
                  style={{ flex: 'none' }}
                  leftSection={<IconTrash size={16} aria-hidden="true" />}
                  onClick={() => setConfirmPack(p.pack)}
                  aria-label={t('installed.deleteOne', { name: tr(`packs.${p.pack}`) })}
                >
                  {t('installed.delete')}
                </Button>
              </Group>
            ))}
            {runtimeBytes > 0 && (
              <Text size="sm" role="listitem">
                <strong>{t('installed.runtime')}</strong> · {formatBytes(runtimeBytes, lang)}
              </Text>
            )}
          </Stack>
        )}
        {(packs.length > 0 || runtimeBytes > 0) && (
          <Group gap="sm">
            <Button variant="default" mih={44} loading={verifying !== null} onClick={() => void verify()}>
              {t('verify.button')}
            </Button>
            <Button variant="default" color="red" mih={44} leftSection={<IconTrash size={16} aria-hidden="true" />} onClick={() => setConfirmAll(true)}>
              {t('installed.deleteAll')}
            </Button>
          </Group>
        )}
        {verifying !== null && <Progress value={verifying} aria-label={t('verify.progress')} />}
        {status && (
          <Text size="sm" role="status" c={status.kind === 'ok' ? 'green.8' : 'red.8'}>
            {status.text}
          </Text>
        )}
      </Stack>

      <Divider />

      <Stack gap="xs" component="section" aria-labelledby="dc-local-storage">
        <Title order={3} size="h4" id="dc-local-storage">
          {t('storage.title')}
        </Title>
        {m.storage === undefined ? null : !m.storage.supported ? (
          <Text size="sm">{t('storage.unsupported')}</Text>
        ) : (
          <>
            <Text size="sm">{t('storage.usage', { used: formatBytes(m.storage.usage, lang), quota: formatBytes(m.storage.quota, lang) })}</Text>
            <Progress value={usagePercent(m.storage.usage, m.storage.quota)} aria-label={t('storage.title')} />
            <Text size="sm" c="dimmed">
              {m.storage.persisted ? t('storage.persisted') : t('storage.notPersisted')}
            </Text>
            {m.storage.persisted === false && (
              <Group>
                <Button variant="default" mih={44} onClick={() => void persist()}>
                  {t('storage.persist')}
                </Button>
              </Group>
            )}
          </>
        )}
        <Text size="sm" c="dimmed">
          {t('storage.sources')}
        </Text>
      </Stack>

      <ConfirmDialog
        opened={confirmPack !== null}
        title={t('installed.deleteTitle')}
        confirmLabel={t('installed.delete')}
        onClose={() => setConfirmPack(null)}
        onConfirm={async () => {
          const pack = confirmPack;
          setConfirmPack(null);
          if (pack) await m.removePack(pack as never);
        }}
      >
        {t('installed.deleteBody', { name: confirmPack ? tr(`packs.${confirmPack}`) : '' })}
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirmAll}
        title={t('installed.deleteAllTitle')}
        confirmLabel={t('installed.deleteAll')}
        onClose={() => setConfirmAll(false)}
        onConfirm={async () => {
          setConfirmAll(false);
          await m.removeAll();
        }}
      >
        {t('installed.deleteAllBody')}
      </ConfirmDialog>
    </Stack>
  );
}

export type { TierId };
