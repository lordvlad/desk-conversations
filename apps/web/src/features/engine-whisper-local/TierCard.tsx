import { Alert, Badge, Button, Group, List, Modal, Paper, Progress, Stack, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconDownload, IconInfoCircle } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HF_HOST, downloadTodo, sumBytes, type InstalledState, type TierOverview } from '@dc/engines';
import { formatBytes } from '../../components/appearance/files';
import type { DownloadState } from './useLocalModels';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type TierCardProps = {
  overview: TierOverview;
  installed: InstalledState;
  /** BCP-47 of the speech language the models are chosen for */
  language: string;
  download: DownloadState;
  online: boolean;
  onDownload(): void;
  onCancel(): void;
};

export function TierCard({ overview, installed, language, download, online, onDownload, onCancel }: TierCardProps) {
  const { t, i18n } = useTranslation('localModels');
  const tr = t as unknown as Tr;
  const [consent, setConsent] = useState(false);
  const { tier, support, plan, entries } = overview;
  const usable = support.ok && plan !== undefined;
  const mine = download.phase !== 'idle' && download.tier === tier ? download : undefined;
  const running = download.phase === 'running';
  const id = `dc-tier-${tier}`;
  const todo = plan ? downloadTodo(entries.filter((e) => !e.installed).map((e) => e.ref), installed) : [];
  const total = sumBytes(todo);

  return (
    <Paper component="section" withBorder p="md" radius="md" className="dc-local-tier" data-unavailable={usable ? undefined : ''} aria-labelledby={`${id}-title`}>
      <Stack gap="sm">
        <Group gap="xs" wrap="wrap" justify="space-between">
          <Title order={3} size="h4" id={`${id}-title`}>
            {t(`tiers.${tier}.name`)}
          </Title>
          <Group gap={6}>
            {overview.recommended && usable && <Badge color="blue">{t('badge.recommended')}</Badge>}
            {overview.complete && usable && (
              <Badge color="green" leftSection={<IconCheck size={12} aria-hidden="true" />}>
                {t('badge.downloaded')}
              </Badge>
            )}
            {!usable && <Badge color="gray">{t('badge.unavailable')}</Badge>}
          </Group>
        </Group>
        <Text size="sm">{t(`tiers.${tier}.description`)}</Text>

        {!support.ok && (
          <Alert color="orange" variant="light" icon={<IconInfoCircle aria-hidden="true" />} p="xs">
            <Text size="sm">
              <span className="dc-sr-only">{t('badge.unavailable')}: </span>
              {tr(`problem.${support.problem}`)}
            </Text>
          </Alert>
        )}
        {support.ok && !plan && (
          <Alert color="orange" variant="light" icon={<IconInfoCircle aria-hidden="true" />} p="xs">
            <Text size="sm">{t('problem.no-model', { language: languageName(language, i18n.language) })}</Text>
          </Alert>
        )}

        {plan && (
          <List spacing={4} size="sm" aria-label={t('models.label', { language: languageName(language, i18n.language) })} listStyleType="none" className="dc-local-models">
            {entries.map((e) => (
              <List.Item key={`${e.ref.pack}:${e.ref.device}`}>
                <Group gap="xs" wrap="wrap">
                  <Text size="sm" fw={600}>
                    {tr(`packs.${e.ref.pack}`)}
                  </Text>
                  <Text size="sm" c="dimmed">
                    {tr(`role.${e.role}`)} · {tr(`device.${e.ref.device}`)} · {formatBytes(e.bytes, i18n.language)} ·{' '}
                    {e.installed ? t('state.downloaded') : t('state.notDownloaded')}
                  </Text>
                </Group>
              </List.Item>
            ))}
          </List>
        )}

        {mine?.phase === 'running' && (
          <Stack gap={6}>
            <Progress
              value={mine.progress.totalBytes > 0 ? (mine.progress.loadedBytes / mine.progress.totalBytes) * 100 : 0}
              aria-label={t('download.progressLabel')}
              animated
            />
            <Text size="sm" role="status" aria-live="polite">
              {t('download.progress', {
                loaded: formatBytes(mine.progress.loadedBytes, i18n.language),
                total: formatBytes(mine.progress.totalBytes, i18n.language),
                index: Math.min(mine.progress.fileIndex + 1, mine.progress.fileCount),
                count: mine.progress.fileCount,
              })}
            </Text>
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              {mine.progress.file}
            </Text>
            <Group>
              <Button variant="default" mih={44} onClick={onCancel}>
                {t('download.cancel')}
              </Button>
            </Group>
          </Stack>
        )}
        {mine?.phase === 'error' && (
          <Alert color="red" variant="light" icon={<IconAlertTriangle aria-hidden="true" />} p="xs" role="alert">
            <Text size="sm">{tr(`download.error.${mine.code}`)}</Text>
          </Alert>
        )}
        {mine?.phase === 'done' && (
          <Text size="sm" role="status" c="green.8">
            {t('download.done')}
          </Text>
        )}

        {usable && !overview.complete && mine?.phase !== 'running' && (
          <Stack gap={4}>
            <Group>
              <Button mih={44} leftSection={<IconDownload size={16} aria-hidden="true" />} disabled={running || !online} onClick={() => setConsent(true)}>
                {t('download.button', { size: formatBytes(total, i18n.language) })}
              </Button>
            </Group>
            {!online && (
              <Text size="xs" c="dimmed">
                {t('download.needsConnection')}
              </Text>
            )}
          </Stack>
        )}
      </Stack>

      <Modal opened={consent} onClose={() => setConsent(false)} title={t('consent.title', { name: t(`tiers.${tier}.name`) })} centered size="md" trapFocus returnFocus>
        <Stack gap="xs">
          <Text size="sm">{t('consent.intro', { size: formatBytes(total, i18n.language) })}</Text>
          <List size="sm" spacing={2}>
            {todo.map((r) => (
              <List.Item key={r.key}>
                <Text size="sm" component="span" style={{ overflowWrap: 'anywhere' }}>
                  {r.label} — {formatBytes(r.bytes, i18n.language)}
                </Text>
              </List.Item>
            ))}
          </List>
          <Text size="sm">{t('consent.source', { hf: new URL(HF_HOST).host, cdn: 'cdn.jsdelivr.net' })}</Text>
          <Text size="sm" c="dimmed">
            {t('consent.verify')}
          </Text>
        </Stack>
        <Group justify="flex-end" mt="lg" gap="sm">
          <Button variant="default" size="md" mih={44} data-autofocus onClick={() => setConsent(false)}>
            {t('consent.cancel')}
          </Button>
          <Button
            size="md"
            mih={44}
            onClick={() => {
              setConsent(false);
              onDownload();
            }}
          >
            {t('consent.confirm', { size: formatBytes(total, i18n.language) })}
          </Button>
        </Group>
      </Modal>
    </Paper>
  );
}

export function languageName(bcp47: string, uiLanguage: string): string {
  const base = bcp47.split(/[-_]/)[0] ?? bcp47;
  try {
    return new Intl.DisplayNames([uiLanguage], { type: 'language' }).of(base) ?? bcp47;
  } catch {
    return bcp47;
  }
}
