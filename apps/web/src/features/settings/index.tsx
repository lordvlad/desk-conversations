import { IconAdjustments, IconLock, IconPalette, IconPlugConnected, IconTool } from '@tabler/icons-react';
import { registerRoute, registerSettingsSection } from '../../ext';
import { AdvancedSection } from './AdvancedSection';
import { AppearanceSection } from './AppearanceSection';
import { EnginesSection } from './EnginesSection';
import { GeneralSection } from './GeneralSection';
import { PrivacySection } from './PrivacySection';
import { SettingsRoute } from './SettingsRoute';

registerRoute({ id: 'settings', path: '/settings/:section?', component: SettingsRoute, chromeless: true, titleKey: 'settings:title' });

// Built-in sections use orders 10, 20, 30 … (Alerts registers at 25).
registerSettingsSection({
  id: 'general',
  order: 10,
  titleKey: 'settings:sections.general.title',
  descriptionKey: 'settings:sections.general.description',
  icon: <IconAdjustments size={22} />,
  component: GeneralSection,
});
registerSettingsSection({
  id: 'engines',
  order: 20,
  titleKey: 'settings:sections.engines.title',
  descriptionKey: 'settings:sections.engines.description',
  icon: <IconPlugConnected size={22} />,
  component: EnginesSection,
});
registerSettingsSection({
  id: 'appearance',
  order: 30,
  titleKey: 'settings:sections.appearance.title',
  descriptionKey: 'settings:sections.appearance.description',
  icon: <IconPalette size={22} />,
  component: AppearanceSection,
});
registerSettingsSection({
  id: 'privacy',
  order: 40,
  titleKey: 'settings:sections.privacy.title',
  descriptionKey: 'settings:sections.privacy.description',
  icon: <IconLock size={22} />,
  component: PrivacySection,
});
registerSettingsSection({
  id: 'advanced',
  order: 50,
  titleKey: 'settings:sections.advanced.title',
  descriptionKey: 'settings:sections.advanced.description',
  icon: <IconTool size={22} />,
  component: AdvancedSection,
});
