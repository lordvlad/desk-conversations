import { Anchor, Button, Divider, NumberInput, Paper, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { PAID_ENGINE_IDS, getEngine } from '@dc/engines';
import { formatDate, formatDuration } from '../../lib/format';
import { formatUsd } from '../../lib/engineCost';
import { clearLedger, effectiveRate, getLedger, getRateOverrides, monthKey, monthTotal, setRateOverride, type LedgerMonth } from '../../session/billing';
import { useSettings } from '../../state/hooks';

function MonthSummary({ total, locale, title }: { total: LedgerMonth; locale: string; title: string }) {
  const { t } = useTranslation('billing');
  const duration = (s: number) => formatDuration(s * 1000, locale);
  return (
    <Stack gap={2}>
      <Text size="sm" c="dimmed">
        {title}
      </Text>
      <Text size="xl" fw={600}>
        {t('month.total', { cost: formatUsd(total.costUsd, locale) })}
      </Text>
      <Text size="sm">{t('month.billed', { duration: duration(total.seconds) })}</Text>
      {total.unpricedSeconds > 0 && (
        <Text size="sm" c="dimmed">
          {t('month.incomplete', { duration: duration(total.unpricedSeconds) })}
        </Text>
      )}
    </Stack>
  );
}

function EngineRate({ engineId }: { engineId: string }) {
  const { t, i18n } = useTranslation('billing');
  const config = useSettings((s) => s.engineConfigs[engineId]);
  useSettings((s) => s.extras);
  const rate = effectiveRate(engineId, config, getRateOverrides());
  const quote = rate.quote;
  const label = getEngine(engineId)?.label ?? engineId;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <Text fw={600}>{label}</Text>
        {quote ? (
          <Text size="sm" c="dimmed">
            {t('rates.list', { price: formatUsd(quote.perMinuteUsd * 60, i18n.language), model: quote.model ?? '' })}
            {' · '}
            {quote.asOf ? t('rates.asOf', { date: formatDate(Date.parse(quote.asOf), i18n.language, 'UTC') }) : ''}
            {quote.sourceUrl && (
              <>
                {' · '}
                <Anchor href={quote.sourceUrl} target="_blank" rel="noopener noreferrer" size="sm">
                  {t('rates.listSource')}
                </Anchor>
              </>
            )}
          </Text>
        ) : (
          <Text size="sm" c="dimmed">
            {rate.override ? t('rates.unknownModel') : t('rates.unknown')}
          </Text>
        )}
        <NumberInput
          label={t('rates.override')}
          description={t('rates.overrideHint')}
          min={0}
          decimalScale={4}
          allowNegative={false}
          hideControls
          value={rate.override && rate.perMinuteUsd !== undefined ? Math.round(rate.perMinuteUsd * 60 * 1e4) / 1e4 : ''}
          onChange={(v) => setRateOverride(engineId, typeof v === 'number' ? v / 60 : undefined)}
          styles={{ input: { minHeight: 44 } }}
        />
        {rate.override && (
          <Button variant="subtle" size="sm" mih={44} onClick={() => setRateOverride(engineId, undefined)} style={{ alignSelf: 'flex-start' }}>
            {t('rates.useList')}
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

/** Settings → Usage & costs: monthly total of metered provider time, list prices with source, user rates. */
export function UsageSettings() {
  const { t, i18n } = useTranslation('billing');
  useSettings((s) => s.extras);
  const ledger = getLedger();
  const current = monthKey(Date.now());
  const total = monthTotal(ledger, current);
  const previous = Object.keys(ledger)
    .filter((m) => m !== current)
    .sort()
    .reverse()
    .slice(0, 6);
  const monthName = (key: string) => {
    const [y, m] = key.split('-').map(Number);
    return new Intl.DateTimeFormat(i18n.language, { month: 'long', year: 'numeric' }).format(new Date(y!, m! - 1, 1));
  };
  return (
    <Stack gap="lg">
      <Text size="sm" c="dimmed">
        {t('estimateNote')}
      </Text>
      <Stack gap="sm" component="section" aria-labelledby="dc-billing-month">
        <Title order={3} size="h4" id="dc-billing-month">
          {t('month.title')}
        </Title>
        {total.seconds > 0 ? <MonthSummary total={total} locale={i18n.language} title={monthName(current)} /> : <Text size="sm">{t('month.none')}</Text>}
        {previous.length > 0 && (
          <Stack gap="xs">
            <Text size="sm" fw={600}>
              {t('month.previous')}
            </Text>
            {previous.map((m) => (
              <MonthSummary key={m} total={monthTotal(ledger, m)} locale={i18n.language} title={monthName(m)} />
            ))}
          </Stack>
        )}
        {Object.keys(ledger).length > 0 && (
          <>
            <Text size="xs" c="dimmed">
              {t('month.resetHint')}
            </Text>
            <Button variant="default" mih={44} onClick={clearLedger} style={{ alignSelf: 'flex-start' }}>
              {t('month.reset')}
            </Button>
          </>
        )}
      </Stack>
      <Divider />
      <Stack gap="sm" component="section" aria-labelledby="dc-billing-rates">
        <Title order={3} size="h4" id="dc-billing-rates">
          {t('rates.title')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('rates.intro')} {t('rates.currencyNote')}
        </Text>
        {PAID_ENGINE_IDS.map((id) => (
          <EngineRate key={id} engineId={id} />
        ))}
      </Stack>
    </Stack>
  );
}
