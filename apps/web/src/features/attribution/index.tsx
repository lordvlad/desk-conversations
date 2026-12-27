import { IconInfoCircle, IconMicrophone2 } from '@tabler/icons-react';
import {
  registerBanner,
  registerBottomBarItem,
  registerBubbleAction,
  registerBubbleDecoration,
  registerOverlay,
  registerParticipantAction,
  registerRoute,
  registerSettingsSection,
} from '../../ext';
import { getSpeakerRuntime } from '../speakers/api';
import { CertaintyChips, OverlayLine, bubbleCertainty } from './BubbleCertainty';
import { ATTRIBUTION_ROUTE } from './constants';
import { DebugBarButton } from './DebugBarButton';
import { DebugPanel } from './DebugPanel';
import { Inspector } from './Inspector';
import { ParticipantSpeakerActions } from './ParticipantActions';
import { QuickRoundBanner, RetrainBanner } from './RetrainBanner';
import { AttributionSettingsSection } from './SettingsSection';
import { isOverlayOn } from './settings';
import { openInspector } from './stores';

// Certainty states on bubbles: dashed border + runner-up chip (uncertain), neutral centred bubble + "?" chip (low).
registerBubbleDecoration({
  id: 'attribution.certainty',
  order: 50,
  placement: 'after-text',
  component: CertaintyChips,
  visible: ({ segment }) => bubbleCertainty(segment) !== undefined,
  bubbleProps: ({ segment }) => {
    const certainty = bubbleCertainty(segment);
    return certainty ? { data: { certainty } } : undefined;
  },
});

// Overlay mode: `Anna 0.82 · Ben 0.15 · new 0.03` under every bubble.
registerBubbleDecoration({
  id: 'attribution.overlay',
  order: 90,
  placement: 'footer',
  component: OverlayLine,
  visible: ({ segment }) => isOverlayOn() && segment.candidates.length > 0,
});

registerBubbleAction({
  id: 'attribution.why',
  order: 30,
  labelKey: 'attribution:action.why',
  icon: <IconInfoCircle size={18} aria-hidden="true" />,
  visible: ({ segment }) => segment.candidates.length > 0 || getSpeakerRuntime()?.segmentDebug(segment.id) !== undefined,
  run: ({ segment, close }) => {
    close();
    openInspector(segment.id);
  },
});

// The inspector drawer lives in the live overlay layer (portals to <body>; the layer itself ignores pointer events).
registerOverlay({ id: 'attribution.inspector', order: 90, component: Inspector });

registerBanner({ id: 'attribution.retrain', order: 10, component: RetrainBanner });
registerBanner({ id: 'attribution.quick-round', order: 11, component: QuickRoundBanner });

registerRoute({ id: 'attribution', path: ATTRIBUTION_ROUTE, component: DebugPanel, chromeless: true, titleKey: 'attribution:debug.title' });
registerBottomBarItem({ id: 'attribution.debug', order: 60, component: DebugBarButton });

registerSettingsSection({
  id: 'attribution',
  order: 55,
  titleKey: 'attribution:settings.title',
  descriptionKey: 'attribution:settings.description',
  icon: <IconMicrophone2 size={22} />,
  component: AttributionSettingsSection,
});

registerParticipantAction({ id: 'attribution.speaker', order: 40, component: ParticipantSpeakerActions });
