import { Button, Group, Select, Slider, Stack, Switch, Text, Title } from '@mantine/core';
import { IconChartDots } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_THRESHOLDS } from '@dc/analysis';
import { settingsStore } from '@dc/store';
import { ATTRIBUTION_SETTINGS } from '../speakers/api';
import { ATTRIBUTION_DEBUG_PANEL_KEY, ATTRIBUTION_ROUTE, EMBEDDER_CHOICES, type EmbedderChoice } from './constants';
import { useDebugPanelOn, useEmbedder, useEnabled, useOverlayOn, useThresholds } from './settings';
import { THRESHOLD_STEP, isDefaultThresholds, setThreshold, thresholdRange, type ThresholdKey } from './thresholds';
import './attribution.css';

const KEYS: ThresholdKey[] = ['confidentP1', 'confidentMargin', 'lowP1'];

const setExtra = (key: string, value: unknown): void => settingsStore.getState().setExtra(key, value);

/** Settings → Speaker recognition (§5.5): master switch, embedder, certainty thresholds, overlay and debug panel. */
export function AttributionSettingsSection() {
  const { t } = useTranslation('attribution');
  const enabled = useEnabled();
  const embedder = useEmbedder();
  const overlay = useOverlayOn();
  const debugPanel = useDebugPanelOn();
  const thresholds = useThresholds();

  const changeThreshold = (key: ThresholdKey, value: number) => {
    const next = setThreshold(thresholds, key, value);
    setExtra(ATTRIBUTION_SETTINGS.thresholds, isDefaultThresholds(next) ? undefined : next);
  };

  return (
    <Stack gap="xl">
      <Stack gap="md">
        <Switch
          label={t('settings.enabled.label')}
          description={t('settings.enabled.hint')}
          checked={enabled}
          onChange={(e) => setExtra(ATTRIBUTION_SETTINGS.enabled, e.currentTarget.checked)}
        />
        <Select
          label={t('settings.embedder.label')}
          description={t('settings.embedder.hint')}
          data={EMBEDDER_CHOICES.map((c) => ({ value: c, label: t(`settings.embedder.options.${c}`) }))}
          value={embedder}
          allowDeselect={false}
          onChange={(v) => {
            if (v) setExtra(ATTRIBUTION_SETTINGS.embedder, v as EmbedderChoice);
          }}
          comboboxProps={{ withinPortal: true }}
          styles={{ input: { minHeight: 44 } }}
        />
      </Stack>

      <Stack gap="md" component="section" aria-labelledby="dc-attr-thresholds">
        <Title order={3} size="h4" id="dc-attr-thresholds">
          {t('settings.thresholds.title')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('settings.thresholds.hint')}
        </Text>
        {KEYS.map((key) => {
          const range = thresholdRange(thresholds, key);
          const labelId = `dc-attr-th-${key}`;
          return (
            <Stack gap={4} key={key}>
              <Group justify="space-between" wrap="nowrap" align="baseline">
                <Text id={labelId} fw={500}>
                  {t(`settings.thresholds.${key}.label`)}
                </Text>
                <Text className="dc-attr-num" aria-hidden="true">
                  {thresholds[key].toFixed(2)}
                </Text>
              </Group>
              <Text size="sm" c="dimmed">
                {t(`settings.thresholds.${key}.hint`)}
              </Text>
              <Slider
                value={thresholds[key]}
                min={range.min}
                max={range.max}
                step={THRESHOLD_STEP}
                label={(v) => v.toFixed(2)}
                thumbSize={28}
                onChange={(v) => changeThreshold(key, v)}
                aria-labelledby={labelId}
                thumbLabel={t(`settings.thresholds.${key}.label`)}
                styles={{ root: { minHeight: 44, display: 'flex', alignItems: 'center' } }}
              />
              <Text size="xs" c="dimmed">
                {t('settings.thresholds.default', { value: DEFAULT_THRESHOLDS[key].toFixed(2) })}
              </Text>
            </Stack>
          );
        })}
        <Group>
          <Button variant="default" mih={44} disabled={isDefaultThresholds(thresholds)} onClick={() => setExtra(ATTRIBUTION_SETTINGS.thresholds, undefined)}>
            {t('settings.thresholds.reset')}
          </Button>
        </Group>
      </Stack>

      <Stack gap="md" component="section" aria-labelledby="dc-attr-debug-h">
        <Title order={3} size="h4" id="dc-attr-debug-h">
          {t('settings.debug.title')}
        </Title>
        <Switch
          label={t('settings.overlay.label')}
          description={t('settings.overlay.hint')}
          checked={overlay}
          onChange={(e) => setExtra(ATTRIBUTION_SETTINGS.overlay, e.currentTarget.checked)}
        />
        <Switch
          label={t('settings.debug.label')}
          description={t('settings.debug.hint')}
          checked={debugPanel}
          onChange={(e) => setExtra(ATTRIBUTION_DEBUG_PANEL_KEY, e.currentTarget.checked)}
        />
        <Group>
          <Button component="a" href={`#${ATTRIBUTION_ROUTE}`} variant="default" mih={44} leftSection={<IconChartDots size={18} aria-hidden="true" />}>
            {t('settings.debug.open')}
          </Button>
        </Group>
      </Stack>
    </Stack>
  );
}
