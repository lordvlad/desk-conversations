import { Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isPaidEngine } from '@dc/engines';
import { formatDuration } from '../../lib/format';
import { formatUsd } from '../../lib/engineCost';
import { getActiveSession } from '../../session';
import { useSessionStatus } from '../../state/hooks';

/** Running estimate of the provider bill of the current conversation; only for paid engines, labelled as an estimate. */
export function LiveCost() {
  const { t, i18n } = useTranslation('billing');
  const engineId = useSessionStatus((s) => s.engineId);
  const phase = useSessionStatus((s) => s.phase);
  const [, setTick] = useState(0);
  const active = phase === 'live' || phase === 'paused';
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [active]);

  const session = getActiveSession();
  if (!active || !session || !engineId || !isPaidEngine(engineId)) return null;
  const u = session.meter.snapshot();
  if (u.seconds < 1) return null;
  const complete = u.unpricedSeconds === 0;
  const sources = Math.max(1, session.listSources().length);
  const duration = formatDuration(u.seconds * 1000, i18n.language);
  return (
    <Text
      size="sm"
      fw={500}
      title={complete ? t('live.title', { duration, count: sources }) : t('live.titleNoPrice', { duration })}
      aria-label={t('live.label')}
      style={{ whiteSpace: 'nowrap' }}
    >
      {complete ? t('live.estimate', { cost: formatUsd(u.costUsd, i18n.language) }) : t('live.noEstimate')}
    </Text>
  );
}
