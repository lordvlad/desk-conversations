import { IconBellRinging } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { BubbleContext } from '../../ext';
import { mentionStore } from './mentions';

/**
 * Bubble decoration: a small badge (icon + text, never colour alone) next to the text of a message in which the
 * user's name was heard. The bubble outline is styled from `.dc-name-hit` via `:has()` (alerts.css), so the highlight
 * follows the mention store reactively without re-rendering the transcript.
 */
export function NameHit({ segment }: BubbleContext) {
  const { t } = useTranslation('alerts');
  const hit = useStore(mentionStore, (s) => s.ids.has(segment.id));
  if (!hit) return null;
  return (
    <span className="dc-name-hit" role="img" aria-label={t('name.hitAria')}>
      <IconBellRinging size="1em" stroke={2.2} aria-hidden="true" />
      <span>{t('name.hit')}</span>
    </span>
  );
}
