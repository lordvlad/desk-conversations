import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { transcriptStore, type TranscriptStore } from '@dc/store';
import { speakerStore } from '../speakers/api';
import type { NameOf } from './certaintyView';

/**
 * Resolves a speaker id to a display name: roster/participant name, else "Speaker N" for a fusion cluster that has no
 * participant (yet), `new` → "new speaker", else the raw id. Re-renders only when the participants change (the speaker
 * list is read lazily: it updates twice a second and must not re-render every bubble).
 */
export function useNameOf(store: TranscriptStore = transcriptStore): NameOf {
  const { t } = useTranslation('attribution');
  const participants = useStore(store, (s) => s.participants);
  return useCallback(
    (id) => {
      if (id === 'new') return t('candidate.new');
      const p = participants[id];
      if (p) return p.name;
      const info = speakerStore.getState().speakers.find((s) => s.id === id);
      return info?.ordinal !== undefined ? t('candidate.cluster', { n: info.ordinal }) : id;
    },
    [participants, t],
  );
}
