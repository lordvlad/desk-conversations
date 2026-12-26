import type { ReactNode } from 'react';
import { ActionIcon, Button } from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle, IconX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

export type LiveBannerProps = {
  /** `alert` is announced assertively (fatal problems); the others politely */
  tone: 'info' | 'warning' | 'alert';
  title?: string;
  children: ReactNode;
  /** primary action next to the text */
  action?: { label: string; onClick(): void };
  onDismiss?(): void;
  /** override the default icon */
  icon?: ReactNode;
};

/**
 * Non-modal banner row for the stack above the transcript. Phases that register a `banners` slot can use this
 * for visual consistency (it never overlaps the captions: it takes its own row).
 */
export function LiveBanner({ tone, title, children, action, onDismiss, icon }: LiveBannerProps) {
  const { t } = useTranslation('live');
  return (
    <div className="dc-banner" data-tone={tone} role={tone === 'alert' ? 'alert' : 'status'}>
      <span className="dc-banner-icon" aria-hidden="true">
        {icon ?? (tone === 'info' ? <IconInfoCircle size={22} /> : <IconAlertTriangle size={22} />)}
      </span>
      <div className="dc-banner-body">
        {title ? <strong className="dc-banner-title">{title}</strong> : null} <span>{children}</span>
      </div>
      {action ? (
        <Button size="sm" variant="default" mih={44} onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
      {onDismiss ? (
        <ActionIcon variant="subtle" color="gray" size={44} onClick={onDismiss} aria-label={t('banner.dismiss')}>
          <IconX size={20} aria-hidden="true" />
        </ActionIcon>
      ) : null}
    </div>
  );
}
