import { ActionIcon, Container, Group, Title } from '@mantine/core';
import { IconArrowLeft } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './screen.css';

export type ScreenShellProps = {
  title: ReactNode;
  /** hash path of the back target (`/`, `/live`, …); omit on the root screen */
  backTo?: string;
  /** accessible name of the back button (default: "Back") */
  backLabel?: string;
  /** icon buttons etc. on the right side of the header */
  actions?: ReactNode;
  /** Mantine container size; screens stay narrow so lines remain readable */
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** the page body fills the viewport height (history detail: transcript scrolls inside) */
  fill?: boolean;
  children: ReactNode;
};

/**
 * Page chrome for the full-page screens: sticky header (back button, title, actions) + a `<main>` landmark.
 * The header uses the app tokens so it follows light/dark/high-contrast themes.
 */
export function ScreenShell({ title, backTo, backLabel, actions, size = 'sm', fill = false, children }: ScreenShellProps) {
  const { t } = useTranslation();
  return (
    <div className={fill ? 'dc-screen dc-screen--fill' : 'dc-screen'}>
      <header className="dc-screen__header">
        <Container size={size} px="md">
          <Group h={64} gap="xs" wrap="nowrap" justify="space-between">
            <Group gap="xs" wrap="nowrap" miw={0}>
              {backTo !== undefined && (
                <ActionIcon
                  component="a"
                  href={`#${backTo}`}
                  variant="subtle"
                  color="gray"
                  size={44}
                  radius="md"
                  aria-label={backLabel ?? t('back')}
                >
                  <IconArrowLeft size={24} aria-hidden />
                </ActionIcon>
              )}
              <Title order={1} size="h3" lineClamp={1}>
                {title}
              </Title>
            </Group>
            {actions && (
              <Group gap="xs" wrap="nowrap">
                {actions}
              </Group>
            )}
          </Group>
        </Container>
      </header>
      <main className="dc-screen__main">
        <Container size={size} px="md" className="dc-screen__container">
          {children}
        </Container>
      </main>
    </div>
  );
}
