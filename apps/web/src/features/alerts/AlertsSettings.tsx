import { useMemo, useState } from 'react';
import { Alert, Button, ColorInput, Divider, Progress, SegmentedControl, Select, Slider, Stack, Switch, TagsInput, Text, TextInput, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { SOUND_CATEGORIES, createNameMatcher, resolveScheme, type SchemeSetting, type Sensitivity, type SoundCategoryId } from '@dc/alerts';
import { useStore } from 'zustand';
import { defaultSpeechLanguage } from '../../i18n';
import { resetFlashLimiter, triggerAlert } from './alertStore';
import {
  MAX_ALIASES,
  sanitizeAliases,
  setFlashConfig,
  setNameConfig,
  setSoundConfig,
  useFlashConfig,
  useNameConfig,
  useSoundConfig,
  type FlashMode,
} from './config';
import { VIBRATE_NAME } from './flash';
import { nameEntries } from './nameAlerts';
import { soundStatusStore } from './soundStatus';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

function NameSection() {
  const { t } = useTranslation('alerts');
  const tr = t as unknown as Tr;
  const config = useNameConfig();
  const entries = nameEntries(config);
  const [sample, setSample] = useState('');
  const matcher = useMemo(
    () => createNameMatcher(entries, { scheme: resolveScheme(config.scheme, defaultSpeechLanguage()), sensitivity: config.sensitivity }),
    // entries is derived from name + aliases
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config.name, config.aliases, config.scheme, config.sensitivity],
  );
  const hits = sample.trim() === '' ? [] : matcher.find(sample);

  return (
    <Stack gap="md" component="section" aria-labelledby="dc-alerts-name">
      <Title order={3} size="h4" id="dc-alerts-name">
        {t('name.title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('name.intro')}
      </Text>
      <TextInput
        label={t('name.nameLabel')}
        placeholder={t('name.namePlaceholder')}
        value={config.name}
        maxLength={60}
        onChange={(e) => setNameConfig({ name: e.currentTarget.value })}
        styles={{ input: { minHeight: 44 } }}
      />
      <TagsInput
        label={t('name.aliasesLabel')}
        description={t('name.aliasesHint')}
        placeholder={t('name.aliasesPlaceholder')}
        value={config.aliases}
        maxTags={MAX_ALIASES}
        splitChars={[',']}
        onChange={(v) => setNameConfig({ aliases: sanitizeAliases(v) })}
        styles={{ input: { minHeight: 44 } }}
      />
      <Switch
        label={t('name.enabled')}
        description={entries.length === 0 ? t('name.needName') : undefined}
        checked={config.enabled && entries.length > 0}
        disabled={entries.length === 0}
        onChange={(e) => setNameConfig({ enabled: e.currentTarget.checked })}
      />
      <Select
        label={t('name.schemeLabel')}
        description={t('name.schemeHint')}
        data={(['auto', 'double-metaphone', 'cologne', 'fuzzy'] as const).map((v) => ({ value: v, label: tr(`name.scheme.${v}`) }))}
        value={config.scheme}
        allowDeselect={false}
        onChange={(v) => v && setNameConfig({ scheme: v as SchemeSetting })}
        styles={{ input: { minHeight: 44 } }}
      />
      <Select
        label={t('name.sensitivityLabel')}
        data={(['strict', 'balanced', 'loose'] as const).map((v) => ({ value: v, label: tr(`name.sensitivity.${v}`) }))}
        value={config.sensitivity}
        allowDeselect={false}
        onChange={(v) => v && setNameConfig({ sensitivity: v as Sensitivity })}
        styles={{ input: { minHeight: 44 } }}
      />
      <Switch label={t('name.flash')} checked={config.flash} onChange={(e) => setNameConfig({ flash: e.currentTarget.checked })} />
      <Switch label={t('name.vibrate')} checked={config.vibrate} onChange={(e) => setNameConfig({ vibrate: e.currentTarget.checked })} />
      <Switch label={t('name.highlight')} checked={config.highlight} onChange={(e) => setNameConfig({ highlight: e.currentTarget.checked })} />
      {entries.length > 0 ? (
        <TextInput
          label={t('name.tryLabel')}
          description={t('name.tryHint')}
          value={sample}
          onChange={(e) => setSample(e.currentTarget.value)}
          styles={{ input: { minHeight: 44 } }}
        />
      ) : null}
      {entries.length > 0 && sample.trim() !== '' ? (
        <Text size="sm" role="status" fw={hits.length > 0 ? 700 : 400}>
          {hits.length > 0 ? t('name.tryMatch', { words: hits.map((h) => `“${h.text}”`).join(', ') }) : t('name.tryNoMatch')}
        </Text>
      ) : null}
    </Stack>
  );
}

function FlashSection() {
  const { t } = useTranslation('alerts');
  const tr = t as unknown as Tr;
  const flash = useFlashConfig();
  const name = useNameConfig();
  const test = () => {
    resetFlashLimiter();
    triggerAlert({ kind: 'name', label: t('flash.testLabel'), flash: true, vibrate: name.vibrate ? VIBRATE_NAME : false });
  };
  return (
    <Stack gap="md" component="section" aria-labelledby="dc-alerts-flash">
      <Title order={3} size="h4" id="dc-alerts-flash">
        {t('flash.title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('flash.intro')}
      </Text>
      <SegmentedControl
        fullWidth
        orientation="vertical"
        aria-label={t('flash.modeLabel')}
        data={(['auto', 'flash', 'steady'] as const).map((v) => ({ value: v, label: tr(`flash.mode.${v}`) }))}
        value={flash.mode}
        onChange={(v) => setFlashConfig({ mode: v as FlashMode })}
      />
      <Text size="xs" c="dimmed">
        {t('flash.modeHint')}
      </Text>
      <ColorInput
        label={t('flash.colorLabel')}
        format="hex"
        value={flash.color}
        swatches={['#ffb000', '#ffd400', '#ff6a00', '#00a6ff', '#00c853', '#ff2d95']}
        onChange={(v) => /^#[0-9a-fA-F]{6}$/.test(v) && setFlashConfig({ color: v })}
        styles={{ input: { minHeight: 44 } }}
      />
      <div>
        <Button variant="default" mih={44} onClick={test}>
          {t('flash.test')}
        </Button>
      </div>
    </Stack>
  );
}

export function SoundStatusLine() {
  const { t } = useTranslation('alerts');
  const tr = t as unknown as Tr;
  const status = useStore(soundStatusStore, (s) => s);
  const enabled = useSoundConfig().enabled;
  if (!enabled) return null;
  if (status.state === 'idle') return <Text size="sm" c="dimmed">{t('sounds.status.idle')}</Text>;
  if (status.state === 'ready') return <Text size="sm" role="status">{t('sounds.status.ready')}</Text>;
  if (status.state === 'error') {
    return (
      <Alert color="red" variant="light" role="alert">
        {tr('sounds.status.error', { message: status.message })}
      </Alert>
    );
  }
  const percent = Math.round(status.fraction * 100);
  return (
    <Stack gap={4} role="status">
      <Text size="sm">{tr(status.phase === 'runtime' ? 'sounds.status.loadingRuntime' : 'sounds.status.loadingModel', { percent })}</Text>
      <Progress value={percent} aria-label={tr('sounds.status.loadingModel', { percent })} />
    </Stack>
  );
}

function SoundsSection() {
  const { t } = useTranslation('alerts');
  const tr = t as unknown as Tr;
  const config = useSoundConfig();
  const setCategory = (id: SoundCategoryId, patch: Partial<(typeof config.categories)[SoundCategoryId]>) =>
    setSoundConfig({ categories: { ...config.categories, [id]: { ...config.categories[id], ...patch } } });
  return (
    <Stack gap="md" component="section" aria-labelledby="dc-alerts-sounds">
      <Title order={3} size="h4" id="dc-alerts-sounds">
        {t('sounds.title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('sounds.intro')}
      </Text>
      <Switch
        label={t('sounds.enabled')}
        description={t('sounds.enabledHint')}
        checked={config.enabled}
        onChange={(e) => setSoundConfig({ enabled: e.currentTarget.checked })}
      />
      <SoundStatusLine />
      <Switch label={t('sounds.flashUrgent')} checked={config.flashUrgent} onChange={(e) => setSoundConfig({ flashUrgent: e.currentTarget.checked })} />
      <Switch label={t('sounds.vibrateUrgent')} checked={config.vibrateUrgent} onChange={(e) => setSoundConfig({ vibrateUrgent: e.currentTarget.checked })} />
      <Title order={4} size="h5" mt="sm">
        {t('sounds.categoriesTitle')}
      </Title>
      <Stack gap="lg">
        {SOUND_CATEGORIES.map((def) => {
          const c = config.categories[def.id];
          const name = tr(`sounds.category.${def.id}`);
          return (
            <Stack key={def.id} gap="xs" component="fieldset" style={{ border: 0, padding: 0, margin: 0 }}>
              <Switch
                label={name}
                description={tr(`sounds.categoryHint.${def.id}`)}
                checked={c.enabled}
                onChange={(e) => setCategory(def.id, { enabled: e.currentTarget.checked })}
              />
              {c.enabled ? (
                <Stack gap={4} pl={44}>
                  <Text size="sm" id={`dc-thr-${def.id}`}>
                    {tr('sounds.threshold', { value: Math.round(c.threshold * 100) })}
                  </Text>
                  <Slider
                    min={5}
                    max={95}
                    step={5}
                    value={Math.round(c.threshold * 100)}
                    label={null}
                    aria-labelledby={`dc-thr-${def.id}`}
                    onChange={(v) => setCategory(def.id, { threshold: v / 100 })}
                    thumbProps={{ 'aria-label': tr('sounds.thresholdAria', { category: name }) }}
                  />
                  <Text size="sm" id={`dc-hold-${def.id}`}>
                    {tr('sounds.hold', { value: Math.round(c.holdMs / 1000) })}
                  </Text>
                  <Slider
                    min={1}
                    max={60}
                    step={1}
                    value={Math.round(c.holdMs / 1000)}
                    label={null}
                    aria-labelledby={`dc-hold-${def.id}`}
                    onChange={(v) => setCategory(def.id, { holdMs: v * 1000 })}
                    thumbProps={{ 'aria-label': tr('sounds.holdAria', { category: name }) }}
                  />
                </Stack>
              ) : null}
            </Stack>
          );
        })}
      </Stack>
    </Stack>
  );
}

export function AlertsSettings() {
  return (
    <Stack gap="xl">
      <NameSection />
      <Divider />
      <FlashSection />
      <Divider />
      <SoundsSection />
    </Stack>
  );
}
