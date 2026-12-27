import { Group, Text } from '@mantine/core';
import { IconCoin } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { SttEngine } from '@dc/engines';
import { engineCost, formatUsd, useEngineSourceCount } from '../../lib/engineCost';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/**
 * Price hint of an engine card: per minute and audio source, multiplied by the number of parallel sources
 * (guests, tab audio) — "4 sources × $0.0077/min = $0.031/min".
 */
export function CostLine({ engine, config }: { engine: SttEngine; config: Record<string, unknown> }) {
  const { t, i18n } = useTranslation('cloud');
  const tr = t as unknown as Tr;
  const sources = useEngineSourceCount();
  const pricing = engine.pricing?.(config);
  const cost = engineCost(pricing, sources);
  if (!cost) return null;
  const f = (v: number) => formatUsd(v, i18n.language);
  const note = cost.noteKey && i18n.exists(cost.noteKey) ? tr(cost.noteKey) : undefined;
  return (
    <Group gap={6} wrap="nowrap" align="flex-start">
      <IconCoin size={18} aria-hidden="true" className="dc-engine-privacy-icon" />
      <Text size="sm" c="dimmed">
        <span className="dc-sr-only">{t('cost.label')}: </span>
        {cost.sources > 1
          ? t('cost.multi', { count: cost.sources, price: f(cost.perMinuteUsd), total: f(cost.totalPerMinuteUsd), hour: f(cost.totalPerHourUsd) })
          : t('cost.single', { price: f(cost.perMinuteUsd), hour: f(cost.totalPerHourUsd) })}
        {note ? ` ${note}` : ''}
      </Text>
    </Group>
  );
}
