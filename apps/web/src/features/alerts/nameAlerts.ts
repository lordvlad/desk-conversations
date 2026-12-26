import { createNameMatcher, MentionTracker, resolveScheme, type NameMatcher } from '@dc/alerts';
import { transcriptStore } from '@dc/store';
import { i18next } from '../../i18n';
import { triggerAlert } from './alertStore';
import { getNameConfig, type NameAlertConfig } from './config';
import { VIBRATE_NAME } from './flash';
import { clearMentions, setMention } from './mentions';

type Compiled = { key: string; matcher: NameMatcher };
let compiled: Compiled | undefined;

/** The entries a config contributes to matching: the name plus the aliases. */
export const nameEntries = (c: Pick<NameAlertConfig, 'name' | 'aliases'>): string[] =>
  [c.name, ...c.aliases].map((s) => s.trim()).filter((s) => s !== '');

function matcherFor(config: NameAlertConfig, language: string | undefined): NameMatcher | undefined {
  const entries = nameEntries(config);
  if (entries.length === 0) return undefined;
  const scheme = resolveScheme(config.scheme, language);
  const key = JSON.stringify([entries, scheme, config.sensitivity]);
  if (compiled?.key !== key) compiled = { key, matcher: createNameMatcher(entries, { scheme, sensitivity: config.sensitivity }) };
  return compiled.matcher;
}

/**
 * Watches every text op of the transcript (local engines AND ops received from a host, so guests get their own alerts
 * computed on their device) and reacts to the user's name in interim and final text.
 * Returns a function that stops watching.
 */
export function startNameAlerts(): () => void {
  const tracker = new MentionTracker();
  let sessionId: string | undefined;

  const off = transcriptStore.getState().subscribeOps((op) => {
    if (op.op === 'clear' || op.op === 'snapshot') {
      tracker.reset();
      clearMentions();
      return;
    }
    if (op.op !== 'append' && op.op !== 'update' && op.op !== 'finalize') return;
    const state = transcriptStore.getState();
    if (state.session?.id !== sessionId) {
      sessionId = state.session?.id;
      tracker.reset();
      clearMentions();
    }
    const id = op.op === 'append' ? op.segment.id : op.id;
    const segment = state.segments[id];
    if (!segment) return;
    const config = getNameConfig();
    if (!config.enabled) return;
    // the user saying their own name is not a call
    if (segment.speakerId && state.participants[segment.speakerId]?.isMe) return;
    const matcher = matcherFor(config, state.session?.language);
    if (!matcher) return;
    const count = matcher.find(segment.text).length;
    if (config.highlight) setMention(id, count > 0);
    if (tracker.update(id, count, Date.now())) {
      const name = config.name || config.aliases[0] || '';
      triggerAlert({
        kind: 'name',
        label: i18next.t('alerts:name.called', { name }),
        flash: config.flash,
        vibrate: config.vibrate ? VIBRATE_NAME : false,
      });
    }
  });
  return off;
}
