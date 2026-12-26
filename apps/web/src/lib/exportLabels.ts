import type { TFunction } from 'i18next';
import type { ExportLabels } from '@dc/store';

/** Localized strings the (i18n-free) store export needs: headers, fallbacks, speaker placeholder. */
export function exportLabels(t: TFunction<'export'>): ExportLabels {
  return {
    title: t('labels.title'),
    date: t('labels.date'),
    language: t('labels.language'),
    engine: t('labels.engine'),
    participants: t('labels.participants'),
    unknownSpeaker: t('labels.unknownSpeaker'),
    sound: t('labels.sound'),
    duration: t('labels.duration'),
  };
}
