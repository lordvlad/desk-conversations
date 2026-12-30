import { IconCoin } from '@tabler/icons-react';
import { registerSettingsSection, registerTopBarItem } from '../../ext';
import { LiveCost } from './LiveCost';
import { UsageSettings } from './UsageSettings';

// Settings → Usage & costs (between Engines 20 and Alerts 25)
registerSettingsSection({
  id: 'billing',
  order: 22,
  titleKey: 'billing:title',
  descriptionKey: 'billing:description',
  icon: <IconCoin size={22} />,
  component: UsageSettings,
});

// Live view: running cost estimate of paid engines
registerTopBarItem({ id: 'billing.live', order: 30, component: LiveCost });
