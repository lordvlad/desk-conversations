import { Text } from '@mantine/core';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import './appearance-preview.css';

const speakerStyle = (i: number): CSSProperties =>
  ({ '--pv-bg': `var(--dc-speaker-${i}-bg)`, '--pv-fg': `var(--dc-speaker-${i}-fg)` }) as CSSProperties;

/**
 * Sample transcript for the appearance editor. It has no React state tied to the appearance: every variation is
 * selected by CSS from the `--dc-*` variables and `data-dc-*` attributes on `<html>`, exactly like the real transcript,
 * so slider changes never re-render it. The content is purely illustrative: one image with a text alternative.
 */
export function Preview({ className }: { className?: string }) {
  const { t } = useTranslation('appearance');
  return (
    <div className={`dc-preview${className ? ` ${className}` : ''}`} role="img" aria-label={t('preview.alt')}>
      <div className="dc-preview-body">
        <div className="dc-pv-list">
          <div className="dc-pv-turn" data-side="left" style={speakerStyle(0)}>
            <div className="dc-pv-head">
              <span className="dc-pv-name">{t('preview.anna')}</span>
              <span className="dc-pv-time dc-pv-time-turn">10:42</span>
            </div>
            <div className="dc-pv-bubble">
              <span className="dc-pv-text">{t('preview.line1')}</span>
              <span className="dc-pv-time dc-pv-time-bubble">10:42</span>
            </div>
            <div className="dc-pv-bubble">
              <span className="dc-pv-text">
                {t('preview.line2a')} <span className="dc-pv-lowconf">{t('preview.lowConfidence')}</span> {t('preview.line2b')}
              </span>
              <span className="dc-pv-time dc-pv-time-bubble">10:43</span>
            </div>
          </div>
          <div className="dc-pv-turn" data-side="right" style={speakerStyle(1)}>
            <div className="dc-pv-head">
              <span className="dc-pv-name">{t('preview.ben')}</span>
              <span className="dc-pv-time dc-pv-time-turn">10:43</span>
            </div>
            <div className="dc-pv-bubble">
              <span className="dc-pv-text">{t('preview.line3')}</span>
              <span className="dc-pv-time dc-pv-time-bubble">10:43</span>
            </div>
            <div className="dc-pv-bubble dc-pv-interim">
              <span className="dc-pv-text">{t('preview.interim')}</span>
            </div>
            <Text className="dc-pv-interim-hidden-note" size="xs">
              {t('preview.interimHidden')}
            </Text>
          </div>
        </div>
        <div className="dc-pv-big">
          <p className="dc-pv-big-text">
            <span className="dc-pv-big-line">{t('preview.bigLine1')}</span> <span className="dc-pv-big-line">{t('preview.bigLine2')}</span>{' '}
            <span className="dc-pv-big-line">{t('preview.bigLine3')}</span>
          </p>
          <Text size="xs" className="dc-pv-big-note">
            {t('preview.scaled')}
          </Text>
        </div>
      </div>
    </div>
  );
}
