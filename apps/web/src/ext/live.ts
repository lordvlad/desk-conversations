import type { ComponentType, ReactNode } from 'react';
import type { Participant, Segment } from '@dc/core';
import { createRegistry, type RegistryItem } from './registry';

/** Components in the plain slots take no props — read state through hooks (`useSessionStatus`, `useTranscript`, …). */
export type LiveSlotDef = RegistryItem & { component: ComponentType };

/** Items in the minimal top bar (status dot, latency, meters, pause are built in; these are appended). */
export const topBarItems = createRegistry<LiveSlotDef>();
/** Items in the bottom bar (participants + appearance buttons are built in; alerts/guests/etc. append). */
export const bottomBarItems = createRegistry<LiveSlotDef>();
/** Non-modal banners stacked above the transcript (re-training suggestion, consent reminder, …). Never cover captions. */
export const banners = createRegistry<LiveSlotDef>();
/** Full-screen overlays layered over the live view (name-called flash, …). Must be pointer-events: none unless interactive. */
export const overlays = createRegistry<LiveSlotDef>();

export type BubbleContext = { segment: Segment; participant: Participant | undefined };

export type BubbleDecorationDef = RegistryItem & {
  /** where inside the bubble the component renders */
  placement: 'header' | 'before-text' | 'after-text' | 'footer';
  component: ComponentType<BubbleContext>;
  /** return false to skip this decoration for the segment (cheap, called during render) */
  visible?(ctx: BubbleContext): boolean;
  /** optional bubble-level styling hooks: extra class names and `data-*` attributes (CSS can then style e.g. `[data-certainty=uncertain]`) */
  bubbleProps?(ctx: BubbleContext): { className?: string; data?: Record<string, string | undefined> } | undefined;
};
export const bubbleDecorations = createRegistry<BubbleDecorationDef>();

export type BubbleActionDef = RegistryItem & {
  /** i18n key `ns:key` */
  labelKey: string;
  icon?: ReactNode;
  visible?(ctx: BubbleContext): boolean;
  /** `close()` closes the long-press menu */
  run(ctx: BubbleContext & { close(): void }): void | Promise<void>;
};
/** Long-press / right-click bubble menu actions. */
export const bubbleActions = createRegistry<BubbleActionDef>();

export const registerTopBarItem = topBarItems.register;
export const registerBottomBarItem = bottomBarItems.register;
export const registerBanner = banners.register;
export const registerOverlay = overlays.register;
export const registerBubbleDecoration = bubbleDecorations.register;
export const registerBubbleAction = bubbleActions.register;
