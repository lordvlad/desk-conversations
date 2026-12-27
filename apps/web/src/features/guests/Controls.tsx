import { Badge, Button } from '@mantine/core';
import { IconQrcode, IconUserPlus } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useSessionStatus } from '../../state/hooks';
import { HostPanel } from './HostPanel';
import { guestsManager, setPanelOpen } from './hostManager';
import { useHostRoom } from './useHostRoom';
import './guests.css';

/** Bottom-bar button: opens the invite drawer; shows how many guests are in the room. */
export function GuestsButton() {
  const { t } = useTranslation('guests');
  const phase = useSessionStatus((s) => s.phase);
  const count = useHostRoom((s) => s.guests.filter((g) => g.status === 'connected' || g.status === 'pending').length);
  const pending = useHostRoom((s) => s.guests.filter((g) => g.status === 'pending').length);
  if (phase === 'idle' || phase === 'error' || phase === 'stopping') return null;
  return (
    <>
      <Button
        variant="subtle"
        mih={48}
        leftSection={<IconQrcode size={22} aria-hidden="true" />}
        rightSection={pending > 0 ? <Badge color="red" size="sm" circle>{pending}</Badge> : undefined}
        aria-haspopup="dialog"
        aria-label={t('bottom.aria')}
        onClick={() => setPanelOpen(true)}
      >
        {count > 0 ? t('bottom.buttonCount', { count }) : t('bottom.button')}
      </Button>
      <HostPanel />
    </>
  );
}

/** Non-modal banner: "Anna wants to join" with Allow / Decline, shown above the captions even when the drawer is closed. */
export function GuestRequestBanner() {
  const { t } = useTranslation('guests');
  const pending = useHostRoom((s) => s.guests.filter((g) => g.status === 'pending'));
  const room = guestsManager.getState().room;
  if (pending.length === 0) return null;
  return (
    <>
      {pending.map((g) => (
        <div key={g.guestId} className="dc-banner" data-tone="warning" role="alert">
          <span className="dc-banner-icon" aria-hidden="true">
            <IconUserPlus size={22} />
          </span>
          <div className="dc-banner-body">
            <strong className="dc-banner-title">{t('request.title', { name: g.name })}</strong>{' '}
            <span>{g.listenerOnly ? t('request.listener') : t('request.withMic')}</span>
          </div>
          <Button size="sm" mih={44} onClick={() => room?.approve(g.guestId)}>
            {t('request.allow')}
          </Button>
          <Button size="sm" mih={44} variant="default" onClick={() => room?.deny(g.guestId)}>
            {t('request.deny')}
          </Button>
        </div>
      ))}
    </>
  );
}
