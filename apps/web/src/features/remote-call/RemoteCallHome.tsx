import { useState } from 'react';
import { Alert, Button, Modal, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconDeviceLaptop } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { settingsStore } from '@dc/store';
import { navigate } from '../../ext';
import { defaultSpeechLanguage } from '../../i18n';
import { captureErrorMessage } from '../../lib/captureError';
import { defaultSessionTitle } from '../../lib/format';
import { whenRosterLoaded } from '../../lib/rosterReady';
import { CaptionSession } from '../../session';
import { useSessionStatus } from '../../state/hooks';
import { REMOTE_PARTICIPANT_ID, attachRemoteAudio, remotePreflight, requestRemoteAudio } from './controller';
import { remoteStore, setRemoteState } from './remoteStore';
import { ShareInstructions, UnsupportedGuidance } from './RemoteCallUi';
import { currentRemoteCallSupport } from './support';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/**
 * Home action "Remote call": the other side's tab/system audio becomes source "Remote", the microphone "Room"; two engine
 * sessions. The picker is opened FIRST, straight from the click (browsers only allow `getDisplayMedia` inside a user
 * gesture, and the microphone prompt that follows can easily outlast it).
 */
export function RemoteCallHome() {
  const { t, i18n } = useTranslation('remote');
  const tr = t as unknown as Tr;
  const { t: te } = useTranslation('errors');
  const { t: th } = useTranslation('home');
  const phase = useSessionStatus((s) => s.phase);
  const remote = useStore(remoteStore, (s) => s);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const support = currentRemoteCallSupport();
  const running = phase === 'live' || phase === 'paused' || phase === 'starting';
  if (running) return null;

  const engineId = settingsStore.getState().engineId;
  const problem = support.supported ? remotePreflight(engineId, 1) : undefined;

  const start = async () => {
    setOpen(false);
    setError(undefined);
    setBusy(true);
    try {
      const handle = await requestRemoteAudio();
      if (!handle) return;
      try {
        const roster = await whenRosterLoaded();
        const s = settingsStore.getState();
        // the remote participant is attached to the Remote source only; the room mic's default speaker is someone else
        const participants = roster.filter((p) => p.id !== REMOTE_PARTICIPANT_ID);
        const session = await CaptionSession.start({
          engineId: s.engineId,
          language: s.speechLanguage ?? defaultSpeechLanguage(),
          title: defaultSessionTitle((date) => th('defaultTitle', { date }), Date.now(), i18n.language),
          participants,
          presetId: s.activePresetId ?? 'default',
          micLabel: t('label.room'),
        });
        const ok = await attachRemoteAudio(session, handle);
        navigate('/live');
        if (!ok) return; // the live view shows the reason in its banner; the room microphone keeps captioning
      } catch (e) {
        await handle.stop().catch(() => undefined);
        setRemoteState({ state: 'idle' });
        const err = e as { code?: string; scope?: 'audio' | 'engine'; message?: string };
        setError(captureErrorMessage(te, { code: err.code, scope: err.scope, message: err.message ?? String(e) }));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="xs">
      <Button
        variant="default"
        size="md"
        mih={56}
        fullWidth
        loading={busy || remote.state === 'requesting'}
        leftSection={<IconDeviceLaptop size={24} aria-hidden="true" />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t('home.button')}
      </Button>
      <Text ta="center" size="sm" c="dimmed">
        {support.supported ? t('home.hint') : t('home.unsupportedHint')}
      </Text>
      {error ? (
        <Alert color="red" icon={<IconAlertTriangle aria-hidden="true" />} title={th('startFailed')} withCloseButton onClose={() => setError(undefined)}>
          {error}
        </Alert>
      ) : null}
      {remote.state === 'error' && !busy ? (
        <Alert color="yellow" icon={<IconAlertTriangle aria-hidden="true" />} withCloseButton onClose={() => setRemoteState({ state: 'idle' })}>
          {tr(`error.${remote.code}`, { message: remote.message ?? '' })}
        </Alert>
      ) : null}
      <Modal opened={open} onClose={() => setOpen(false)} title={t('dialog.title')} centered>
        <Stack gap="md">
          <Text size="sm">{t('dialog.intro')}</Text>
          {!support.supported ? (
            <UnsupportedGuidance reason={support.reason} />
          ) : problem ? (
            <Alert color="yellow" icon={<IconAlertTriangle aria-hidden="true" />}>
              {tr(`error.${problem}`)}
            </Alert>
          ) : (
            <>
              <ShareInstructions systemAudio={support.systemAudio} />
              <Button mih={44} onClick={() => void start()}>
                {t('dialog.startCall')}
              </Button>
            </>
          )}
        </Stack>
      </Modal>
    </Stack>
  );
}
