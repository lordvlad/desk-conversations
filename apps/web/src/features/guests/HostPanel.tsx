import { ActionIcon, Alert, Badge, Button, Drawer, Group, Loader, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconCopy, IconMicrophone, IconMicrophoneOff, IconShare, IconUserCheck, IconUserX, IconEar } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv } from '@dc/core';
import { SHARING_MODES, type GuestRecord, type SharingMode, type TransportKind, type TransportStatus } from '@dc/rtc';
import { getActiveSession } from '../../session';
import { useSessionStatus, useSettings } from '../../state/hooks';
import { CrosstalkPanel } from './CrosstalkPanel';
import { Qr } from './Qr';
import { guestsManager, retryRoom, setPanelOpen, setSharing } from './hostManager';
import { engineCostLine } from './cost';
import { useHostRoom, useManager } from './useHostRoom';

const TRANSPORT_ORDER: TransportKind[] = ['nostr', 'torrent', 'relay'];

function TransportBadges({ transports }: { transports: Partial<Record<TransportKind, TransportStatus>> }) {
  const { t } = useTranslation('guests');
  const items = TRANSPORT_ORDER.flatMap((k) => (transports[k] ? [transports[k]!] : []));
  if (items.length === 0) return null;
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>
        {t('signaling.title')}
      </Text>
      <Group gap="xs">
        {items.map((s) => (
          <Badge
            key={s.kind}
            variant={s.state === 'ready' ? 'light' : 'outline'}
            color={s.state === 'ready' ? 'green' : s.state === 'failed' ? 'red' : 'gray'}
            size="lg"
            leftSection={s.state === 'ready' ? <IconCheck size={14} aria-hidden /> : s.state === 'failed' ? <IconAlertTriangle size={14} aria-hidden /> : <Loader size={12} />}
            title={s.error}
          >
            {t(`signaling.${s.kind}`)}: {t(`signaling.${s.state === 'idle' ? 'connecting' : s.state}`)}
          </Badge>
        ))}
      </Group>
    </Stack>
  );
}

function GuestRow({ g }: { g: GuestRecord }) {
  const { t } = useTranslation('guests');
  const room = guestsManager.getState().room;
  const micIcon = g.listenerOnly ? <IconEar size={16} aria-hidden /> : g.muted ? <IconMicrophoneOff size={16} aria-hidden /> : <IconMicrophone size={16} aria-hidden />;
  const micText = g.listenerOnly ? t('list.mic.listener') : g.muted ? t('list.mic.muted') : t('list.mic.mic');
  const color = g.color.startsWith('palette:') ? undefined : g.color;
  return (
    <div className="dc-guest-row" data-status={g.status}>
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <Group gap="sm" wrap="nowrap" miw={0} align="flex-start">
          <span className="dc-guest-dot" style={{ background: color ?? 'var(--dc-fg)' }} aria-hidden="true" />
          <Stack gap={2} miw={0}>
            <Text fw={700} lineClamp={1}>
              {g.name}
            </Text>
            <Group gap={6} wrap="wrap">
              <Badge size="sm" variant="light" color={g.status === 'connected' ? 'green' : g.status === 'pending' ? 'yellow' : 'gray'}>
                {t(`list.status.${g.status}`)}
              </Badge>
              {g.status === 'connected' && (
                <Badge size="sm" variant="outline" color="gray" leftSection={micIcon}>
                  {micText}
                </Badge>
              )}
              {g.transport && g.status === 'connected' && (
                <Text size="xs" c="dimmed">
                  {t('list.via', { transport: t(`transport.${g.transport}`) })}
                </Text>
              )}
            </Group>
            {g.micProblem && (
              <Text size="xs" c="orange.8" role="status">
                {t(`list.micProblem.${g.micProblem}`)}
              </Text>
            )}
          </Stack>
        </Group>
        <Group gap={6} wrap="nowrap">
          {g.status === 'pending' && (
            <>
              <Button size="sm" mih={44} leftSection={<IconUserCheck size={18} aria-hidden />} onClick={() => room?.approve(g.guestId)}>
                {t('actions.approve')}
              </Button>
              <Button size="sm" mih={44} variant="default" onClick={() => room?.deny(g.guestId)}>
                {t('actions.deny')}
              </Button>
            </>
          )}
          {g.status === 'connected' && (
            <Button size="sm" mih={44} variant="subtle" color="red" leftSection={<IconUserX size={18} aria-hidden />} onClick={() => room?.kick(g.guestId)}>
              {t('actions.remove')}
            </Button>
          )}
          {(g.status === 'disconnected' || g.status === 'denied') && (
            <Button size="sm" mih={44} variant="subtle" onClick={() => room?.dismiss(g.guestId)}>
              {t('actions.forget')}
            </Button>
          )}
        </Group>
      </Group>
    </div>
  );
}

