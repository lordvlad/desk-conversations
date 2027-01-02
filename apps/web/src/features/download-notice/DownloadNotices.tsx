import { Anchor, Button, Group, Notification, Progress, Stack } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { parseHash, useHash } from '../../ext';
import { cancelDownload, dismissDownload, downloadStore } from '../engine-whisper-local/downloadStore';
import { LOCAL_MODELS_SECTION } from '../engine-whisper-local/settings';
import { useModelOps } from '../native-android-ui/hooks';
import { modelController } from '../native-android-ui/modelController';
import { SHERPA_ASR_MODELS, SHERPA_SPEAKER_MODELS } from '../native-android/sherpaModels';

type Item = {
  /** stays the same for one download, so closing the notice lasts while its progress changes */
  key: string;
  /** settings page that shows this download itself */
  page: string;
  name: string;
  phase: 'running' | 'done' | 'error';
  percent: number;
  cancel(): void;
  dismiss(): void;
};

function useItems(): Item[] {
  const { t } = useTranslation('localModels');
  const local = useStore(downloadStore);
  const ops = useModelOps();
  const items: Item[] = [];
  if (local.phase !== 'idle') {
    const p = local.phase === 'running' ? local.progress : undefined;
    items.push({
      key: `local:${local.tier}`,
      page: `/settings/${LOCAL_MODELS_SECTION}`,
      name: t(`tiers.${local.tier}.name` as never) as string,
      phase: local.phase,
      percent: p && p.totalBytes > 0 ? Math.round((p.loadedBytes / p.totalBytes) * 100) : 0,
      cancel: cancelDownload,
      dismiss: dismissDownload,
    });
  }
  for (const [id, op] of Object.entries(ops)) {
    const phase =
      op.phase === 'downloading' ? 'running'
      : op.phase === 'done' && op.outcome === 'installed' ? 'done'
      : op.phase === 'error' && op.code !== 'cancelled' && op.code !== 'delete' ? 'error'
      : undefined;
    if (!phase) continue;
    items.push({
      key: `sherpa:${id}`,
      page: '/settings/android',
      name: [...SHERPA_ASR_MODELS, ...SHERPA_SPEAKER_MODELS].find((m) => m.id === id)?.label ?? id,
      phase,
      percent: op.phase === 'downloading' ? Math.round(op.fraction * 100) : 0,
      cancel: () => void modelController.cancel(id),
      dismiss: () => modelController.dismiss(id),
    });
  }
  return items;
}

/** Model downloads keep running when their settings page is left; this shows them everywhere else. */
export function DownloadNotices() {
  const { t } = useTranslation();
  const { path } = parseHash(useHash());
  const items = useItems();
  // `key:phase` of notices the user closed or has already seen on the download's own page
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const ids = items.map((i) => `${i.key}:${i.phase}`);
  const seen = items.flatMap((i, n) => (i.page === path && i.phase !== 'running' ? [ids[n]!] : []));
  // forget entries of downloads that are gone, so a retry notifies again
  const next = new Set([...hidden, ...seen].filter((id) => ids.includes(id)));
  if (next.size !== hidden.size || [...next].some((id) => !hidden.has(id))) setHidden(next);

  // never cover live captions; the outcome shows once the session screen is left
  if (path === '/live') return null;
  const visible = items.filter((i, n) => i.page !== path && !next.has(ids[n]!));
  if (visible.length === 0) return null;

  return (
    <Stack gap="xs" style={{ position: 'fixed', left: 12, right: 12, top: 'calc(72px + var(--dc-safe-top))', zIndex: 900, maxWidth: 480, margin: '0 auto' }}>
      {visible.map((i) => (
        <Notification
          key={i.key}
          withBorder
          role={i.phase === 'error' ? 'alert' : 'status'}
          color={i.phase === 'error' ? 'red' : i.phase === 'done' ? 'green' : undefined}
          closeButtonProps={{ 'aria-label': t('downloadNotice.close') }}
          onClose={() => (i.phase === 'running' ? setHidden(new Set([...next, `${i.key}:running`])) : i.dismiss())}
        >
          {t(i.phase === 'running' ? 'downloadNotice.running' : i.phase === 'done' ? 'downloadNotice.done' : 'downloadNotice.failed', { name: i.name, percent: i.percent })}
          {i.phase === 'running' && <Progress value={i.percent} aria-label={t('downloadNotice.progress')} mt={6} />}
          <Group gap="md" mt={4}>
            <Anchor href={`#${i.page}`} size="sm" py={8}>
              {t('downloadNotice.view')}
            </Anchor>
            {i.phase === 'running' && (
              <Button variant="subtle" size="compact-sm" mih={36} onClick={i.cancel}>
                {t('downloadNotice.cancel')}
              </Button>
            )}
          </Group>
        </Notification>
      ))}
    </Stack>
  );
}
