import { IconCpu } from '@tabler/icons-react';
import { registerEngine, registerEngineCardExtra, registerSettingsSection } from '../../ext';
import { createSpeechDetector } from '@dc/analysis';
import { createLocalEngine } from '@dc/engines';
import { LocalEngineCardExtra } from './EngineCardExtra';
import { LocalModelsSection } from './LocalModelsSection';
import { LOCAL_MODELS_SECTION, localEngineSettings } from './settings';

registerEngine(createLocalEngine({ settings: localEngineSettings, detector: () => createSpeechDetector() }));

registerSettingsSection({
  id: LOCAL_MODELS_SECTION,
  order: 22,
  titleKey: 'localModels:section.title',
  descriptionKey: 'localModels:section.description',
  icon: <IconCpu size={22} />,
  component: LocalModelsSection,
});

registerEngineCardExtra({ id: 'whisper-local-models', engineIds: ['whisper-local'], order: 10, component: LocalEngineCardExtra });
