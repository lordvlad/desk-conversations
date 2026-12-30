import { ActionIcon, Alert, Anchor, Badge, Group, Loader, Paper, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPencil, IconSearch, IconTrash, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deleteSession, getSessionBundle, listSessions, renameSession } from '@dc/store';
import { RecoveryBanner } from '../../components/recovery/RecoveryBanner';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { ExportMenu } from '../../lib/ExportMenu';
import { formatDateTime, formatDuration } from '../../lib/format';
import { useSessionCostLabel } from '../../lib/sessionCost';
import { countSegments } from '../../lib/historyData';
import { ScreenShell } from '../../lib/ScreenShell';
import { useSettings } from '../../state/hooks';
import { HistoryOffNotice } from './HistoryOffNotice';
import {
  SEARCH_DEBOUNCE_MS,
  createLatestGuard,
  normalizeQuery,
  toHistoryRows,
  type HistoryRow,
} from './helpers';
import { TitleEditor } from './TitleEditor';
import './history.css';

type SessionItemProps = {
  row: HistoryRow;
  onRename(id: string, title: string): Promise<void>;
  onDelete(row: HistoryRow): void;
  onError(message: string): void;
};

function SessionItem({ row, onRename, onDelete, onError }: SessionItemProps) {
  const { t, i18n } = useTranslation('history');
  const [editing, setEditing] = useState(false);
  const { session } = row;
  const cost = useSessionCostLabel(session);
  const meta = [
    formatDateTime(session.startedAt, i18n.language),
    row.durationMs !== undefined ? formatDuration(row.durationMs, i18n.language) : undefined,
    t('item.participants', { count: row.participantCount }),
    row.segmentCount !== undefined ? t('item.segments', { count: row.segmentCount }) : undefined,
    cost,
  ].filter(Boolean);

  return (
    <Paper component="li" withBorder radius="md" p="md" className="dc-history-item">
      <Stack gap="xs">
        {editing ? (
          <TitleEditor
            title={session.title}
            onSave={async (title) => {
              await onRename(session.id, title);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Anchor
            href={`#/history/${encodeURIComponent(session.id)}`}
            fw={600}
            size="lg"
            c="inherit"
            underline="hover"
            className="dc-history-item__title"
            aria-label={t('item.open', { title: session.title })}
          >
            {session.title}
          </Anchor>
        )}
        <Text size="sm" c="dimmed">
          {meta.join(' · ')}
        </Text>
        <Group justify="space-between" gap="xs" align="center">
          <div>
            {row.matchCount !== undefined && row.matchCount > 0 && (
              <Badge variant="light" size="lg">
                {t('item.matches', { count: row.matchCount })}
              </Badge>
            )}
          </div>
          <Group gap="xs">
            <ExportMenu
              variant="icon"
              subject={session.title}
              getBundle={() => getSessionBundle(session.id)}
              onError={onError}
            />
            <ActionIcon
              variant="default"
              size={44}
              radius="md"
              aria-label={t('rename.aria', { title: session.title })}
              title={t('rename.title')}
              onClick={() => setEditing(true)}
            >
              <IconPencil size={20} aria-hidden />
            </ActionIcon>
            <ActionIcon
              variant="default"
              color="red"
              size={44}
              radius="md"
              aria-label={t('delete.aria', { title: session.title })}
              title={t('delete.title')}
              onClick={() => onDelete(row)}
            >
              <IconTrash size={20} aria-hidden />
            </ActionIcon>
          </Group>
        </Group>
      </Stack>
    </Paper>
  );
}

/** Saved conversations: debounced full-text search, rename, delete, per-item export. */
export function HistoryList() {
  const { t } = useTranslation('history');
  const historyEnabled = useSettings((s) => s.historyEnabled);
  const [query, setQuery] = useState('');
  const [debounced] = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const activeQuery = normalizeQuery(debounced);
  const [rows, setRows] = useState<HistoryRow[]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const [deleting, setDeleting] = useState<HistoryRow>();
  // keep the title in the dialog text while it fades out
  const lastDeleting = useRef<HistoryRow | undefined>(undefined);
  if (deleting) lastDeleting.current = deleting;
  const guard = useRef(createLatestGuard());

  useEffect(() => {
    const token = guard.current.next();
    setLoading(true);
    (async () => {
      try {
        const items = await listSessions(activeQuery ? { query: activeQuery } : {});
        const counts = await countSegments(items.map((i) => i.session.id));
        if (!guard.current.isLatest(token)) return;
        setRows(toHistoryRows(items, counts));
        setError(undefined);
      } catch (e) {
        if (guard.current.isLatest(token)) setError(t('loadFailed', { message: e instanceof Error ? e.message : String(e) }));
      } finally {
        if (guard.current.isLatest(token)) setLoading(false);
      }
    })();
    return () => guard.current.cancel();
  }, [activeQuery, reload, t]);

  const rename = async (id: string, title: string) => {
    await renameSession(id, title);
    setRows((list) => list?.map((r) => (r.id === id ? { ...r, session: { ...r.session, title } } : r)));
  };

  const remove = async () => {
    const row = deleting;
    if (!row) return;
    try {
      await deleteSession(row.id);
      setReload((n) => n + 1);
    } catch (e) {
      setError(t('loadFailed', { message: e instanceof Error ? e.message : String(e) }));
    }
    setDeleting(undefined);
  };

  const hasStored = (rows?.length ?? 0) > 0 || activeQuery !== '';

  return (
    <ScreenShell title={t('title')} backTo="/" backLabel={t('backHome')}>
      <Stack gap="md">
        <RecoveryBanner />
        <HistoryOffNotice hasStored={hasStored} />

        <TextInput
          size="lg"
          type="search"
          aria-label={t('search.label')}
          placeholder={t('search.placeholder')}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          leftSection={<IconSearch size={20} aria-hidden />}
          rightSectionWidth={52}
          rightSection={
            query ? (
              <ActionIcon variant="subtle" color="gray" size={44} aria-label={t('search.clear')} onClick={() => setQuery('')}>
                <IconX size={20} aria-hidden />
              </ActionIcon>
            ) : undefined
          }
        />

        {error && (
          <Alert color="red" role="alert" withCloseButton closeButtonLabel={t('dismiss')} onClose={() => setError(undefined)}>
            {error}
          </Alert>
        )}

        <Group gap="xs" mih={24} role="status" aria-live="polite">
          {loading ? (
            <>
              <Loader size="xs" />
              <Text size="sm" c="dimmed">
                {activeQuery ? t('search.searching') : t('loading')}
              </Text>
            </>
          ) : (
            rows &&
            rows.length > 0 && (
              <Text size="sm" c="dimmed">
                {activeQuery ? t('search.results', { count: rows.length }) : t('count', { count: rows.length })}
              </Text>
            )
          )}
        </Group>

        {rows && rows.length > 0 && (
          <ul className="dc-history-list">
            {rows.map((row) => (
              <SessionItem key={row.id} row={row} onRename={rename} onDelete={setDeleting} onError={setError} />
            ))}
          </ul>
        )}

        {rows && rows.length === 0 && !loading && (
          <Stack gap={4} align="center" py="xl" ta="center">
            <Text fw={600}>{activeQuery ? t('search.none', { query: activeQuery }) : t('empty.title')}</Text>
            {!activeQuery && <Text c="dimmed">{historyEnabled ? t('empty.text') : t('empty.textOff')}</Text>}
          </Stack>
        )}
      </Stack>

      <ConfirmDialog
        opened={deleting !== undefined}
        title={t('delete.confirmTitle')}
        confirmLabel={t('delete.title')}
        onConfirm={remove}
        onClose={() => setDeleting(undefined)}
      >
        {t('delete.confirmText', { title: (deleting ?? lastDeleting.current)?.session.title ?? '' })}
      </ConfirmDialog>
    </ScreenShell>
  );
}
