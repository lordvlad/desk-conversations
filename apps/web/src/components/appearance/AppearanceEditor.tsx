import { Accordion, Select, Stack, Switch, Text } from '@mantine/core';
import {
  IconAlignLeft,
  IconBackground,
  IconBrush,
  IconLetterCase,
  IconMessageCircle,
  IconPalette,
  IconTypography,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AutoScrollMode,
  BubbleStyle,
  DisplayMode,
  InterimStyle,
  SpeakerColorMode,
  SpeakerPalette,
  ThemeSetting,
  TimestampMode,
} from '@dc/core';
import { APPEARANCE_LIMITS, APPEARANCE_OPTIONS } from '@dc/store';
import { PALETTES } from '../../appearance/palettes';
import { BackgroundBlock } from './BackgroundBlock';
import { SegmentedRow, SliderRow, patchAppearance, useAppearanceValue } from './fields';
import { FontBlock } from './FontBlock';
import { Preview } from './Preview';
import { PresetBar } from './PresetBar';
import './appearance-editor.css';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
const L = APPEARANCE_LIMITS;

function useTr(): { t: Tr } {
  const { t } = useTranslation('appearance');
  return { t: t as unknown as Tr };
}

// ───────────────────────── blocks ─────────────────────────

function ThemeBlock() {
  const { t } = useTr();
  const theme = useAppearanceValue('theme');
  return (
    <Select
      label={t('theme.label')}
      description={t('theme.hint')}
      data={APPEARANCE_OPTIONS.theme.map((v) => ({ value: v, label: t(`theme.options.${v}`) }))}
      value={theme}
      allowDeselect={false}
      onChange={(v) => v && patchAppearance({ theme: v as ThemeSetting })}
      comboboxProps={{ withinPortal: true }}
      styles={{ input: { minHeight: 44 } }}
    />
  );
}

function DisplayModeBlock({ onlyWhenBig }: { onlyWhenBig?: boolean }) {
  const { t } = useTr();
  const mode = useAppearanceValue('displayMode');
  const lines = useAppearanceValue('bigCaptionLines');
  return (
    <Stack gap="md">
      <SegmentedRow<DisplayMode>
        label={t('mode.label')}
        description={t(`mode.hint.${mode}`)}
        value={mode}
        onChange={(v) => patchAppearance({ displayMode: v })}
        options={APPEARANCE_OPTIONS.displayMode.map((v) => ({ value: v, label: t(`mode.options.${v}`) }))}
      />
      {(!onlyWhenBig || mode === 'big') && (
        <Stack gap="md">
          <SegmentedRow<'1' | '2' | '3'>
            label={t('mode.bigLines')}
            value={String(lines) as '1' | '2' | '3'}
            onChange={(v) => patchAppearance({ bigCaptionLines: Number(v) as 1 | 2 | 3 })}
            options={(['1', '2', '3'] as const).map((v) => ({ value: v, label: v }))}
          />
          <SliderRow
            field="bigCaptionSize"
            label={t('mode.bigSize')}
            min={L.bigCaptionSize.min}
            max={L.bigCaptionSize.max}
            step={2}
            unit="px"
          />
        </Stack>
      )}
    </Stack>
  );
}

function TextSizeBlock() {
  const { t } = useTr();
  return (
    <SliderRow
      field="fontSize"
      label={t('text.size')}
      description={t('text.sizeHint')}
      min={L.fontSize.min}
      max={L.fontSize.max}
      step={1}
      unit="px"
    />
  );
}

function TextMetricsBlock() {
  const { t } = useTr();
  return (
    <Stack gap="md">
      <SliderRow field="lineHeight" label={t('text.lineHeight')} min={L.lineHeight.min} max={L.lineHeight.max} step={0.05} decimals={2} />
      <SliderRow
        field="letterSpacing"
        label={t('text.letterSpacing')}
        min={L.letterSpacing.min}
        max={L.letterSpacing.max}
        step={0.01}
        decimals={2}
        unit="em"
      />
      <SliderRow field="fontWeight" label={t('text.weight')} min={L.fontWeight.min} max={L.fontWeight.max} step={100} />
    </Stack>
  );
}

