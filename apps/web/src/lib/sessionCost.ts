import { useTranslation } from 'react-i18next';
import type { Session } from '@dc/core';
import { formatUsd } from './engineCost';

/** "≈ $0.12 (estimate)" for a stored conversation of a paid engine; "no cost estimate" when its price was unknown; `undefined` for free engines. */
export function useSessionCostLabel(session: Pick<Session, 'billing'>): string | undefined {
  const { t, i18n } = useTranslation('billing');
  const b = session.billing;
  if (!b) return undefined;
  return b.costUsd === undefined ? t('history.noEstimate') : t('history.cost', { cost: formatUsd(b.costUsd, i18n.language) });
}
