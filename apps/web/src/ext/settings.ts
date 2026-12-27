import type { ComponentType, ReactNode } from 'react';
import type { SttEngine } from '@dc/engines';
import { createRegistry, type RegistryItem } from './registry';

export type SettingsSectionDef = RegistryItem & {
  /** i18n key `ns:key` for the section title (shown in nav + header) */
  titleKey: string;
  /** i18n key for a one-line description (optional) */
  descriptionKey?: string;
  icon?: ReactNode;
  component: ComponentType;
};

/** Settings → sections (`/settings/<id>`). Built-ins use orders 10,20,30…; later phases pick gaps (e.g. Alerts = 25). */
export const settingsSections = createRegistry<SettingsSectionDef>();
export const registerSettingsSection = settingsSections.register;

export type EngineCardExtraDef = RegistryItem & {
  /** extra controls rendered inside an engine card (credential editor, test button, model manager…) */
  component: ComponentType<{ engine: SttEngine }>;
  /** only render for these engine ids (default: all) */
  engineIds?: string[];
  /** further per-engine filter (e.g. "engine declares credential fields"); default: always */
  visible?: (engine: SttEngine, config: Record<string, unknown>) => boolean;
};
export const engineCardExtras = createRegistry<EngineCardExtraDef>();
export const registerEngineCardExtra = engineCardExtras.register;

export type AdvancedBlockDef = RegistryItem & {
  /** a self-contained block rendered in Settings → Advanced (relay URL, TURN servers, …) between Vocabulary and Diagnostics */
  component: ComponentType;
};
export const advancedBlocks = createRegistry<AdvancedBlockDef>();
export const registerAdvancedBlock = advancedBlocks.register;
