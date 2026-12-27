import { Alert, Button, Group, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { IconCheck, IconDownload, IconTrash, IconX } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../../components/appearance/files';
import { ConfirmDialog } from '../../../lib/ConfirmDialog';
import { refreshInstalledModels } from '../../native-android/installedModels';
import { SHERPA_ASR_MODELS, SHERPA_SPEAKER_MODELS } from '../../native-android/sherpaModels';
import { useInstalledModels, useModelOps } from '../hooks';
import { modelController } from '../modelController';
import { languageName, sourceHost, type CatalogModel, type ModelKind, type ModelOpState } from '../modelManager';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

type Row = { id: string; kind: ModelKind; label: string; languages: readonly string[]; bytes: number; model?: CatalogModel; installed: boolean };

const CATALOG: readonly CatalogModel[] = [...SHERPA_ASR_MODELS, ...SHERPA_SPEAKER_MODELS];

/** Catalog rows plus installed models the catalog doesn't know (e.g. from an older app version) so they can still be deleted. */
function buildRows(installed: readonly { id: string; kind: ModelKind; bytes: number }[]): Record<ModelKind, Row[]> {
  const byId = new Map(installed.map((m) => [m.id, m]));
  const rows: Record<ModelKind, Row[]> = { asr: [], speaker: [] };
  for (const m of CATALOG) {
    const inst = byId.get(m.id);
    rows[m.kind].push({ id: m.id, kind: m.kind, label: m.label, languages: m.languages, bytes: inst?.bytes ?? m.bytes, model: m, installed: inst !== undefined });
  }
  for (const m of installed) {
    if (!CATALOG.some((c) => c.id === m.id)) rows[m.kind].push({ id: m.id, kind: m.kind, label: m.id, languages: [], bytes: m.bytes, installed: true });
  }
  return rows;
}

function ProgressView({ name, op }: { name: string; op: Extract<ModelOpState, { phase: 'downloading' }> }) {
  const { t, i18n } = useTranslation('android');
  const percent = Math.round(op.fraction * 100);
  // screen readers hear every 10 %, not every progress event
  const announced = Math.floor(percent / 10) * 10;
  return (
    <div className="dc-android-progress">
      <progress value={op.fraction} max={1} aria-label={t('models.progressLabel', { name })} className="dc-android-progress-bar" />
      <Text size="xs" c="dimmed">
        {t('models.progress', {
          name,
          percent,
          loaded: formatBytes(op.loaded, i18n.language),
          total: formatBytes(op.total, i18n.language),
        })}
        {op.fileCount > 1 && ` · ${t('models.progressFile', { index: op.fileIndex + 1, count: op.fileCount })}`}
      </Text>
      <span className="dc-sr-only" role="status">
        {t('models.progress', { name, percent: announced, loaded: formatBytes(op.loaded, i18n.language), total: formatBytes(op.total, i18n.language) })}
      </span>
    </div>
  );
}

type ModelRowProps = { row: Row; op: ModelOpState; busy: boolean; onDownload(): void; onDelete(): void };

function ModelRow({ row, op, busy, onDownload, onDelete }: ModelRowProps) {
  const { t, i18n } = useTranslation('android');
  const tr = t as unknown as Tr;
  const lang = i18n.language;
  const downloading = op.phase === 'downloading';
  const deleting = op.phase === 'deleting';
  const langs = row.languages.map((l) => languageName(l, lang)).join(', ');

  return (
    <Paper withBorder radius="md" p="md" component="li" className="dc-android-model" data-installed={row.installed ? '' : undefined}>
      <Stack gap="xs">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <div className="dc-android-model-text">
            <Text fw={600}>{row.label}</Text>
            <Text size="sm" c="dimmed">
              {formatBytes(row.bytes, lang)}
              {langs && ` · ${t('models.languages', { list: langs })}`}
            </Text>
            {row.model && <Text size="sm">{tr(`models.catalog.${row.model.id}`)}</Text>}
          </div>
          <Text size="sm" fw={600} className="dc-android-model-state" data-installed={row.installed ? '' : undefined}>
            {row.installed && <IconCheck size={16} aria-hidden style={{ verticalAlign: '-3px', marginInlineEnd: 4 }} />}
            {row.installed ? t('models.installed') : t('models.notInstalled')}
          </Text>
        </Group>

        {downloading && <ProgressView name={row.label} op={op} />}

        <Group gap="sm">
          {!row.installed && !downloading && row.model && (
            <Button
              mih={44}
              leftSection={<IconDownload size={18} aria-hidden />}
              disabled={busy || deleting}
              aria-label={t('models.downloadModel', { name: row.label })}
              onClick={onDownload}
            >
              {t('models.download')}
            </Button>
          )}
          {downloading && (
            <Button
              mih={44}
              variant="default"
              leftSection={<IconX size={18} aria-hidden />}
              disabled={op.cancelling}
              aria-label={t('models.cancelModel', { name: row.label })}
              onClick={() => void modelController.cancel(row.id)}
            >
              {op.cancelling ? t('models.cancelling') : t('models.cancel')}
            </Button>
          )}
          {row.installed && !downloading && (
            <Button
              mih={44}
              variant="default"
              color="red"
              leftSection={<IconTrash size={18} aria-hidden />}
              loading={deleting}
              disabled={busy}
              aria-label={t('models.deleteModel', { name: row.label })}
              onClick={onDelete}
            >
              {t('models.delete')}
            </Button>
          )}
        </Group>

        {op.phase === 'error' && (
          <Alert
            color={op.code === 'cancelled' ? 'gray' : 'red'}
            variant="light"
            role={op.code === 'cancelled' ? 'status' : 'alert'}
            withCloseButton
            closeButtonLabel={t('models.dismiss')}
            onClose={() => modelController.dismiss(row.id)}
          >
            {tr(`models.errors.${op.code}`, { message: op.message ?? '' })}
          </Alert>
        )}
        {op.phase === 'done' && (
          <Text size="sm" role="status">
            {op.outcome === 'installed' ? t('models.installedNow', { name: row.label }) : t('models.deletedNow', { name: row.label })}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

/** Settings block for the sherpa-onnx models: catalog, sizes, installed state, consent-gated download, delete. */
export function ModelManager() {
  const { t, i18n } = useTranslation('android');
  const installed = useInstalledModels();
  const ops = useModelOps();
  const [consent, setConsent] = useState<CatalogModel>();
  const [removal, setRemoval] = useState<Row>();
  const rows = useMemo(() => buildRows(installed.models), [installed.models]);
  const busy = Object.values(ops).some((o) => o.phase === 'downloading');
  const lang = i18n.language;

  const groups: ModelKind[] = ['asr', 'speaker'];

  return (
    <Stack gap="md" component="section" aria-labelledby="dc-android-models-title">
      <Title order={3} size="h4" id="dc-android-models-title">
        {t('models.title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('models.intro')}
      </Text>
      <Text size="sm" fw={500}>
        {installed.freeBytes === null ? t('models.freeSpaceUnknown') : t('models.freeSpace', { size: formatBytes(installed.freeBytes, lang) })}
      </Text>

      {!installed.loaded && !installed.error && (
        <Text size="sm" role="status">
          {t('models.loading')}
        </Text>
      )}
      {installed.error && (
        <Alert color="red" variant="light" role="alert">
          <Stack gap="xs" align="flex-start">
            <span>{t('models.loadFailed', { message: installed.error })}</span>
            <Button size="sm" mih={44} variant="default" onClick={() => void refreshInstalledModels()}>
              {t('models.retry')}
            </Button>
          </Stack>
        </Alert>
      )}

      {groups.map((kind) => (
        <Stack key={kind} gap="sm" component="section" aria-labelledby={`dc-android-models-${kind}`}>
          <Title order={4} size="h5" id={`dc-android-models-${kind}`}>
            {t(`models.groups.${kind}`)}
          </Title>
          {rows[kind].length === 0 ? (
            <Text size="sm">{t('models.empty')}</Text>
          ) : (
            <ul className="dc-android-model-list">
              {rows[kind].map((row) => (
                <ModelRow
                  key={row.id}
                  row={row}
                  op={ops[row.id] ?? { phase: 'idle' }}
                  busy={busy}
                  onDownload={() => setConsent(row.model)}
                  onDelete={() => setRemoval(row)}
                />
              ))}
            </ul>
          )}
        </Stack>
      ))}

      <Modal opened={consent !== undefined} onClose={() => setConsent(undefined)} title={consent ? t('models.consent.title', { name: consent.label }) : ''} centered size="sm" trapFocus returnFocus>
        {consent && (
          <Stack gap="sm">
            <Text size="sm" fw={600}>
              {t('models.consent.size', { size: formatBytes(consent.bytes, lang) })}
            </Text>
            <Text size="sm">{t('models.consent.source', { host: sourceHost(consent) })}</Text>
            <Text size="sm">{t('models.consent.storage')}</Text>
            <Text size="sm">{t('models.consent.wifi')}</Text>
            {installed.freeBytes !== null && (
              <Text size="sm" c={installed.freeBytes < consent.bytes ? 'red' : undefined}>
                {installed.freeBytes < consent.bytes ? t('models.errors.space') : t('models.consent.space', { size: formatBytes(installed.freeBytes, lang) })}
              </Text>
            )}
            <Group justify="flex-end" mt="sm" gap="sm">
              <Button variant="default" size="md" mih={44} data-autofocus onClick={() => setConsent(undefined)}>
                {t('models.consent.cancel')}
              </Button>
              <Button
                size="md"
                mih={44}
                leftSection={<IconDownload size={18} aria-hidden />}
                onClick={() => {
                  const model = consent;
                  setConsent(undefined);
                  void modelController.download(model);
                }}
              >
                {t('models.consent.confirm')}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      <ConfirmDialog
        opened={removal !== undefined}
        title={removal ? t('models.deleteConfirm.title', { name: removal.label }) : ''}
        confirmLabel={t('models.deleteConfirm.confirm')}
        onClose={() => setRemoval(undefined)}
        onConfirm={async () => {
          const row = removal;
          setRemoval(undefined);
          if (row) await modelController.remove(row.id);
        }}
      >
        {removal ? t('models.deleteConfirm.text', { size: formatBytes(removal.bytes, lang) }) : ''}
      </ConfirmDialog>
    </Stack>
  );
}
