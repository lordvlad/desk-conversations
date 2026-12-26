import { YAMNET_HOP_SAMPLES, YAMNET_WINDOW_SAMPLES } from './constants';

export type AudioWindow = {
  samples: Float32Array;
  /** absolute sample index (since the assembler started) one past the window's last sample */
  endSample: number;
  rms: number;
};

/**
 * Cuts a continuous 16 kHz stream into overlapping YAMNet windows: the first after 15 600 samples, then one every
 * 7 800. Frames may have any size.
 */
export class WindowAssembler {
  private acc = new Float32Array(0);
  /** absolute index of acc[0] */
  private accStart = 0;

  constructor(private onWindow: (w: AudioWindow) => void) {}

  push(frame: Float32Array): void {
    if (frame.length === 0) return;
    const next = new Float32Array(this.acc.length + frame.length);
    next.set(this.acc, 0);
    next.set(frame, this.acc.length);
    this.acc = next;
    while (this.acc.length >= YAMNET_WINDOW_SAMPLES) {
      const samples = this.acc.slice(0, YAMNET_WINDOW_SAMPLES);
      this.onWindow({ samples, endSample: this.accStart + YAMNET_WINDOW_SAMPLES, rms: rms(samples) });
      this.acc = this.acc.slice(YAMNET_HOP_SAMPLES);
      this.accStart += YAMNET_HOP_SAMPLES;
    }
  }

  reset(): void {
    this.acc = new Float32Array(0);
    this.accStart = 0;
  }
}

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += (samples[i] as number) ** 2;
  return Math.sqrt(sum / samples.length);
}
