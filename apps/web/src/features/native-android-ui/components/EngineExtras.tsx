import { Button, Select, Stack, Text } from '@mantine/core';
import { IconDatabaseCog } from '@tabler/icons-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { settingsStore } from '@dc/store';
import type { SttEngine } from '@dc/engines';
import { speechLanguageLabel } from '../../../lib/languages';
import { useSettings } from '../../../state/hooks';
import { SHERPA_ASR_MODELS, SHERPA_SPEAKER_MODELS } from '../../native-android/sherpaModels';
import { useInstalledModels, useSessionLanguage, useSpeechPack } from '../hooks';
import { pickDefaultAsrModel } from '../modelManager';
import '../native-android-ui.css';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const NONE = '__none';

/** Merges one key into the engine's stored config; `undefined` removes it (and the whole entry when empty). */
function setEngineConfigKey(engineId: string, key: string, value: string | undefined): void {
  const all = { ...settingsStore.getState().engineConfigs };
  const next = { ...(all[engineId] ?? {}) };
  if (value === undefined) delete next[key];
  else next[key] = value;
  if (Object.keys(next).length === 0) delete all[engineId];
  else all[engineId] = next;
  settingsStore.getState().update({ engineConfigs: all });
}

const labelOf = (id: string): string => [...SHERPA_ASR_MODELS, ...SHERPA_SPEAKER_MODELS].find((m) => m.id === id)?.label ?? id;

/** sherpa-onnx engine card: choose among the installed models; a link to the model manager. */
export function SherpaEngineExtra({ engine }: { engine: SttEngine }) {
  const { t } = useTranslation('android');
  const installed = useInstalledModels();
  const language = useSessionLanguage();
  const asrId = useSettings((s) => s.engineConfigs[engine.id]?.asrModelId);
  const speakerId = useSettings((s) => s.engineConfigs[engine.id]?.speakerModelId);

  const asr = installed.models.filter((m) => m.kind === 'asr').map((m) => m.id);
  const speakers = installed.models.filter((m) => m.kind === 'speaker').map((m) => m.id);
  const asrValid = typeof asrId === 'string' && asr.includes(asrId);
  const speakerValid = typeof speakerId === 'string' && speakers.includes(speakerId);

  // keep the stored choice meaningful: pick a sensible installed model when none (or a deleted one) is stored
  useEffect(() => {
    if (!installed.loaded || asrValid) return;
    const pick = pickDefaultAsrModel(asr, SHERPA_ASR_MODELS, language);
    if (pick !== asrId) setEngineConfigKey(engine.id, 'asrModelId', pick);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `asr` is derived from `installed.models`
  }, [installed.loaded, installed.models, asrValid, asrId, language, engine.id]);

  useEffect(() => {
    if (installed.loaded && speakerId !== undefined && !speakerValid) setEngineConfigKey(engine.id, 'speakerModelId', undefined);
  }, [installed.loaded, installed.models, speakerId, speakerValid, engine.id]);

  return (
    <Stack gap="sm" role="group" aria-label={t('models.title')} className="dc-android">
      {installed.loaded && asr.length === 0 ? (
        <Text size="sm">{t('engine.sherpa.noModels')}</Text>
      ) : (
        <Select
          label={t('engine.sherpa.asrModel')}
          description={t('engine.sherpa.asrModelHint')}
          data={asr.map((id) => ({ value: id, label: labelOf(id) }))}
          value={asrValid ? (asrId as string) : null}
          allowDeselect={false}
          disabled={!installed.loaded}
          comboboxProps={{ withinPortal: true }}
          styles={{ input: { minHeight: 44 } }}
          onChange={(v) => v && setEngineConfigKey(engine.id, 'asrModelId', v)}
        />
      )}
      {installed.loaded && speakers.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('engine.sherpa.noSpeakerModels')}
        </Text>
      ) : (
        <Select
          label={t('engine.sherpa.speakerModel')}
          data={[{ value: NONE, label: t('engine.sherpa.speakerNone') }, ...speakers.map((id) => ({ value: id, label: labelOf(id) }))]}
          value={speakerValid ? (speakerId as string) : NONE}
          allowDeselect={false}
          disabled={!installed.loaded}
          comboboxProps={{ withinPortal: true }}
          styles={{ input: { minHeight: 44 } }}
          onChange={(v) => v && setEngineConfigKey(engine.id, 'speakerModelId', v === NONE ? undefined : v)}
        />
      )}
      <Button
        component="a"
        href="#/settings/android"
        variant="default"
        mih={44}
        leftSection={<IconDatabaseCog size={18} aria-hidden />}
        style={{ alignSelf: 'flex-start' }}
      >
        {t('engine.sherpa.manage')}
      </Button>
    </Stack>
  );
}

/** native-speech engine card: whether the on-device pack of the session language is installed. */
export function NativeSpeechEngineExtra() {
  const { t } = useTranslation('android');
  const tr = t as unknown as Tr;
  const language = useSessionLanguage();
  const { view } = useSpeechPack(language);
  const text =
    view === 'checking'
      ? tr('engine.native.checking')
      : view === 'needsApi' || view === 'unavailable'
        ? tr(`speechPack.${view}`)
        : tr(`engine.native.${view}`);
  return (
    <Stack gap={4} className="dc-android">
      <Text size="sm" fw={600}>
        {t('engine.native.label', { language: speechLanguageLabel(language) })}
      </Text>
      <Text size="sm" role="status" aria-live="polite">
        {text}
      </Text>
      {(view === 'downloadable' || view === 'downloading') && (
        <Button component="a" href="#/settings/android" variant="default" mih={44} style={{ alignSelf: 'flex-start' }}>
          {t('engine.native.manage')}
        </Button>
      )}
    </Stack>
  );
}
