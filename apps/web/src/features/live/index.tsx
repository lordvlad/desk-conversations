import { IconCopy, IconUserEdit } from '@tabler/icons-react';
import { openAssignSpeakerDialog, showTranscriptToast } from '../../components/transcript';
import { registerBubbleAction, registerRoute } from '../../ext';
import { i18next } from '../../i18n';
import { LiveRoute } from './LiveRoute';

registerRoute({ id: 'live', path: '/live', component: LiveRoute, chromeless: true });

// Built-in bubble actions (long-press / right-click menu). Later phases append theirs, e.g. "this and following".
registerBubbleAction({
  id: 'live.copy',
  order: 10,
  labelKey: 'live:menu.copy',
  icon: <IconCopy size={18} aria-hidden="true" />,
  visible: ({ segment }) => segment.text.trim() !== '',
  run: async ({ segment, close }) => {
    close();
    try {
      await navigator.clipboard.writeText(segment.text);
      showTranscriptToast(i18next.t('live:menu.copied'));
    } catch {
      showTranscriptToast(i18next.t('live:menu.copyFailed'));
    }
  },
});

registerBubbleAction({
  id: 'live.assign',
  order: 20,
  labelKey: 'live:menu.assign',
  icon: <IconUserEdit size={18} aria-hidden="true" />,
  visible: ({ segment }) => segment.final,
  run: ({ segment, close }) => {
    close();
    openAssignSpeakerDialog(segment.id);
  },
});
