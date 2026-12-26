import { useTranslation } from 'react-i18next';
import { SlotBoundary, TranscriptView } from '../../components/transcript';
import { overlays } from '../../ext/live';
import { useSessionStatus, useSettings } from '../../state/hooks';
import { Banners } from './Banners';
import { BottomBar } from './BottomBar';
import { EmptyState } from './EmptyState';
import { TopBar } from './TopBar';
import { useDocumentTitle, useWakeLock } from './hooks';
import { isRunning } from './status';
import './live.css';

/** The Live screen (§7.1.2): minimal top bar, banner stack, transcript, bottom bar, overlay layer. */
export function LiveRoute() {
  const { t } = useTranslation(['live', 'common']);
  const phase = useSessionStatus((s) => s.phase);
  const keepAwake = useSettings((s) => s.keepAwake);
  const overlayItems = overlays.useItems();

  useWakeLock(isRunning(phase) && keepAwake);
  const app = t('common:appName');
  useDocumentTitle(phase === 'live' ? t('title.live', { app }) : phase === 'paused' ? t('title.paused', { app }) : app);

  return (
    <div className="dc-live">
      <TopBar />
      <Banners />
      <main className="dc-live-main">
        <TranscriptView emptyState={<EmptyState />} />
      </main>
      <BottomBar />
      <div className="dc-live-overlays">
        {overlayItems.map((item) => (
          <SlotBoundary key={item.id} id={item.id}>
            <item.component />
          </SlotBoundary>
        ))}
      </div>
    </div>
  );
}
