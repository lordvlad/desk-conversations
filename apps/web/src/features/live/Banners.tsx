import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { banners } from '../../ext/live';
import { navigate } from '../../ext/router';
import { SlotBoundary } from '../../components/transcript';
import { i18next } from '../../i18n';
import { useSettings, useSessionStatus, useTranscript } from '../../state/hooks';
import { LiveBanner } from './LiveBanner';
import { startCaptioning } from './hooks';
import { errorMessage } from './status';

/** Error/notice of the capture session (`sessionStatusStore.error`). Fatal ones are alerts with a way out. */
function ErrorBanner() {
  const { t } = useTranslation(['live', 'errors']);
  const error = useSessionStatus((s) => s.error);
  const engineId = useSessionStatus((s) => s.engineId);
  const [dismissed, setDismissed] = useState<string>();
  if (!error) return null;
  const id = `${error.scope}:${error.code}:${error.message}`;
  if (!error.fatal && dismissed === id) return null;
  const ref = errorMessage(error, (key) => i18next.exists(key), engineId);
  const message = t(ref.key as 'errors:engine.unknown', ref.params);
  return error.fatal ? (
    <LiveBanner
      tone="alert"
      title={t('banner.error.titleFatal')}
      action={{ label: t('banner.error.back'), onClick: () => navigate('/') }}
    >
      {message}
    </LiveBanner>
  ) : (
    <LiveBanner tone="info" title={t('banner.error.titleInfo')} onDismiss={() => setDismissed(id)}>
      {message}
    </LiveBanner>
  );
}

/** Sessions whose consent reminder was dismissed (kept for the page's lifetime; a new session shows it again). */
const dismissedConsent = new Set<string>();

function ConsentBanner() {
  const { t } = useTranslation('live');
  const enabled = useSettings((s) => s.recordingConsentReminder);
  const phase = useSessionStatus((s) => s.phase);
  const sessionId = useSessionStatus((s) => s.sessionId);
  const [, bump] = useState(0);
  if (!enabled || !sessionId || phase === 'idle' || phase === 'error' || phase === 'stopping') return null;
  if (dismissedConsent.has(sessionId)) return null;
  return (
    <LiveBanner
      tone="warning"
      title={t('banner.consent.title')}
      action={{
        label: t('banner.consent.ok'),
        onClick: () => {
          dismissedConsent.add(sessionId);
          bump((n) => n + 1);
        },
      }}
    >
      {t('banner.consent.text')}
    </LiveBanner>
  );
}

/** The session is over but its transcript is still on screen: say so and offer a fresh start. */
function EndedBanner() {
  const { t } = useTranslation('live');
  const phase = useSessionStatus((s) => s.phase);
  const hasTranscript = useTranscript((s) => s.timeline.length > 0);
  if (phase !== 'idle' || !hasTranscript) return null;
  return (
    <LiveBanner tone="info" action={{ label: t('banner.ended.start'), onClick: () => void startCaptioning() }}>
      {t('banner.ended.text')}
    </LiveBanner>
  );
}

/** Banner stack above the transcript: built-ins first, then everything registered via `registerBanner`. */
export function Banners() {
  const items = banners.useItems();
  return (
    <div className="dc-live-banners">
      <ErrorBanner />
      <ConsentBanner />
      <EndedBanner />
      {items.map((item) => (
        <SlotBoundary key={item.id} id={item.id}>
          <item.component />
        </SlotBoundary>
      ))}
    </div>
  );
}
