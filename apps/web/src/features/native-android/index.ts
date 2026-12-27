import { isNativeAndroid } from './env';

// Only the Capacitor shell pulls in the native bindings (a separate chunk); on the web this module does nothing.
if (isNativeAndroid()) {
  const { installNativeAndroid } = await import('./bootstrap');
  installNativeAndroid();
}
