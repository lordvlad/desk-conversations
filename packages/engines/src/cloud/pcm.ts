/** Float32 [-1, 1] → PCM16 little-endian bytes (what every cloud engine in this folder sends). */
export function floatToPcm16(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(pcm.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]!));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return out;
}

export const SAMPLE_RATE = 16000;

/**
 * Aggregates the 20 ms source frames into larger chunks (providers want 50–100 ms per message) and remembers where
 * each chunk starts on the source timeline. A discontinuity (a gap or a restart) flushes the pending audio first.
 */
export class PcmChunker {
  private buf: Float32Array;
  private fill = 0;
  private start = 0;

  constructor(
    private readonly samplesPerChunk: number,
    private readonly onChunk: (pcm16: Uint8Array<ArrayBuffer>, startSample: number) => void,
  ) {
    this.buf = new Float32Array(samplesPerChunk);
  }

  push(pcm: Float32Array, startSample: number): void {
    if (this.fill > 0 && startSample !== this.start + this.fill) this.flush();
    let off = 0;
    while (off < pcm.length) {
      if (this.fill === 0) this.start = startSample + off;
      const n = Math.min(this.samplesPerChunk - this.fill, pcm.length - off);
      this.buf.set(pcm.subarray(off, off + n), this.fill);
      this.fill += n;
      off += n;
      if (this.fill === this.samplesPerChunk) this.flush();
    }
  }

  /** Emits what is pending (shorter than a full chunk). */
  flush(): void {
    if (this.fill === 0) return;
    const bytes = floatToPcm16(this.buf.subarray(0, this.fill));
    const start = this.start;
    this.fill = 0;
    this.onChunk(bytes, start);
  }
}

/** Maps a time `seconds` reported by a provider (relative to the start of its connection) onto the source timeline, in ms. */
export class ConnectionClock {
  private firstSample: number | undefined;

  /** Call with the `startSample` of the first audio sent over the connection. */
  mark(startSample: number): void {
    this.firstSample ??= startSample;
  }

  get offsetMs(): number {
    return this.firstSample === undefined ? 0 : (this.firstSample / SAMPLE_RATE) * 1000;
  }

  /** `ms` is relative to the connection's first audio sample. */
  toSourceMs(ms: number): number {
    return Math.round(this.offsetMs + ms);
  }
}
