import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { IconPhoneCall, IconPhoneOff } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getActiveSession } from '../../../session/captionSession';
import { useSessionStatus } from '../../../state/hooks';
import { createPlaybackSource } from '../../native-android/nativePcmSource';
import { PlaybackCapture } from '../../native-android/plugins/playbackCapture';
import { classifyPlaybackSources, startPlaybackCapture, stopPlaybackCapture, type PlaybackFailure } from '../playbackController';
import { errorMessage } from '../native';
import '../native-android-ui.css';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type Dialog = { kind: 'confirm' } | { kind: 'error'; reason: PlaybackFailure | 'ended' | 'endedPlain'; message?: string };

/** Bottom-bar toggle that adds the phone's playback audio (calls in other apps, videos) as a second caption source. */
export function PlaybackCaptureButton() {
  const { t } = useTranslation('android');
  const tr = t as unknown as Tr;
  const phase = useSessionStatus((s) => s.phase);
  const sources = useSessionStatus((s) => s.sources);
  const [supported, setSupported] = useState(false);
  const [starting, setStarting] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();

  const { active, ended } = useMemo(() => classifyPlaybackSources(sources), [sources]);
  const endedKey = ended.join(',');

  useEffect(() => {
    let alive = true;
    PlaybackCapture.isSupported()
      .then((r) => alive && setSupported(r.supported))
      .catch(() => alive && setSupported(false));
    return () => {
      alive = false;
    };
  }, []);

  // sources that ended (revoked projection, engine error) must be removed or they keep counting against the engine's source limit
  useEffect(() => {
    if (!endedKey) return;
    const session = getActiveSession();
    for (const id of endedKey.split(',')) void session?.removeSource(id).catch(() => undefined);
  }, [endedKey]);

  useEffect(() => {
    let alive = true;
    let handle: { remove(): Promise<void> } | undefined;
    void PlaybackCapture.addListener('ended', (e) => {
      if (e.reason === 'stopped') return;
      setDialog(e.message ? { kind: 'error', reason: 'ended', message: e.message } : { kind: 'error', reason: 'endedPlain' });
    }).then((h) => {
      if (alive) handle = h;
      else void h.remove();
    });
    return () => {
      alive = false;
      void handle?.remove();
    };
  }, []);

  const visible = supported && (phase === 'live' || (phase === 'paused' && active !== undefined));
  if (!visible) return null;

  const begin = async () => {
    setDialog(undefined);
    setStarting(true);
    try {
      const result = await startPlaybackCapture({
        isSupported: () => PlaybackCapture.isSupported(),
        requestProjection: () => PlaybackCapture.requestProjection(),
        createSource: () => createPlaybackSource({ requestProjection: false, label: t('playback.sourceLabel') }),
        getSession: getActiveSession,
        label: t('playback.sourceLabel'),
      });
      if (!result.ok) setDialog({ kind: 'error', reason: result.reason, ...(result.message ? { message: result.message } : {}) });
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (active === undefined) return;
    try {
      await stopPlaybackCapture(getActiveSession(), active);
    } catch (e) {
      setDialog({ kind: 'error', reason: 'failed', message: errorMessage(e) });
    }
  };

  const isActive = active !== undefined;
  const descId = 'dc-android-playback-desc';
  const showLimits = dialog?.kind === 'error' && dialog.reason !== 'tooManySources' && dialog.reason !== 'noSession' && dialog.reason !== 'unsupported';

  return (
    <>
      <Button
        variant={isActive ? 'filled' : 'subtle'}
        mih={48}
        leftSection={isActive ? <IconPhoneOff size={22} aria-hidden /> : <IconPhoneCall size={22} aria-hidden />}
        aria-pressed={isActive}
        aria-describedby={descId}
        loading={starting}
        disabled={phase === 'paused' && !isActive}
        onClick={() => (isActive ? void stop() : setDialog({ kind: 'confirm' }))}
      >
        {t('playback.button')}
      </Button>
      <span id={descId} className="dc-sr-only">
        {isActive ? t('playback.descriptionActive') : t('playback.description')}
      </span>

      <Modal
        opened={dialog !== undefined}
        onClose={() => setDialog(undefined)}
        title={dialog?.kind === 'confirm' ? t('playback.dialog.title') : t('playback.button')}
        centered
        size="sm"
        trapFocus
        returnFocus
      >
        {dialog?.kind === 'confirm' && (
          <Stack gap="sm">
            <Text size="sm">{t('playback.dialog.text')}</Text>
            <Text size="sm" c="dimmed">
              {t('playback.dialog.limits')}
            </Text>
            <Group justify="flex-end" mt="sm" gap="sm">
              <Button variant="default" size="md" mih={44} data-autofocus onClick={() => setDialog(undefined)}>
                {t('playback.dialog.cancel')}
              </Button>
              <Button size="md" mih={44} onClick={() => void begin()}>
                {t('playback.dialog.confirm')}
              </Button>
            </Group>
          </Stack>
        )}
        {dialog?.kind === 'error' && (
          <Stack gap="sm" role="alert">
            <Text size="sm">{tr(`playback.errors.${dialog.reason}`, { message: dialog.message ?? '' })}</Text>
            {showLimits && (
              <Text size="sm" c="dimmed">
                {t('playback.limitsHint')}
              </Text>
            )}
            <Group justify="flex-end" mt="sm">
              <Button size="md" mih={44} data-autofocus onClick={() => setDialog(undefined)}>
                {t('playback.dismiss')}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
