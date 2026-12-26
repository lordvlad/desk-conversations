import { Badge } from '@mantine/core';
import {
  IconBolt,
  IconClockHour4,
  IconDeviceMobile,
  IconHourglassHigh,
  IconKey,
  IconServer,
  IconUserOff,
  IconUserShield,
  IconUsers,
  IconUsersGroup,
  IconWifiOff,
  type Icon,
} from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { CapabilityBadge } from '@dc/engines';
import { BADGE_TONE, type BadgeTone } from './engineInfo';

const ICONS: Record<CapabilityBadge, Icon> = {
  offline: IconWifiOff,
  speakerLabels: IconUsers,
  needsKey: IconKey,
  needsOAuth: IconUserShield,
  needsRelay: IconServer,
  appOnly: IconDeviceMobile,
  interim: IconBolt,
  guests: IconUsersGroup,
  noGuests: IconUserOff,
  wordTimestamps: IconClockHour4,
  sessionLimit: IconHourglassHigh,
};

const COLOR: Record<BadgeTone, string> = { good: 'teal', warn: 'orange', neutral: 'gray' };

export function CapabilityBadgeChip({ id, params }: { id: CapabilityBadge; params?: Record<string, unknown> }) {
  const { t } = useTranslation('engines');
  const Ico = ICONS[id];
  const tone = BADGE_TONE[id];
  const key = `badges.${id}` as const;
  return (
    <Badge
      variant={tone === 'neutral' ? 'outline' : 'light'}
      color={COLOR[tone]}
      size="md"
      radius="sm"
      leftSection={<Ico size={14} aria-hidden="true" />}
      styles={{ root: { textTransform: 'none', fontWeight: 600 } }}
    >
      {(t as unknown as (k: string, o?: Record<string, unknown>) => string)(key, params)}
    </Badge>
  );
}
