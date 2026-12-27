import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveBanner } from '../live/LiveBanner';
import { useSessionStatus } from '../../state/hooks';
import { useSpeakerState } from './api';
import { ensureAnalysisModels } from './runtime';

/** Non-modal status of the speaker-model download / failure while a session runs (never covers captions). */
export function ModelsBanner() {
  const { t } = useTranslation('speakers');
  const models = useSpeakerState((s) => s.models);
  const sessionId = useSpeakerState((s) => s.sessionId);
  const phase = useSessionStatus((s) => s.phase);
  const [dismissed, setDismissed] = useState<string>();
  if (!sessionId || phase === 'idle' || phase === 'stopping') return null;
  if (models.status === 'loading') {
    const percent = Math.round(models.progress * 100);
    return (
      <LiveBanner tone="info" title={t('models.loadingTitle')}>
        {percent > 0 ? t('models.loading', { percent }) : t('models.loadingStart')}
      </LiveBanner>
    );
  }
  if (models.status === 'error' && dismissed !== models.error) {
    return (
      <LiveBanner
        tone="warning"
        title={t('models.loadingTitle')}
        action={{ label: t('models.retry'), onClick: () => void ensureAnalysisModels().catch(() => undefined) }}
        onDismiss={() => setDismissed(models.error)}
      >
        {t('models.error', { message: models.error ?? '' })}
      </LiveBanner>
    );
  }
  return null;
}
