import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useTranslation } from 'react-i18next';
import { useSettings } from '../../state/hooks';
import { selectBigCaption, type BigCaptionSelection, type CaptionSeg } from './bigCaptionSelect';
import { NameChip, useSpeakerStyle } from './parts';
import { useTranscriptEnv } from './context';

/**
 * Big-caption mode (§7.2): the last 1–3 lines of the current turn in huge type, bottom-anchored in a box of
 * exactly `--dc-big-lines` lines (overflow hidden, so the newest text is always the visible one).
 */
export function BigCaption() {
  const { store, language } = useTranscriptEnv();
  const { t } = useTranslation('live');
  const hideInterim = useSettings((s) => s.appearance.interimStyle === 'hidden');
  const caption = useStore(
    store,
    useShallow((s): Partial<BigCaptionSelection> => {
      const at = (i: number): CaptionSeg | undefined => {
        const ref = s.timeline[i];
        return ref?.kind === 'segment' ? s.segments[ref.id] : undefined;
      };
      return selectBigCaption(s.timeline.length, at, { hideInterim }) ?? {};
    }),
  );
  const participant = useStore(store, (s) => (caption.speakerId ? s.participants[caption.speakerId] : undefined));
  const style = useSpeakerStyle(participant);
  if (caption.text === undefined) return null;
  return (
    <div className="dc-big" style={style} data-unknown={participant ? undefined : 'true'} role="group" aria-label={t('big.label')}>
      <div className="dc-big-head">
        <NameChip participant={participant} />
      </div>
      <div className="dc-big-box">
        <p className="dc-big-text dc-text" lang={language} data-final={caption.interim ? 'false' : 'true'}>
          {caption.text}
        </p>
      </div>
    </div>
  );
}
