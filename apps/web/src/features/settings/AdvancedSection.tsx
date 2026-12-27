import { Button, Divider, Group, Select, Stack, Switch, Text, Textarea, Title } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listAudioInputs, type AudioInputDevice } from '@dc/audio';
import { settingsStore, type AudioSettings } from '@dc/store';
import { advancedBlocks } from '../../ext/settings';
import { useSettings } from '../../state/hooks';
import { DEFAULT_DEVICE, deviceOptions } from './audioDevices';
import { Diagnostics } from './Diagnostics';

const MAX_TERMS = 500;

function useAudioInputs() {
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [error, setError] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setDevices(await listAudioInputs());
      setError(false);
    } catch {
      setDevices([]);
      setError(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const md = navigator.mediaDevices;
    md?.addEventListener?.('devicechange', refresh);
    return () => md?.removeEventListener?.('devicechange', refresh);
  }, [refresh]);
  return { devices, error, refresh };
}

function AudioBlock() {
  const { t } = useTranslation('settings');
  const audio = useSettings((s) => s.audio);
  const { devices, error, refresh } = useAudioInputs();
  const options = deviceOptions(devices, audio.deviceId, {
    default: t('advanced.audio.defaultDevice'),
    unnamed: (n) => t('advanced.audio.unnamedDevice', { n }),
    missing: t('advanced.audio.missingDevice'),
  });
  const labelsHidden = devices.length > 0 && devices.every((d) => d.label === '');

  const setAudio = (patch: Partial<AudioSettings>) => settingsStore.getState().update({ audio: { ...audio, ...patch } });

  return (
    <Stack gap="lg">
      <Title order={3} size="h4">
        {t('advanced.audio.title')}
      </Title>
      <Stack gap={6}>
        <Group align="flex-end" gap="sm" wrap="nowrap">
          <Select
            label={t('advanced.audio.device')}
            data={options}
            value={audio.deviceId ?? DEFAULT_DEVICE}
            allowDeselect={false}
            onChange={(v) => {
              if (!v) return;
              const next: AudioSettings = { ...audio };
              if (v === DEFAULT_DEVICE) delete next.deviceId;
              else next.deviceId = v;
              settingsStore.getState().update({ audio: next });
            }}
            comboboxProps={{ withinPortal: true }}
            style={{ flex: 1, minWidth: 0 }}
            styles={{ input: { minHeight: 44 } }}
            error={error ? t('advanced.audio.listFailed') : undefined}
          />
          <Button
            variant="default"
            mih={44}
            px="sm"
            aria-label={t('advanced.audio.refresh')}
            title={t('advanced.audio.refresh')}
            onClick={() => void refresh()}
          >
            <IconRefresh size={18} aria-hidden="true" />
          </Button>
        </Group>
        {labelsHidden && (
          <Text size="xs" c="dimmed">
            {t('advanced.audio.labelsHidden')}
          </Text>
        )}
      </Stack>
      <Text size="sm" c="dimmed">
        {t('advanced.audio.processingHint')}
      </Text>
      <Switch
        label={t('advanced.audio.echoCancellation')}
        description={t('advanced.audio.echoCancellationHint')}
        checked={audio.echoCancellation}
        onChange={(e) => setAudio({ echoCancellation: e.currentTarget.checked })}
      />
      <Switch
        label={t('advanced.audio.noiseSuppression')}
        description={t('advanced.audio.noiseSuppressionHint')}
        checked={audio.noiseSuppression}
        onChange={(e) => setAudio({ noiseSuppression: e.currentTarget.checked })}
      />
      <Switch
        label={t('advanced.audio.autoGainControl')}
        description={t('advanced.audio.autoGainControlHint')}
        checked={audio.autoGainControl}
        onChange={(e) => setAudio({ autoGainControl: e.currentTarget.checked })}
      />
    </Stack>
  );
}

function VocabularyBlock() {
  const { t } = useTranslation('settings');
  const terms = useSettings((s) => s.userTerms);
  const stored = terms.join('\n');
  const [draft, setDraft] = useState(stored);
  useEffect(() => setDraft(stored), [stored]);
  const count = draft.split('\n').filter((l) => l.trim() !== '').length;

  const commit = () => {
    settingsStore.getState().update({ userTerms: draft.split('\n') });
    // the store trims / de-duplicates; show what was actually kept
    setDraft(settingsStore.getState().userTerms.join('\n'));
  };

  return (
    <Stack gap="xs">
      <Title order={3} size="h4">
        {t('advanced.vocabulary.title')}
      </Title>
      <Textarea
        label={t('advanced.vocabulary.label')}
        description={t('advanced.vocabulary.hint', { max: MAX_TERMS })}
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        autosize
        minRows={4}
        maxRows={12}
        autoCapitalize="off"
        spellCheck={false}
        placeholder={t('advanced.vocabulary.placeholder')}
        styles={{ input: { fontSize: 16 } }}
      />
      <Text size="xs" c="dimmed" aria-live="polite">
        {t('advanced.vocabulary.count', { count })}
      </Text>
    </Stack>
  );
}

export function AdvancedSection() {
  const blocks = advancedBlocks.useItems();
  return (
    <Stack gap="xl">
      <AudioBlock />
      <Divider />
      <VocabularyBlock />
      <Divider />
      {blocks.map((b) => (
        <Fragment key={b.id}>
          <b.component />
          <Divider />
        </Fragment>
      ))}
      <Diagnostics />
    </Stack>
  );
}
