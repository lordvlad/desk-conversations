/** Settings extras (`settingsStore.getExtra`) owned by this feature. */
export const EXTRA_FOREGROUND_SERVICE = 'android.foregroundService';
export const EXTRA_KEEP_SCREEN_ON = 'android.keepScreenOn';
export const DEFAULT_FOREGROUND_SERVICE = true;
export const DEFAULT_KEEP_SCREEN_ON = false;

/** Message of an unknown thrown value (Capacitor rejects with `Error`-likes carrying `.code`). */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'object' && e !== null && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}

export function errorCode(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const code = (e as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}
