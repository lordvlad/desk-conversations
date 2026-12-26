import { useState } from 'react';
import { Button, Group, Popover, Stack, Text } from '@mantine/core';
import {
  IconAlertTriangleFilled,
  IconArrowLeft,
  IconCircle,
  IconCircleFilled,
  IconLoader2,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconRefresh,
} from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { getEngine } from '@dc/engines';
import { SlotBoundary } from '../../components/transcript';
import { topBarItems } from '../../ext/live';
import { navigate } from '../../ext/router';
import { getActiveSession } from '../../session';
import { useSessionStatus, useSettings, useTranscript } from '../../state/hooks';
import { LevelMeters } from './LevelMeters';
import { formatLatencySeconds, isRunning, liveStatus, type LiveStatus } from './status';

const STATUS_ICON: Record<LiveStatus, typeof IconCircle> = {
  idle: IconCircle,
  starting: IconLoader2,
  live: IconCircleFilled,
  reconnecting: IconRefresh,
  paused: IconPlayerPauseFilled,
  stopping: IconLoader2,
  error: IconAlertTriangleFilled,
};

/** Engine status: dot/icon + text (state is never conveyed by colour alone) + engine name + latency. */
function StatusReadout() {
  const { t, i18n } = useTranslation('live');
  const status = useSessionStatus(liveStatus);
  const engineId = useSessionStatus((s) => s.engineId);
  const latencyMs = useSessionStatus((s) => s.latencyMs);
  const engineName = engineId ? (getEngine(engineId)?.label ?? engineId) : undefined;
  const latency = formatLatencySeconds(latencyMs, i18n.language);
  const Icon = STATUS_ICON[status];
  return (
    <div className="dc-status">
      <div className="dc-status-main" role="status" aria-label={t('top.statusLabel')}>
        <span className="dc-status-dot" data-state={status} aria-hidden="true">
          <Icon size={status === 'live' ? 14 : 18} stroke={2.5} />
        </span>
        <span className="dc-status-text">
          <span className="dc-status-state">{t(`state.${status}`)}</span>
          {engineName ? <span className="dc-status-engine">{engineName}</span> : null}
        </span>
      </div>
      {latency ? (
        <span className="dc-status-latency" aria-label={t('top.latencyAria', { value: latency })}>
          {t('top.latency', { value: latency })}
        </span>
      ) : null}
    </div>
  );
}

/** Back (no session) or Stop (with a confirm popover when something was transcribed). */
function StopButton() {
  const { t } = useTranslation('live');
  const { t: tc } = useTranslation('common');
  const running = useSessionStatus((s) => s.phase !== 'idle' && s.phase !== 'error');
  const hasSegments = useTranscript((s) => s.timeline.length > 0);
  const historyEnabled = useSettings((s) => s.historyEnabled);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const stop = async () => {
    setBusy(true);
    try {
      await getActiveSession()?.stop();
    } finally {
      setBusy(false);
      setConfirm(false);
      navigate('/');
    }
  };
  const onClick = () => {
    if (!running) navigate('/');
    else if (hasSegments) setConfirm(true);
    else void stop();
  };

  return (
    <Popover opened={confirm} onChange={setConfirm} position="bottom-start" withArrow trapFocus returnFocus width={300}>
      <Popover.Target>
        <Button
          variant={running ? 'light' : 'subtle'}
          color={running ? 'red' : undefined}
          mih={44}
          px="sm"
          loading={busy && !confirm}
          leftSection={running ? <IconPlayerStopFilled size={18} aria-hidden="true" /> : <IconArrowLeft size={20} aria-hidden="true" />}
          aria-label={running ? t('top.stopAria') : t('top.backAria')}
          aria-haspopup={running && hasSegments ? 'dialog' : undefined}
          onClick={onClick}
        >
          <span className="dc-btn-text">{running ? t('top.stop') : t('top.back')}</span>
        </Button>
      </Popover.Target>
      <Popover.Dropdown role="alertdialog" aria-labelledby="dc-stop-title">
        <Stack gap="sm">
          <Text id="dc-stop-title" fw={700}>
            {t('stop.title')}
          </Text>
          <Text size="sm">{historyEnabled ? t('stop.bodySaved') : t('stop.bodyDiscarded')}</Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" mih={44} onClick={() => setConfirm(false)} data-autofocus>
              {tc('cancel')}
            </Button>
            <Button color="red" mih={44} loading={busy} onClick={() => void stop()}>
              {t('stop.confirm')}
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function PauseButton() {
  const { t } = useTranslation('live');
  const phase = useSessionStatus((s) => s.phase);
  const [busy, setBusy] = useState(false);
  if (!isRunning(phase)) return null;
  const paused = phase === 'paused';
  const toggle = async () => {
    const session = getActiveSession();
    if (!session) return;
    setBusy(true);
    try {
      await (paused ? session.resume() : session.pause());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant={paused ? 'filled' : 'default'}
      mih={44}
      px="sm"
      loading={busy}
      leftSection={paused ? <IconPlayerPlayFilled size={18} aria-hidden="true" /> : <IconPlayerPauseFilled size={18} aria-hidden="true" />}
      aria-label={paused ? t('top.resumeAria') : t('top.pauseAria')}
      onClick={() => void toggle()}
    >
      <span className="dc-btn-text">{paused ? t('top.resume') : t('top.pause')}</span>
    </Button>
  );
}

export function TopBar() {
  const items = topBarItems.useItems();
  return (
    <header className="dc-live-top">
      <StopButton />
      <StatusReadout />
      <div className="dc-live-top-spacer" />
      <LevelMeters />
      <PauseButton />
      {items.map((item) => (
        <SlotBoundary key={item.id} id={item.id}>
          <item.component />
        </SlotBoundary>
      ))}
    </header>
  );
}
