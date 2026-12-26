import { useState } from 'react';
import { Button } from '@mantine/core';
import { IconAdjustmentsHorizontal, IconUsers } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { SlotBoundary } from '../../components/transcript';
import { bottomBarItems } from '../../ext/live';
import { navigate } from '../../ext/router';
import { AppearancePanel } from './AppearancePanel';

/** Participants + appearance quick-panel are built in; alerts, guests, … append through `registerBottomBarItem`. */
export function BottomBar() {
  const { t } = useTranslation('live');
  const items = bottomBarItems.useItems();
  const [panel, setPanel] = useState(false);
  return (
    <nav className="dc-live-bottom" aria-label={t('bottom.label')}>
      <Button
        variant="subtle"
        mih={48}
        leftSection={<IconUsers size={22} aria-hidden="true" />}
        onClick={() => navigate('/participants')}
      >
        {t('bottom.participants')}
      </Button>
      <Button
        variant="subtle"
        mih={48}
        leftSection={<IconAdjustmentsHorizontal size={22} aria-hidden="true" />}
        aria-haspopup="dialog"
        onClick={() => setPanel(true)}
      >
        {t('bottom.appearance')}
      </Button>
      {items.map((item) => (
        <SlotBoundary key={item.id} id={item.id}>
          <item.component />
        </SlotBoundary>
      ))}
      <AppearancePanel opened={panel} onClose={() => setPanel(false)} />
    </nav>
  );
}
