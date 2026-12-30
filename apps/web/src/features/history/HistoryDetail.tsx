import { ActionIcon, Alert, Anchor, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { IconPencil, IconTrash } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getEngine } from '@dc/engines';
import {
  createTranscriptStore,
  deleteSession,
  getSessionBundle,
  renameSession,
  type SessionBundle,
} from '@dc/store';
import { TranscriptStoreProvider, TranscriptView } from '../../components/transcript';
import { navigate } from '../../ext';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { ExportMenu } from '../../lib/ExportMenu';
import { useSessionCostLabel } from '../../lib/sessionCost';
import { formatDateTime, formatDuration, sessionDurationMs } from '../../lib/format';
import { speechLanguageLabel } from '../../lib/languages';
import { ScreenShell } from '../../lib/ScreenShell';
import { useSettings } from '../../state/hooks';
import { TitleEditor } from './TitleEditor';
import './history.css';

type Loaded =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | { status: 'ready'; bundle: SessionBundle };

/** One stored conversation: header with metadata/export/rename/delete and the read-only transcript. */
export function HistoryDetail({ id }: { id: string }) {
  const { t, i18n } = useTranslation('history');
  // `big` shows only the last lines, which makes no sense for reading a stored conversation
  const configuredMode = useSettings((s) => s.appearance.displayMode);
  const mode = configuredMode === 'big' ? 'bubbles' : configuredMode;
  const store = useMemo(() => createTranscriptStore(), [id]);
  const [state, setState] = useState<Loaded>({ status: 'loading' });
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    setEditing(false);
    getSessionBundle(id)
      .then((bundle) => {
        if (cancelled) return;
        if (!bundle) return setState({ status: 'missing' });
        store.getState().apply({
          op: 'snapshot',
          session: bundle.session,
          // stored captions are finished text, even when the app died before a segment was finalized
          segments: bundle.segments.map((s) => (s.final ? s : { ...s, final: true })),
          soundEvents: bundle.soundEvents,
          participants: bundle.participants,
          sources: bundle.sources,
        });
        setState({ status: 'ready', bundle });
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [id, store]);

  const bundle = state.status === 'ready' ? state.bundle : undefined;

  const rename = async (title: string) => {
    await renameSession(id, title);
    setState((s) => (s.status === 'ready' ? { status: 'ready', bundle: { ...s.bundle, session: { ...s.bundle.session, title } } } : s));
    setEditing(false);
  };

  const remove = async () => {
    try {
      await deleteSession(id);
      navigate('/history', { replace: true });
    } catch (e) {
      setConfirmDelete(false);
      setError(t('loadFailed', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  const actions = bundle && (
    <>
      <ExportMenu
        variant="icon"
        subject={bundle.session.title}
        getBundle={() => getSessionBundle(id)}
        onError={setError}
      />
      <ActionIcon
        variant="default"
        size={44}
        radius="md"
        aria-label={t('delete.aria', { title: bundle.session.title })}
        title={t('delete.title')}
        onClick={() => setConfirmDelete(true)}
      >
        <IconTrash size={20} aria-hidden />
      </ActionIcon>
    </>
  );

  const session = bundle?.session;
  const cost = useSessionCostLabel(session ?? {});
  const duration = session ? sessionDurationMs(session) : undefined;
  const meta = session
    ? [
        formatDateTime(session.startedAt, i18n.language),
        duration !== undefined ? formatDuration(duration, i18n.language) : undefined,
      ].filter(Boolean)
    : [];
  const details = session
    ? [
        getEngine(session.engineId)?.label ?? session.engineId,
        speechLanguageLabel(session.language),
        t('item.participants', { count: bundle.participants.length }),
        t('item.segments', { count: bundle.segments.filter((s) => s.text.trim()).length }),
        cost,
      ].filter(Boolean)
    : [];

  return (
    <ScreenShell title={t('title')} backTo="/history" backLabel={t('backList')} actions={actions} size="md" fill>
      {state.status === 'loading' && <Loader size="md" aria-label={t('loading')} m="xl" mx="auto" />}

      {state.status === 'missing' && (
        <Alert color="yellow" title={t('detail.missing')}>
          <Anchor href="#/history">{t('backList')}</Anchor>
        </Alert>
      )}

      {state.status === 'error' && (
        <Alert color="red" role="alert" title={t('loadFailed', { message: state.message })}>
          <Anchor href="#/history">{t('backList')}</Anchor>
        </Alert>
      )}

      {session && (
        <Stack gap="sm" style={{ flex: '1 1 auto', minHeight: 0 }}>
          {error && (
            <Alert color="red" role="alert" withCloseButton closeButtonLabel={t('dismiss')} onClose={() => setError(undefined)}>
              {error}
            </Alert>
          )}
          <div>
            {editing ? (
              <TitleEditor title={session.title} onSave={rename} onCancel={() => setEditing(false)} />
            ) : (
              <Group gap="xs" wrap="nowrap" align="flex-start">
                <Title order={2} size="h3" flex={1} style={{ overflowWrap: 'anywhere' }}>
                  {session.title}
                </Title>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={44}
                  radius="md"
                  aria-label={t('rename.aria', { title: session.title })}
                  title={t('rename.title')}
                  onClick={() => setEditing(true)}
                >
                  <IconPencil size={20} aria-hidden />
                </ActionIcon>
              </Group>
            )}
            <Text size="sm" c="dimmed">
              {meta.join(' · ')}
            </Text>
            <Text size="sm" c="dimmed">
              {details.join(' · ')}
            </Text>
          </div>

          {bundle.segments.length === 0 ? (
            <Text c="dimmed" py="lg" ta="center">
              {t('detail.empty')}
            </Text>
          ) : (
            <div className="dc-history-transcript">
              <TranscriptStoreProvider store={store}>
                <TranscriptView interactive={false} autoScroll={false} mode={mode} sessionLanguage={session.language} />
              </TranscriptStoreProvider>
            </div>
          )}
        </Stack>
      )}

      <ConfirmDialog
        opened={confirmDelete}
        title={t('delete.confirmTitle')}
        confirmLabel={t('delete.title')}
        onConfirm={remove}
        onClose={() => setConfirmDelete(false)}
      >
        {t('delete.confirmText', { title: session?.title ?? '' })}
      </ConfirmDialog>
    </ScreenShell>
  );
}
