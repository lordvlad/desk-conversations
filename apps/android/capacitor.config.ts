import type { CapacitorConfig } from '@capacitor/cli';

/**
 * The web bundle is built by `scripts/android.ts web` (BASE_PATH=/, output dist-android/) and copied into the Gradle
 * project by `cap sync`. `DC_WEBVIEW_DEBUG=1` (smoke tests) turns on chrome://inspect for the WebView.
 */
const config: CapacitorConfig = {
  appId: 'com.github.lordvlad.deskconversations',
  appName: 'Desk Conversations',
  webDir: '../../dist-android',
  server: { androidScheme: 'https' },
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: process.env.DC_WEBVIEW_DEBUG === '1',
  },
  // Cross-origin requests go through the NativeHttp plugin (platform.http), not CapacitorHttp's fetch patching.
  plugins: { CapacitorHttp: { enabled: false } },
};

export default config;
