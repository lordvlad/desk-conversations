import { ActionIcon, Alert, Button, Group, Loader, Modal, Stack, Text, Title } from '@mantine/core';
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconCircleCheck,
  IconDoorExit,
  IconEar,
  IconInfoCircle,
  IconMicrophone,
  IconMicrophoneOff,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { transcriptStore, selectSegments, type SessionBundle } from '@dc/store';
import { GuestClient, type GuestState, type JoinParams } from '@dc/rtc';
import { SlotBoundary, TranscriptView } from '../../components/transcript';
import { ExportMenu } from '../../lib/ExportMenu';
import { banners, overlays } from '../../ext/live';
import { guestHooks } from '../../ext/guests';
import { AppearancePanel } from '../live/AppearancePanel';
import { useWakeLock } from '../live/hooks';
import { guestTransports } from './guestTransports';
import './guests.css';

export type GuestProfile = { name: string; color: string; listenerOnly: boolean };

const ID_KEY = (room: string) => `dc.guest.id.${room}`;

/** Stable per-room identity (survives reloads of this tab) so a rejoin is recognised by the host. */
function guestIdFor(room: string): string {
  try {
    const known = sessionStorage.getItem(ID_KEY(room));
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known;
    const id = crypto.randomUUID().replace(/-/g, '');
    sessionStorage.setItem(ID_KEY(room), id);
    return id;
  } catch {
    return crypto.randomUUID().replace(/-/g, '');
  }
}

function buildBundle(info: GuestState['info']): SessionBundle {
  const s = transcriptStore.getState();
  return {
    session:
      s.session ?? {
        id: 'guest-copy',
        title: info?.title ?? '',
        startedAt: Date.now(),
        language: info?.language ?? 'en-US',
        engineId: '',
        engineConfigRef: '',
        presetId: '',
        participantIds: [],
      },
    participants: s.participantOrder.flatMap((id) => (s.participants[id] ? [s.participants[id]] : [])),
    sources: Object.values(s.sources),
    segments: [...selectSegments(s)].sort((a, b) => a.t0 - b.t0),
    soundEvents: Object.values(s.soundEvents).sort((a, b) => a.t0 - b.t0),
  };
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="dc-guestpage-paused" role="status">
      {children}
    </div>
  );
}

function StatusText({ state }: { state: GuestState }) {
  const { t } = useTranslation('guests');
  const base = t(`state.${state.phase}`, { n: state.attempt });
  const via = state.phase === 'live' && state.transport ? ` · ${t('state.via', { transport: t(`transport.${state.transport}`) })}` : '';
  return (
    <Group gap={8} wrap="nowrap" role="status" aria-live="polite" miw={0}>
      {state.phase === 'live' ? (
        <IconCircleCheck size={18} aria-hidden />
      ) : state.phase === 'failed' || state.phase === 'denied' || state.phase === 'kicked' || state.phase === 'ended' ? (
        <IconAlertTriangle size={18} aria-hidden />
      ) : (
        <Loader size={16} />
      )}
      <Text fw={600} lineClamp={1}>
        {base}
        {via}
      </Text>
    </Group>
  );
}