function EngineNotes({ guestCount }: { guestCount: number }) {
  const { t, i18n } = useTranslation('guests');
  const engineId = useSessionStatus((s) => s.engineId);
  const engineConfig = useSettings((s) => (engineId ? s.engineConfigs[engineId] : undefined));
  useSettings((s) => s.extras);
  const session = getActiveSession();
  if (!session) return null;
  const cap = session.engine.capabilities(getRuntimeEnv(), engineConfig);
  const sources = 1 + guestCount;
  const cost = engineCostLine(session.engine, engineConfig, sources, i18n.language);
  return (
    <Stack gap="xs">
      {!cap.trackInput && (
        <Alert color="orange" icon={<IconAlertTriangle aria-hidden />}>
          {t('engine.noTrackInput', { engine: session.engine.label })}
        </Alert>
      )}
      {cap.trackInput && cap.maxConcurrentSessions < 1 + 4 && (
        <Alert color="yellow" icon={<IconAlertTriangle aria-hidden />}>
          {t('engine.limit', { engine: session.engine.label, max: cap.maxConcurrentSessions })}
        </Alert>
      )}
      {cost && (
        <Text size="sm" c="dimmed">
          {cost.priced ? t('engine.cost', { count: sources, price: cost.price, total: cost.total }) : t('engine.costUnknown', { count: sources })}
        </Text>
      )}
    </Stack>
  );
}

function InvitePanel() {
  const { t } = useTranslation('guests');
  const phase = useManager((s) => s.phase);
  const error = useManager((s) => s.error);
  const failed = useManager((s) => s.failedTransports);
  const joinUrl = useHostRoom((s) => s.joinUrl);
  const transports = useHostRoom((s) => s.transports);
  const guests = useHostRoom((s) => s.guests);
  const sharing = useHostRoom((s) => s.sharing);
  const sourceStates = useSessionStatus((s) => s.sources);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  // every mic guest is one more parallel engine session; pending and listener-only guests are not billed
  const connected = guests.filter((g) => g.status === 'connected' && !g.listenerOnly).length;

  if (phase === 'starting' || phase === 'idle') {
    return (
      <Group gap="sm" role="status">
        <Loader size="sm" />
        <Text>{t('panel.starting')}</Text>
      </Group>
    );
  }
  if (phase === 'error') {
    return (
      <Stack gap="md">
        <Alert color="red" icon={<IconAlertTriangle aria-hidden />}>
          {error === 'noSignaling' ? t('signaling.noneConfigured') : t('signaling.allFailed')}
        </Alert>
        {failed && <TransportBadges transports={failed} />}
        <Button mih={44} onClick={() => void retryRoom()}>
          {t('panel.retry')}
        </Button>
      </Stack>
    );
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* the link stays selectable in the box */
    }
  };
  const anyFailed = Object.values(transports).some((s) => s?.state === 'failed');
  return (
    <Stack gap="lg">
      <Text>{t('panel.intro')}</Text>
      <Group align="flex-start" gap="lg" wrap="wrap" justify="center">
        <Qr text={joinUrl} label={t('panel.qrLabel')} />
        <Stack gap="xs" style={{ flex: '1 1 220px' }} miw={0}>
          <TextInput
            label={t('panel.link')}
            readOnly
            value={joinUrl}
            onFocus={(e) => e.currentTarget.select()}
            styles={{ input: { fontSize: 12, fontFamily: 'ui-monospace, monospace' } }}
          />
          <Group gap="xs">
            <Button mih={44} variant="default" leftSection={copied ? <IconCheck size={18} aria-hidden /> : <IconCopy size={18} aria-hidden />} onClick={() => void copy()}>
              {copied ? t('panel.copied') : t('panel.copy')}
            </Button>
            {canShare && (
              <ActionIcon size={44} variant="default" aria-label={t('panel.share')} onClick={() => void navigator.share({ url: joinUrl }).catch(() => undefined)}>
                <IconShare size={20} aria-hidden />
              </ActionIcon>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            {t('panel.secretNote')}
          </Text>
        </Stack>
      </Group>

      <TransportBadges transports={transports} />
      {anyFailed && (
        <Text size="sm" c="dimmed">
          {t('signaling.sameWifi')}
        </Text>
      )}

      <Stack gap="xs">
        <Text size="sm" fw={600} id="dc-sharing-label">
          {t('sharing.label')}
        </Text>
        <SegmentedControl
          fullWidth
          size="md"
          aria-labelledby="dc-sharing-label"
          value={sharing}
          onChange={(v) => setSharing(v as SharingMode)}
          data={SHARING_MODES.map((m) => ({ value: m, label: t(`sharing.${m}`) }))}
        />
        <Text size="sm" c="dimmed" aria-live="polite">
          {t(`sharing.${sharing}Hint`)}
        </Text>
      </Stack>

      <CrosstalkPanel names={(id) => sourceStates[id]?.label ?? id} />

      <EngineNotes guestCount={connected} />

      <Stack gap="xs">
        <Title order={3} size="h5">
          {t('list.title', { count: guests.length })}
        </Title>
        {guests.length === 0 ? (
          <Text c="dimmed">{t('list.empty')}</Text>
        ) : (
          guests.map((g) => <GuestRow key={g.guestId} g={g} />)
        )}
      </Stack>
    </Stack>
  );
}

/** Drawer with the QR code, sharing control, guest list and engine notes (DESIGN §5.7). */
export function HostPanel() {
  const { t } = useTranslation('guests');
  const open = useManager((s) => s.panelOpen);
  return (
    <Drawer
      opened={open}
      onClose={() => setPanelOpen(false)}
      position="right"
      size="min(560px, 100vw)"
      title={<Title order={2} size="h4">{t('panel.title')}</Title>}
      closeButtonProps={{ 'aria-label': t('panel.close'), size: 'lg' }}
      zIndex={400}
    >
      <InvitePanel />
    </Drawer>
  );
}
