import { Box, Text, Title, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChevronRight } from '@tabler/icons-react';
import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { settingsSections, type RouteProps, type SettingsSectionDef } from '../../ext';
import { ScreenShell } from '../../lib/ScreenShell';
import { pickSection } from './pickSection';
import './settings.css';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const sectionHref = (id: string) => `#/settings/${encodeURIComponent(id)}`;

export function SettingsRoute({ params }: RouteProps) {
  const { t } = useTranslation(['settings', 'common']);
  const tr = t as unknown as Tr;
  const sections = settingsSections.useItems();
  const wide = useMediaQuery('(min-width: 62em)', false, { getInitialValueInEffect: false }) ?? false;
  const activeId = pickSection(sections, params.section, wide);
  const active = sections.find((s) => s.id === activeId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  // move focus to the section heading when the section changes, so screen-reader users land on the new content
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [activeId]);

  // narrow: a section page goes back to the list, the list goes back to the start screen
  const backToList = !wide && active !== undefined;

  return (
    <ScreenShell
      title={t('title')}
      size="lg"
      backTo={backToList ? '/settings' : '/'}
      backLabel={backToList ? t('backToList') : t('common:back')}
    >
      <div className="dc-settings" data-wide={wide ? '' : undefined}>
        {(wide || !active) && (
          <nav aria-label={t('navLabel')} className="dc-settings-nav">
            <ul>
              {sections.map((s) => {
                const current = s.id === activeId;
                return (
                  <li key={s.id}>
                    <UnstyledButton
                      component="a"
                      href={sectionHref(s.id)}
                      aria-current={current ? 'page' : undefined}
                      className="dc-settings-nav-item"
                      data-current={current ? '' : undefined}
                    >
                      {s.icon && (
                        <span className="dc-settings-nav-icon" aria-hidden="true">
                          {s.icon}
                        </span>
                      )}
                      <span className="dc-settings-nav-text">
                        <span className="dc-settings-nav-title">{tr(s.titleKey)}</span>
                        {!wide && s.descriptionKey && <span className="dc-settings-nav-desc">{tr(s.descriptionKey)}</span>}
                      </span>
                      {!wide && <IconChevronRight size={20} aria-hidden="true" />}
                    </UnstyledButton>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}

        {active && <SectionBody key={active.id} section={active} headingRef={headingRef} />}
        {sections.length === 0 && <Text role="status">{t('empty')}</Text>}
      </div>
    </ScreenShell>
  );
}

function SectionBody({
  section,
  headingRef,
}: {
  section: SettingsSectionDef;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useTranslation();
  const tr = t as unknown as Tr;
  const Body = section.component;
  return (
    <section aria-labelledby="dc-settings-section-title" className="dc-settings-content">
      <Box mb="lg">
        <Title order={2} id="dc-settings-section-title" tabIndex={-1} ref={headingRef} className="dc-settings-section-title">
          {tr(section.titleKey)}
        </Title>
        {section.descriptionKey && (
          <Text size="sm" c="dimmed">
            {tr(section.descriptionKey)}
          </Text>
        )}
      </Box>
      <Body />
    </section>
  );
}
