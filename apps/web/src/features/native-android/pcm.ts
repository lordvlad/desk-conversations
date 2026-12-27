/**
 * PCM helpers shared by the Sherpa engine and the playback source. Wire format on the Capacitor bridge is
 * 16 kHz mono PCM16 little-endian, base64 (`pcm16Base64`).
 */

/** Float32 [-1, 1] → Int16 with clipping; writes `frame.length` samples at `out[outOffset…]`. */
export function floatToPcm16(frame: Float32Array, out: Int16Array, outOffset = 0): void {
  for (let i = 0; i < frame.length; i++) {
    const s = frame[i]!;
    // asymmetric scaling like every PCM16 codec: -1 → -32768, +1 → 32767
    out[outOffset + i] = s <= -1 ? -32768 : s >= 1 ? 32767 : Math.round(s < 0 ? s * 32768 : s * 32767);
  }
}

export function pcm16ToFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i]!;
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}

const CHUNK = 0x8000;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

/** Little-endian PCM16 → base64 (host byte order is little-endian on every Android ABI; guarded below anyway). */
export function pcm16ToBase64(pcm: Int16Array): string {
  if (LITTLE_ENDIAN) return bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i]!, true);
  return bytesToBase64(bytes);
}

export function base64ToPcm16(b64: string): Int16Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Int16Array(n);
  if (LITTLE_ENDIAN) {
    const bytes = new Uint8Array(out.buffer);
    for (let i = 0; i < n * 2; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    for (let i = 0; i < n; i++) out[i] = ((bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)) << 16) >> 16;
  }
  return out;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export { bytesToBase64 };

export type PcmBatcherOptions = {
  /** samples per batch (default 1600 = 100 ms at 16 kHz) */
  batchSamples?: number;
  /** batches that may wait while one is in flight; the oldest is dropped beyond this (default 20 = 2 s) */
  maxQueued?: number;
  /** delivers one batch (base64 PCM16); at most one call is in flight at a time, order is preserved */
  send: (pcm16Base64: string) => Promise<void>;
  /** `dropped` batches were discarded because the bridge fell behind (called once per overflow episode) */
  onOverflow?: (dropped: number) => void;
  /** a `send` rejected (the batch is lost; sending continues with the next one) */
  onSendError?: (error: unknown) => void;
};

/**
 * Float32 frames of any size → fixed 100 ms PCM16 batches → sequential async sends. `push` never awaits; when
 * the consumer is slower than real time the queue is bounded by dropping the *oldest* batches.
 */
export class PcmBatcher {
  private readonly batchSamples: number;
  private readonly maxQueued: number;
  private current: Int16Array;
  private filled = 0;
  private readonly queue: Int16Array[] = [];
  private inFlight = false;
  private overflowing = false;
  private disposed = false;
  droppedBatches = 0;

  constructor(private readonly opts: PcmBatcherOptions) {
    this.batchSamples = opts.batchSamples ?? 1600;
    this.maxQueued = Math.max(1, opts.maxQueued ?? 20);
    this.current = new Int16Array(this.batchSamples);
  }

  push(frame: Float32Array): void {
    if (this.disposed) return;
    let offset = 0;
    while (offset < frame.length) {
      const take = Math.min(frame.length - offset, this.batchSamples - this.filled);
      floatToPcm16(frame.subarray(offset, offset + take), this.current, this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.batchSamples) this.enqueue();
    }
  }

  /** Samples buffered but not yet sent (partial batch + queue). */
  get pendingSamples(): number {
    return this.filled + this.queue.length * this.batchSamples;
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    this.filled = 0;
  }

  private enqueue(): void {
    this.queue.push(this.current);
    this.current = new Int16Array(this.batchSamples);
    this.filled = 0;
    if (this.queue.length > this.maxQueued) {
      const dropped = this.queue.length - this.maxQueued;
      this.queue.splice(0, dropped);
      this.droppedBatches += dropped;
      if (!this.overflowing) {
        this.overflowing = true;
        this.opts.onOverflow?.(dropped);
      }
    }
    this.pump();
  }

  private pump(): void {
    if (this.inFlight) return;
    const next = this.queue.shift();
    if (!next) {
      this.overflowing = false;
      return;
    }
    this.inFlight = true;
    let p: Promise<void>;
    try {
      p = this.opts.send(pcm16ToBase64(next));
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      () => undefined,
      (e) => this.opts.onSendError?.(e),
    ).then(() => {
      this.inFlight = false;
      if (!this.disposed) this.pump();
    });
  }
}
