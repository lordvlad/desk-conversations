import type { ComponentType } from 'react';
import { createRegistry, type RegistryItem } from './registry';

export type AppHostDef = RegistryItem & {
  /**
   * Rendered once, for the whole app lifetime, inside `MantineProvider` next to the routed screen. For things that
   * can appear on any screen regardless of the route: modal dialogs raised by non-UI code (the vault unlock prompt),
   * global key handlers, portals. Takes no props.
   */
  component: ComponentType;
};

export const appHosts = createRegistry<AppHostDef>();
export const registerAppHost = appHosts.register;
