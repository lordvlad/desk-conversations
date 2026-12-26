import { useCallback, useMemo } from 'react';
import { Menu } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { bubbleActions, type BubbleContext } from '../../ext/live';
import type { BubbleMenuRequest } from './useBubbleTrigger';
import { useTranscriptEnv } from './context';

/**
 * Long-press / right-click menu of a bubble. Lists the registered `bubbleActions` (built-ins: copy, assign to
 * speaker; add-ons append). Anchored at the press point through a 1×1 fixed element, so it works for touch
 * positions and for keyboard opens alike.
 */
export function BubbleMenu({ request, onClose }: { request: BubbleMenuRequest | null; onClose(): void }) {
  const { store } = useTranscriptEnv();
  const { t } = useTranslation('live');
  const actions = bubbleActions.useItems();

  const ctx = useMemo((): BubbleContext | undefined => {
    if (!request) return undefined;
    const s = store.getState();
    const segment = s.segments[request.segmentId];
    if (!segment) return undefined;
    return { segment, participant: segment.speakerId ? s.participants[segment.speakerId] : undefined };
  }, [request, store]);

  const visible = useMemo(() => {
    if (!ctx) return [];
    return actions.filter((a) => {
      try {
        return a.visible ? a.visible(ctx) : true;
      } catch (error) {
        console.error(`[live] bubble action "${a.id}" visibility failed`, error);
        return false;
      }
    });
  }, [actions, ctx]);

  const close = useCallback(() => {
    onClose();
    request?.restoreFocus?.focus();
  }, [onClose, request]);

  const opened = ctx !== undefined && visible.length > 0;
  return (
    <Menu
      opened={opened}
      onClose={close}
      position="bottom-start"
      offset={4}
      shadow="md"
      width={260}
      withinPortal
      loop
      closeOnItemClick={false}
      transitionProps={{ duration: 0 }}
    >
      <Menu.Target>
        <span className="dc-menu-anchor" style={{ left: request?.x ?? 0, top: request?.y ?? 0 }} />
      </Menu.Target>
      <Menu.Dropdown className="dc-bubble-menu" aria-label={t('menu.title')}>
        <Menu.Label>
          {ctx?.participant?.name ?? t('speaker.unknown')}
        </Menu.Label>
        {ctx
          ? visible.map((action) => (
              <Menu.Item
                key={action.id}
                leftSection={action.icon}
                closeMenuOnClick={false}
                onClick={() => {
                  try {
                    void Promise.resolve(action.run({ ...ctx, close })).catch((error: unknown) =>
                      console.error(`[live] action "${action.id}" failed`, error),
                    );
                  } catch (error) {
                    console.error(`[live] action "${action.id}" failed`, error);
                  }
                }}
              >
                {t(action.labelKey as 'menu.title')}
              </Menu.Item>
            ))
          : null}
      </Menu.Dropdown>
    </Menu>
  );
}
