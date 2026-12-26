import { describe, expect, test } from 'bun:test';
import { DEFAULT_DEVICE, deviceOptions } from './audioDevices';

const labels = { default: 'Default', unnamed: (n: number) => `Mic ${n}`, missing: 'Not connected' };

describe('deviceOptions', () => {
  test('default first, then devices with their labels', () => {
    expect(deviceOptions([{ deviceId: 'a', label: 'USB mic' }], undefined, labels)).toEqual([
      { value: DEFAULT_DEVICE, label: 'Default' },
      { value: 'a', label: 'USB mic' },
    ]);
  });
  test('numbers devices with hidden labels (no permission yet)', () => {
    const opts = deviceOptions(
      [
        { deviceId: 'a', label: '' },
        { deviceId: 'b', label: '  ' },
      ],
      undefined,
      labels,
    );
    expect(opts.map((o) => o.label)).toEqual(['Default', 'Mic 1', 'Mic 2']);
  });
  test('skips devices without an id', () => {
    expect(deviceOptions([{ deviceId: '', label: 'x' }], undefined, labels)).toHaveLength(1);
  });
  test('keeps a saved but disconnected device selectable', () => {
    const opts = deviceOptions([{ deviceId: 'a', label: 'A' }], 'gone', labels);
    expect(opts.at(-1)).toEqual({ value: 'gone', label: 'Not connected' });
    expect(deviceOptions([{ deviceId: 'a', label: 'A' }], 'a', labels)).toHaveLength(2);
  });
});