/** The read-only guest transcript with connection state, mic control and the end-of-session "Save copy" choice. */
export function GuestScreen({ params, profile, mic }: { params: JoinParams; profile: GuestProfile; mic?: MediaStream }) {
  const { t } = useTranslation('guests');
  const { t: tc } = useTranslation('common');
  const client = useMemo(
    () =>
      new GuestClient({
        guestId: guestIdFor(params.roomId),
        profile,
        mic,
        transcript: transcriptStore,
        createTransports: () => guestTransports(params),
      }),
    // the guest page is created once per join
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const state = useStore(client.store, (s) => s);
  const hasText = useStore(transcriptStore, (s) => s.timeline.length > 0);
  const bannerItems = banners.useItems();
  const overlayItems = overlays.useItems();
  const hookItems = guestHooks.useItems();
  const [leaving, setLeaving] = useState(false);
  const [appearance, setAppearance] = useState(false);
  const [notice, setNotice] = useState(true);
  const [saveError, setSaveError] = useState<string>();

  useEffect(() => {
    transcriptStore.getState().clear();
    client.start();
    const cleanups = hookItems.flatMap((h) => {
      const c = h.onJoin?.({ client, transcript: transcriptStore });
      return c ? [c] : [];
    });
    return () => {
      for (const c of cleanups) c();
      client.leave();
    };
    // hooks registered later (lazy features) are not retro-fitted: they run for the next join
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const over = state.phase === 'ended' || state.phase === 'denied' || state.phase === 'kicked';
  useWakeLock(!over);

  const micButton =
    state.mic === 'listener' || state.mic === 'rejected' ? (
      <Group gap={6} wrap="nowrap" c="dimmed">
        <IconEar size={20} aria-hidden />
        <Text size="sm">{t('view.listening')}</Text>
      </Group>
    ) : (
      <Button
        variant={state.mic === 'muted' ? 'filled' : 'default'}
        color={state.mic === 'muted' ? 'red' : undefined}
        mih={44}
        leftSection={state.mic === 'muted' ? <IconMicrophoneOff size={20} aria-hidden /> : <IconMicrophone size={20} aria-hidden />}
        aria-pressed={state.mic === 'muted'}
        onClick={() => client.setMuted(state.mic !== 'muted')}
      >
        {state.mic === 'muted' ? t('view.unmute') : t('view.mute')}
      </Button>
    );

  if (state.phase === 'denied' || state.phase === 'kicked') {
    return (
      <div className="dc-guestpage">
        <Centered>
          <Title order={2} size="h3">
            {t(`state.${state.phase}`)}
          </Title>
          <Button component="a" href="#/" variant="default" mih={44} mt="md">
            {t('ended.close')}
          </Button>
        </Centered>
      </div>
    );
  }

  return (
    <div className="dc-guestpage">
      <header className="dc-guestpage-top">
        <Button variant="light" color="red" mih={44} leftSection={<IconDoorExit size={18} aria-hidden />} onClick={() => setLeaving(true)} disabled={state.phase === 'ended'}>
          {t('view.leave')}
        </Button>
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <StatusText state={state} />
        </div>
        {state.phase !== 'ended' && micButton}
        <ActionIcon variant="default" size={44} radius="md" aria-label={t('view.appearance')} aria-haspopup="dialog" onClick={() => setAppearance(true)}>
          <IconAdjustmentsHorizontal size={22} aria-hidden />
        </ActionIcon>
      </header>

      <div>
        {state.mic === 'rejected' && state.micRejected && (
          <div className="dc-banner" data-tone="warning" role="status">
            <span className="dc-banner-icon" aria-hidden="true">
              <IconAlertTriangle size={22} />
            </span>
            <div className="dc-banner-body">{t(`view.micRejected.${state.micRejected}`)}</div>
          </div>
        )}
        {state.phase === 'live' && state.info && notice && (
          <div className="dc-banner" data-tone="info" role="status">
            <span className="dc-banner-icon" aria-hidden="true">
              <IconInfoCircle size={22} />
            </span>
            <div className="dc-banner-body">{state.info.historyEnabled ? t('view.saved') : t('view.notSaved')}</div>
            <Button size="sm" variant="default" mih={44} onClick={() => setNotice(false)}>
              {tc('done')}
            </Button>
          </div>
        )}
        {bannerItems.map((item) => (
          <SlotBoundary key={item.id} id={item.id}>
            <item.component />
          </SlotBoundary>
        ))}
      </div>

      <main className="dc-guestpage-main">
        <TranscriptView interactive={false} emptyState={<Text c="dimmed">{t('view.empty')}</Text>} {...(state.info?.language ? { sessionLanguage: state.info.language } : {})} />
        {state.sharing === 'nothing' && state.phase !== 'failed' && state.phase !== 'ended' && (
          <Centered>
            <Title order={2} size="h3">
              {t('view.paused')}
            </Title>
            <Text c="dimmed">{t('view.pausedHint')}</Text>
          </Centered>
        )}
        {state.phase === 'failed' && (
          <Centered>
            <IconAlertTriangle size={40} aria-hidden />
            <Title order={2} size="h3">
              {t('state.failed')}
            </Title>
            <Text maw={420}>{state.failure === 'timeout' ? t('state.timeoutHint') : t('state.failedHint')}</Text>
            <Button mih={48} mt="sm" onClick={() => client.retry()}>
              {t('state.retry')}
            </Button>
          </Centered>
        )}
      </main>

      <div className="dc-guestpage-overlays">
        {overlayItems.map((item) => (
          <SlotBoundary key={item.id} id={item.id}>
            <item.component />
          </SlotBoundary>
        ))}
      </div>

      <AppearancePanel opened={appearance} onClose={() => setAppearance(false)} />

      <Modal opened={leaving} onClose={() => setLeaving(false)} title={t('view.leaveTitle')} centered>
        <Stack gap="md">
          <Text>{t('view.leaveBody')}</Text>
          <Group justify="flex-end">
            <Button variant="default" mih={44} onClick={() => setLeaving(false)}>
              {t('view.cancel')}
            </Button>
            <Button
              color="red"
              mih={44}
              onClick={() => {
                client.leave();
                transcriptStore.getState().clear();
                window.location.hash = '';
              }}
            >
              {t('view.leaveConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={state.phase === 'ended'} onClose={() => undefined} withCloseButton={false} closeOnClickOutside={false} closeOnEscape={false} centered title={t('ended.title')}>
        <Stack gap="md">
          <Text>{t('ended.body')}</Text>
          {saveError && (
            <Alert color="red" role="alert">
              {saveError}
            </Alert>
          )}
          <Group justify="flex-end">
            {hasText ? (
              <ExportMenu
                subject={state.info?.title ?? t('title')}
                getBundle={() => buildBundle(state.info)}
                onError={(m) => setSaveError(t('ended.saveFailed', { message: m }))}
              />
            ) : (
              <Text size="sm" c="dimmed">
                {t('ended.noCopy')}
              </Text>
            )}
            <Button
              mih={44}
              onClick={() => {
                transcriptStore.getState().clear();
                window.location.hash = '';
              }}
            >
              {t('ended.close')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </div>
  );
}
