import { Button } from '@mantine/core';
import { IconChartDots } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { navigate } from '../../ext/router';
import { ATTRIBUTION_ROUTE } from './constants';
import { useDebugPanelOn } from './settings';

/** Live bottom bar entry to the session debug panel; only present while the debug setting is on. */
export function DebugBarButton() {
  const { t } = useTranslation('attribution');
  const on = useDebugPanelOn();
  if (!on) return null;
  return (
    <Button variant="subtle" mih={48} leftSection={<IconChartDots size={22} aria-hidden="true" />} onClick={() => navigate(ATTRIBUTION_ROUTE)}>
      {t('bar.debug')}
    </Button>
  );
}
