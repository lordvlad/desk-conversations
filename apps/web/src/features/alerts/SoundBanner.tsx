import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { navigate } from '../../ext/router';
import { LiveBanner } from '../live/LiveBanner';
import { useSoundConfig } from './config';
import { soundStatusStore } from './soundStatus';

/** Non-modal notice when the sound model could not be loaded (offline on first use, blocked download …). */
export function SoundBanner() {
  const { t } = useTranslation('alerts');
  const status = useStore(soundStatusStore, (s) => s);
  const enabled = useSoundConfig().enabled;
  if (!enabled || status.state !== 'error') return null;
  return (
    <LiveBanner tone="warning" action={{ label: t('banner.settings'), onClick: () => navigate('/settings/alerts') }}>
      {t('banner.soundError', { message: status.message })}
    </LiveBanner>
  );
}