function BubbleBlock() {
  const { t } = useTr();
  const style = useAppearanceValue('bubbleStyle');
  return (
    <Stack gap="md">
      <Select
        label={t('bubble.style.label')}
        data={APPEARANCE_OPTIONS.bubbleStyle.map((v) => ({ value: v, label: t(`bubble.style.options.${v}`) }))}
        value={style}
        allowDeselect={false}
        onChange={(v) => v && patchAppearance({ bubbleStyle: v as BubbleStyle })}
        comboboxProps={{ withinPortal: true }}
        styles={{ input: { minHeight: 44 } }}
      />
      <SliderRow field="bubblePadding" label={t('bubble.padding')} min={L.bubblePadding.min} max={L.bubblePadding.max} step={1} unit="px" />
      <SliderRow field="bubbleMaxWidth" label={t('bubble.maxWidth')} min={L.bubbleMaxWidth.min} max={L.bubbleMaxWidth.max} step={1} unit="%" />
      <SliderRow
        field="bubbleRadius"
        label={t('bubble.radius')}
        description={style === 'square' ? t('bubble.radiusSquare') : undefined}
        min={L.bubbleRadius.min}
        max={L.bubbleRadius.max}
        step={1}
        unit="px"
        disabled={style === 'square'}
      />
    </Stack>
  );
}

function Swatches({ palette }: { palette: SpeakerPalette }) {
  return (
    <span className="dc-swatches" aria-hidden="true">
      {PALETTES[palette].map((c) => (
        <span key={c} className="dc-swatch" style={{ background: c }} />
      ))}
    </span>
  );
}

function SpeakerBlock() {
  const { t } = useTr();
  const palette = useAppearanceValue('speakerPalette');
  const mode = useAppearanceValue('speakerColorMode');
  const showNames = useAppearanceValue('showNames');
  return (
    <Stack gap="md">
      <Select
        label={t('speakers.palette.label')}
        description={t('speakers.palette.hint')}
        data={APPEARANCE_OPTIONS.speakerPalette.map((v) => ({ value: v, label: t(`speakers.palette.options.${v}`) }))}
        value={palette}
        allowDeselect={false}
        onChange={(v) => v && patchAppearance({ speakerPalette: v as SpeakerPalette })}
        comboboxProps={{ withinPortal: true }}
        leftSection={<Swatches palette={palette} />}
        leftSectionWidth={116}
        renderOption={({ option }) => (
          <span className="dc-palette-option">
            <Swatches palette={option.value as SpeakerPalette} />
            <span>{option.label}</span>
          </span>
        )}
        styles={{ input: { minHeight: 44, paddingInlineStart: 124 } }}
      />
      <SegmentedRow<SpeakerColorMode>
        label={t('speakers.mode.label')}
        description={t(`speakers.mode.hint.${mode}`)}
        value={mode}
        onChange={(v) => patchAppearance({ speakerColorMode: v })}
        options={APPEARANCE_OPTIONS.speakerColorMode.map((v) => ({ value: v, label: t(`speakers.mode.options.${v}`) }))}
      />
      <Switch
        label={t('speakers.showNames')}
        description={t('speakers.showNamesHint')}
        checked={showNames}
        onChange={(e) => patchAppearance({ showNames: e.currentTarget.checked })}
      />
    </Stack>
  );
}

function TranscriptBlock() {
  const { t } = useTr();
  const interim = useAppearanceValue('interimStyle');
  const lowConf = useAppearanceValue('lowConfidenceUnderline');
  const timestamps = useAppearanceValue('timestamps');
  const autoScroll = useAppearanceValue('autoScroll');
  return (
    <Stack gap="md">
      <Select
        label={t('transcript.interim.label')}
        description={t(`transcript.interim.hint.${interim}`)}
        data={APPEARANCE_OPTIONS.interimStyle.map((v) => ({ value: v, label: t(`transcript.interim.options.${v}`) }))}
        value={interim}
        allowDeselect={false}
        onChange={(v) => v && patchAppearance({ interimStyle: v as InterimStyle })}
        comboboxProps={{ withinPortal: true }}
        styles={{ input: { minHeight: 44 } }}
      />
      <Switch
        label={t('transcript.lowConfidence')}
        description={t('transcript.lowConfidenceHint')}
        checked={lowConf}
        onChange={(e) => patchAppearance({ lowConfidenceUnderline: e.currentTarget.checked })}
      />
      <SegmentedRow<TimestampMode>
        label={t('transcript.timestamps.label')}
        value={timestamps}
        onChange={(v) => patchAppearance({ timestamps: v })}
        options={APPEARANCE_OPTIONS.timestamps.map((v) => ({ value: v, label: t(`transcript.timestamps.options.${v}`) }))}
      />
      <SegmentedRow<AutoScrollMode>
        label={t('transcript.autoScroll.label')}
        description={t(`transcript.autoScroll.hint.${autoScroll}`)}
        value={autoScroll}
        onChange={(v) => patchAppearance({ autoScroll: v })}
        options={APPEARANCE_OPTIONS.autoScroll.map((v) => ({ value: v, label: t(`transcript.autoScroll.options.${v}`) }))}
      />
    </Stack>
  );
}

