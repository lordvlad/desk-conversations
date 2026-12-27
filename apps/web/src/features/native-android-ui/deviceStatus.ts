export type DeviceInfo = {
  apiLevel?: number;
  recognizerAvailable?: boolean;
  onDeviceAvailable?: boolean;
  hardwareBacked?: boolean;
  playbackSupported?: boolean;
};

export type StatusRowId = 'apiLevel' | 'recognizer' | 'onDevice' | 'keystore' | 'playback';
export type StatusValue = { kind: 'number'; value: number } | { kind: 'bool'; value: boolean } | { kind: 'unknown' };
export type StatusRow = { id: StatusRowId; value: StatusValue };

const bool = (v: boolean | undefined): StatusValue => (v === undefined ? { kind: 'unknown' } : { kind: 'bool', value: v });

/** Rows of the read-only "This device" list, in display order. Unknown = the plugin call failed. */
export function statusRows(info: DeviceInfo): StatusRow[] {
  return [
    { id: 'apiLevel', value: info.apiLevel === undefined ? { kind: 'unknown' } : { kind: 'number', value: info.apiLevel } },
    { id: 'recognizer', value: bool(info.recognizerAvailable) },
    { id: 'onDevice', value: bool(info.onDeviceAvailable) },
    { id: 'keystore', value: bool(info.hardwareBacked) },
    { id: 'playback', value: bool(info.playbackSupported) },
  ];
}

export type DeviceProbes = {
  recognizer(): Promise<{ available: boolean; onDevice: boolean; apiLevel: number }>;
  keystore(): Promise<{ hardwareBacked: boolean }>;
  playback(): Promise<{ supported: boolean; apiLevel: number }>;
};

/** Asks every plugin independently, so one failing plugin only blanks its own rows. */
export async function loadDeviceInfo(p: DeviceProbes): Promise<DeviceInfo> {
  const [recognizer, keystore, playback] = await Promise.allSettled([p.recognizer(), p.keystore(), p.playback()]);
  const info: DeviceInfo = {};
  if (recognizer.status === 'fulfilled') {
    info.recognizerAvailable = recognizer.value.available;
    info.onDeviceAvailable = recognizer.value.onDevice;
    info.apiLevel = recognizer.value.apiLevel;
  }
  if (keystore.status === 'fulfilled') info.hardwareBacked = keystore.value.hardwareBacked;
  if (playback.status === 'fulfilled') {
    info.playbackSupported = playback.value.supported;
    info.apiLevel ??= playback.value.apiLevel;
  }
  return info;
}
