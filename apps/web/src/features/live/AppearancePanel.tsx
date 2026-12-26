import { Suspense, lazy } from 'react';
import { Divider, Drawer, Loader, SegmentedControl, Select, Slider, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { DisplayMode, ThemeSetting } from '@dc/core';
import { APPEARANCE_LIMITS, settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';

const AppearanceEditor = lazy(() =>
  import('../../components/appearance/AppearanceEditor').then((m) => ({ default: m.AppearanceEditor })),
);

const MODES: DisplayMode[] = ['bubbles', 'script', 'big'];
const THEMES: ThemeSetting[] = ['system', 'light', 'dark', 'hc-light', 'hc-dark'];

/**
 * Appearance quick-panel (bottom sheet): the three things people change mid-conversation — display mode, text size,
 * theme — and below them the full editor in its compact form. The sheet leaves the top of the transcript visible,
 * so changes can be judged live.
 */
export function AppearancePanel({ opened, onClose }: { opened: boolean; onClose(): void }) {
  const { t } = useTranslation('live');
  const { t: tc } = useTranslation('common');
  const mode = useSettings((s) => s.appearance.displayMode);
  const theme = useSettings((s) => s.appearance.theme);
  const big = mode === 'big';
  const sizeKey = big ? 'bigCaptionSize' : 'fontSize';
  const size = useSettings((s) => s.appearance[sizeKey]);
  const range = APPEARANCE_LIMITS[sizeKey];
  const set = settingsStore.getState().setAppearance;

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="bottom"
      size="min(72dvh, 680px)"
      title={t('panel.title')}
      closeButtonProps={{ 'aria-label': tc('close'), size: 44 }}
      overlayProps={{ backgroundOpacity: 0.2 }}
      lockScroll={false}
      trapFocus
      returnFocus
      radius="md"
      styles={{ title: { fontWeight: 700, fontSize: 18 } }}
    >
      <Stack gap="lg" pb="md">
        <Stack gap={6}>
          <Text fw={600} id="dc-panel-mode">
            {t('panel.mode')}
          </Text>
          <SegmentedControl
            fullWidth
            size="md"
            aria-labelledby="dc-panel-mode"
            value={mode}
            onChange={(v) => set({ displayMode: v as DisplayMode })}
            data={MODES.map((m) => ({ value: m, label: t(`panel.modes.${m}`) }))}
          />
        </Stack>
        <Stack gap={6}>
          <Text fw={600} id="dc-panel-size">
            {big ? t('panel.sizeBig') : t('panel.size')}
          </Text>
          <Slider
            aria-labelledby="dc-panel-size"
            min={range.min}
            max={range.max}
            step={1}
            value={size}
            thumbSize={28}
            label={(v) => t('panel.sizeValue', { value: v })}
            onChange={(v) => set(big ? { bigCaptionSize: v } : { fontSize: v })}
            thumbLabel={big ? t('panel.sizeBig') : t('panel.size')}
          />
        </Stack>
        <Select
          label={t('panel.theme')}
          size="md"
          allowDeselect={false}
          value={theme}
          onChange={(v) => v && set({ theme: v as ThemeSetting })}
          data={THEMES.map((th) => ({ value: th, label: t(`panel.themes.${th}`) }))}
          comboboxProps={{ withinPortal: true, zIndex: 400 }}
        />
        <Divider />
        <Suspense fallback={<Loader size="sm" aria-label={t('panel.loading')} />}>
          <AppearanceEditor compact />
        </Suspense>
      </Stack>
    </Drawer>
  );
}
