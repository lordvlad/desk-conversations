export type DeviceLike = { deviceId: string; label: string };
export type DeviceOption = { value: string; label: string };

/** Select value that means "use the browser's default microphone" (`audio.deviceId` unset). */
export const DEFAULT_DEVICE = '__default';

export type DeviceLabels = {
  default: string;
  /** `Microphone 2` — used when the browser hides device names (no permission granted yet) */
  unnamed(n: number): string;
  /** a saved device that is not connected right now */
  missing: string;
};

/**
 * Select options for the input-device picker. Browsers return empty labels until microphone permission was granted
 * once, so unnamed devices get numbered fallbacks. A saved device that is no longer present stays selectable (and
 * visible) instead of silently falling back to the default. The pseudo device `default`/`communications` entries
 * Chrome adds are kept as the browser reports them.
 */
export function deviceOptions(devices: readonly DeviceLike[], selectedId: string | undefined, labels: DeviceLabels): DeviceOption[] {
  const out: DeviceOption[] = [{ value: DEFAULT_DEVICE, label: labels.default }];
  let n = 0;
  for (const d of devices) {
    if (d.deviceId === '') continue;
    n++;
    out.push({ value: d.deviceId, label: d.label.trim() !== '' ? d.label : labels.unnamed(n) });
  }
  if (selectedId && !out.some((o) => o.value === selectedId)) out.push({ value: selectedId, label: labels.missing });
  return out;
}
