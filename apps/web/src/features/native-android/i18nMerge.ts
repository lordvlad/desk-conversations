import i18next, { type i18n as I18n } from 'i18next';
import de from '../../locales/de/native.json';
import en from '../../locales/en/native.json';

/**
 * `native.json` is its own namespace, but its top-level `engines` and `errors` subtrees extend the app's `engines`
 * and `errors` namespaces (engine-card texts, `reasons.*`, `errors:engine.*` codes of the native engines). They are
 * merged in, never overwriting an existing key.
 */
export const MERGED_NAMESPACES = ['engines', 'errors'] as const;

type Bundles = Record<string, Record<string, unknown>>;
const DEFAULT_BUNDLES: Bundles = { en, de };

type MergeTarget = Pick<I18n, 'addResourceBundle' | 'isInitialized' | 'on' | 'off'>;

export function mergeNativeBundles(i18n: MergeTarget, bundles: Bundles = DEFAULT_BUNDLES): void {
  for (const [lng, bundle] of Object.entries(bundles)) {
    for (const ns of MERGED_NAMESPACES) {
      const subtree = bundle[ns];
      if (subtree && typeof subtree === 'object') i18n.addResourceBundle(lng, ns, subtree, true, false);
    }
  }
}

/**
 * Merges now when i18next is initialised, else on its `initialized` event. `main.tsx` imports the features before
 * `initI18n()` runs, so the event path is the normal one; it fires synchronously inside `init()` (bundled resources),
 * before the first render.
 */
export function mergeNativeBundlesWhenReady(i18n: MergeTarget = i18next, bundles: Bundles = DEFAULT_BUNDLES): void {
  if (i18n.isInitialized) {
    mergeNativeBundles(i18n, bundles);
    return;
  }
  const onInit = (): void => {
    i18n.off('initialized', onInit);
    mergeNativeBundles(i18n, bundles);
  };
  i18n.on('initialized', onInit);
}