// ───────────────────────── editor ─────────────────────────

type Group = { id: string; titleKey: string; icon: Icon; body: ReactNode };

const FULL_GROUPS: Group[] = [
  {
    id: 'look',
    titleKey: 'groups.look',
    icon: IconPalette,
    body: (
      <Stack gap="lg">
        <ThemeBlock />
        <DisplayModeBlock />
      </Stack>
    ),
  },
  {
    id: 'text',
    titleKey: 'groups.text',
    icon: IconTypography,
    body: (
      <Stack gap="lg">
        <FontBlock />
        <TextSizeBlock />
        <TextMetricsBlock />
      </Stack>
    ),
  },
  { id: 'bubbles', titleKey: 'groups.bubbles', icon: IconMessageCircle, body: <BubbleBlock /> },
  { id: 'speakers', titleKey: 'groups.speakers', icon: IconUsers, body: <SpeakerBlock /> },
  { id: 'background', titleKey: 'groups.background', icon: IconBackground, body: <BackgroundBlock /> },
  { id: 'transcript', titleKey: 'groups.transcript', icon: IconAlignLeft, body: <TranscriptBlock /> },
];

/** Live quick panel order: the six most-used controls first, then the rest. */
const COMPACT_GROUPS: Group[] = [
  { id: 'theme', titleKey: 'groups.theme', icon: IconBrush, body: <ThemeBlock /> },
  { id: 'size', titleKey: 'groups.textSize', icon: IconLetterCase, body: <TextSizeBlock /> },
  { id: 'font', titleKey: 'groups.font', icon: IconTypography, body: <FontBlock /> },
  { id: 'bubble', titleKey: 'groups.bubbles', icon: IconMessageCircle, body: <BubbleBlock /> },
  { id: 'background', titleKey: 'groups.background', icon: IconBackground, body: <BackgroundBlock /> },
  { id: 'mode', titleKey: 'groups.mode', icon: IconAlignLeft, body: <DisplayModeBlock onlyWhenBig /> },
  { id: 'metrics', titleKey: 'groups.textDetails', icon: IconLetterCase, body: <TextMetricsBlock /> },
  { id: 'speakers', titleKey: 'groups.speakers', icon: IconUsers, body: <SpeakerBlock /> },
  { id: 'transcript', titleKey: 'groups.transcript', icon: IconAlignLeft, body: <TranscriptBlock /> },
];

export type AppearanceEditorProps = {
  /** condensed single-column accordion for the live quick panel (no preview, no preset import/export) */
  compact?: boolean;
};

/**
 * Edits `settings.appearance` live: every change goes straight through `settingsStore.setAppearance`, and the CSS
 * variable runtime applies it. Full mode = presets + live preview + all controls grouped; compact = quick panel.
 */
export function AppearanceEditor({ compact = false }: AppearanceEditorProps) {
  const { t } = useTr();
  const groups = compact ? COMPACT_GROUPS : FULL_GROUPS;

  const accordion = compact ? (
    <Accordion variant="separated" radius="md" chevronPosition="right" defaultValue="theme">
      {groups.map((g) => (
        <AccordionGroup key={g.id} group={g} t={t} />
      ))}
    </Accordion>
  ) : (
    <Accordion multiple variant="separated" radius="md" chevronPosition="right" defaultValue={['look', 'text']}>
      {groups.map((g) => (
        <AccordionGroup key={g.id} group={g} t={t} />
      ))}
    </Accordion>
  );

  if (compact) {
    return (
      <Stack gap="md" className="dc-ae" data-compact="">
        <PresetBar compact />
        {accordion}
      </Stack>
    );
  }

  return (
    <div className="dc-ae" data-full="">
      <div className="dc-ae-side">
        <Text size="xs" fw={700} tt="uppercase" c="dimmed" mb={4}>
          {t('preview.title')}
        </Text>
        <Preview />
      </div>
      <Stack gap="md" className="dc-ae-main">
        <PresetBar />
        {accordion}
      </Stack>
    </div>
  );
}

function AccordionGroup({ group, t }: { group: Group; t: Tr }) {
  const Ico = group.icon;
  return (
    <Accordion.Item value={group.id}>
      <Accordion.Control icon={<Ico size={20} aria-hidden="true" />} className="dc-ae-control">
        {t(group.titleKey)}
      </Accordion.Control>
      <Accordion.Panel>{group.body}</Accordion.Panel>
    </Accordion.Item>
  );
}
