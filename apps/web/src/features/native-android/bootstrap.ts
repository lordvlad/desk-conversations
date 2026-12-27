import { registerEngine } from '@dc/engines';
import { setKeyProvider } from '@dc/store';
import { setPlatform } from '@dc/platform';
import { mergeNativeBundlesWhenReady } from './i18nMerge';
import { getInstalledModelsState, installedAsrModelIds, refreshInstalledModels, subscribeInstalledModels } from './installedModels';
import { createKeystoreKeyProvider } from './keystoreProvider';
import { nativeSpeechEngine } from './nativeEngines/nativeSpeech';
import { sherpaEngine } from './nativeEngines/sherpa';
import { createNativePlatform } from './nativePlatform';
import { probeNativeFlags, publishNativeFlags } from './runtimeFlags';

/**
 * Wires the Capacitor Android implementations into the shared packages. Runs before the first render (the feature
 * `index.ts` awaits it); everything that needs the native bridge to answer happens afterwards, in the background.
 */
export function installNativeAndroid(): void {
  setPlatform(createNativePlatform());
  setKeyProvider(createKeystoreKeyProvider());
  // synchronous values first (nativeGoogleStt: true); the probes below refine them
  publishNativeFlags({});
  mergeNativeBundlesWhenReady();
  registerEngine(nativeSpeechEngine);
  registerEngine(sherpaEngine);

  subscribeInstalledModels(() => publishNativeFlags({ sherpaAsrModelIds: installedAsrModelIds(getInstalledModelsState()) }));
  void probeNativeFlags().then(publishNativeFlags);
  void refreshInstalledModels();
}
