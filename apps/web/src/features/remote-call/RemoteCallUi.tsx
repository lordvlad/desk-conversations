import { useState } from 'react';
import { Alert, Button, List, Modal, Stack, Text } from '@mantine/core';
import { IconDeviceLaptop, IconHeadphones, IconPlugConnectedX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { LiveBanner } from '../live/LiveBanner';
import { getActiveSession } from '../../session';
import { useSessionStatus } from '../../state/hooks';
import { shareRemoteAudio, stopRemoteAudio } from './controller';
import { remoteStore } from './remoteStore';
import { currentRemoteCallSupport, type RemoteCallUnsupportedReason } from './support';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Explains what to do on a browser/device that cannot capture another app's audio. */
export function UnsupportedGuidance({ reason }: { reason: RemoteCallUnsupportedReason }) {
  const { t } = useTranslation('remote');
  const tr = t as unknown as Tr;
  return (
    <Stack gap="xs">
      <Text size="sm">{tr(`unsupported.${reason}.why`)}</Text>
      <Text size="sm" fw={600}>
        {tr(`unsupported.${reason}.what`)}
      </Text>
      <Text size="sm" c="dimmed">
        {t('unsupported.fallback')}
      </Text>
    </Stack>
  );
}

/** Steps shown before the browser's own picker opens. */
export function ShareInstructions({ systemAudio }: { systemAudio: boolean }) {
  const { t } = useTranslation('remote');
  return (
    <Stack gap="sm">
      <List type="ordered" size="sm" spacing={6}>
        <List.Item>{t('howto.pick')}</List.Item>
        <List.Item>{systemAudio ? t('howto.audioSystem') : t('howto.audioTab')}</List.Item>
        <List.Item>{t('howto.share')}</List.Item>
      </List>
      <Alert variant="light" color="blue" icon={<IconHeadphones aria-hidden="true" />}>
        {t('howto.headphones')}
      </Alert>
    </Stack>
  );
}

/** Live-view bottom-bar button: add / stop the "Remote" source of the running session. */
export function RemoteCallButton() {
  const { t } = useTranslation('remote');
  const state = useStore(remoteStore, (s) => s);
  const phase = useSessionStatus((s) => s.phase);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const support = currentRemoteCallSupport();
  if (phase !== 'live' && phase !== 'paused') return null;
  const live = state.state === 'live';

  const start = async () => {
    const session = getActiveSession();
    if (!session) return;
    setBusy(true);
    try {
      // the click handler → getDisplayMedia must stay inside the user gesture: close the dialog first, then ask
      setOpen(false);
      await shareRemoteAudio(session);
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    const session = getActiveSession();
    if (session) await stopRemoteAudio(session);
  };

  return (
    <>
      <Button
        variant={live ? 'light' : 'subtle'}
        color={live ? 'green' : undefined}
        mih={48}
        loading={busy || state.state === 'requesting'}
        leftSection={live ? <IconPlugConnectedX size={22} aria-hidden="true" /> : <IconDeviceLaptop size={22} aria-hidden="true" />}
        aria-haspopup={live ? undefined : 'dialog'}
        onClick={() => (live ? void stop() : setOpen(true))}
      >
        {live ? t('button.stop') : t('button.add')}
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={t('dialog.title')} centered>
        <Stack gap="md">
          <Text size="sm">{t('dialog.intro')}</Text>
          {support.supported ? (
            <>
              <ShareInstructions systemAudio={support.systemAudio} />
              <Button mih={44} onClick={() => void start()}>
                {t('dialog.start')}
              </Button>
            </>
          ) : (
            <UnsupportedGuidance reason={support.reason} />
          )}
        </Stack>
      </Modal>
    </>
  );
}

/** Banner for "sharing ended" and for failures (wrong share, engine limits). */
export function RemoteBanner() {
  const { t } = useTranslation('remote');
  const tr = t as unknown as Tr;
  const state = useStore(remoteStore, (s) => s);
  const phase = useSessionStatus((s) => s.phase);
  const [busy, setBusy] = useState(false);
  if (phase === 'idle' || (state.state !== 'ended' && state.state !== 'error')) return null;

  const again = async () => {
    const session = getActiveSession();
    if (!session) return;
    setBusy(true);
    try {
      await shareRemoteAudio(session);
    } finally {
      setBusy(false);
    }
  };
  const dismiss = () => remoteStore.setState({ state: 'idle' }, true);
  const canRetry = state.state === 'ended' || (state.state === 'error' && (state.code === 'noAudio' || state.code === 'unknown'));

  return (
    <LiveBanner
      tone={state.state === 'ended' ? 'info' : 'warning'}
      title={state.state === 'ended' ? t('banner.endedTitle') : t('banner.errorTitle')}
      action={canRetry ? { label: busy ? t('banner.waiting') : t('banner.again'), onClick: () => void again() } : undefined}
      onDismiss={dismiss}
    >
      {state.state === 'ended'
        ? t('banner.ended')
        : tr(`error.${state.code}`, { message: state.message ?? '' })}
    </LiveBanner>
  );
}
