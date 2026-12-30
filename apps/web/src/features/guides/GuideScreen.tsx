import { Text } from '@mantine/core';
import { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteProps } from '../../ext';
import { guides } from '../../generated/guides';
import { ScreenShell } from '../../lib/ScreenShell';
import './guide.css';

/** `#/guide/:id` — a step-by-step setup guide written in markdown (`src/guides/<lang>/<id>.md`). */
export function GuideScreen({ params }: RouteProps) {
  const { t, i18n } = useTranslation('guides');
  const guide = guides[i18n.language === 'de' ? 'de' : 'en'][params.id ?? ''];
  // opened from far down the engine list: start at the top, not at that scroll position
  useLayoutEffect(() => {
    window.scrollTo(0, 0); // braces: newer Chrome returns a promise, which React would call as cleanup
  }, [params.id]);
  return (
    <ScreenShell title={guide?.title ?? t('title')} backTo="/settings/engines">
      {guide ? (
        // build-time HTML from the repository's own markdown files, never user input
        <article className="dc-guide" dangerouslySetInnerHTML={{ __html: guide.html }} />
      ) : (
        <Text role="status">{t('missing')}</Text>
      )}
    </ScreenShell>
  );
}
