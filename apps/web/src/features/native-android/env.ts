type CapacitorGlobal = { isNativePlatform?: () => boolean; getPlatform?: () => string };

/** True inside the Capacitor Android shell; false on the web (and cheap: no plugin is touched). */
export function isNativeAndroid(g: { Capacitor?: CapacitorGlobal } = globalThis as { Capacitor?: CapacitorGlobal }): boolean {
  const cap = g.Capacitor;
  return cap?.isNativePlatform?.() === true && (cap.getPlatform?.() ?? 'android') === 'android';
}
