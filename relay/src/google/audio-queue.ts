import { MAX_AUDIO_CHUNK_BYTES } from './protocol';

/**
 * Bounded FIFO of PCM16 audio between the browser WebSocket and the gRPC request stream.
 *
 * - Keeps sample alignment: an odd trailing byte of a frame is carried into the next frame, every stored
 *   piece has an even length, and splitting/dropping only happens on even offsets.
 * - Never holds more than `maxBytes`: when over the limit the OLDEST audio is dropped (the newest audio is what
 *   a live captioner needs).
 * - `take()` returns at most `chunkBytes` (default {@link MAX_AUDIO_CHUNK_BYTES}) and coalesces small frames
 *   that piled up while the gRPC stream was not writable.
 */
export class AudioQueue {
  private pieces: Uint8Array[] = [];
  private queued = 0;
  private dropped = 0;
  private carry: number | undefined;

  constructor(
    private readonly maxBytes: number,
    private readonly chunkBytes: number = MAX_AUDIO_CHUNK_BYTES,
  ) {
    if (maxBytes < 2 || chunkBytes < 2 || chunkBytes % 2 !== 0) throw new RangeError('invalid AudioQueue limits');
  }

  get bytes(): number {
    return this.queued;
  }

  /** Total bytes discarded because the queue was full. */
  get droppedBytes(): number {
    return this.dropped;
  }

  push(data: Uint8Array): void {
    let frame = data;
    if (this.carry !== undefined) {
      const joined = new Uint8Array(frame.length + 1);
      joined[0] = this.carry;
      joined.set(frame, 1);
      frame = joined;
      this.carry = undefined;
    }
    if (frame.length % 2 === 1) {
      this.carry = frame[frame.length - 1];
      frame = frame.subarray(0, frame.length - 1);
    }
    if (frame.length === 0) return;
    this.pieces.push(frame);
    this.queued += frame.length;
    this.dropOverflow();
  }

  /** Next chunk of at most `chunkBytes` bytes, or `undefined` when empty. */
  take(): Uint8Array | undefined {
    const taken: Uint8Array[] = [];
    let size = 0;
    while (size < this.chunkBytes) {
      const head = this.pieces[0];
      if (!head) break;
      const room = this.chunkBytes - size;
      if (head.length <= room) {
        taken.push(head);
        size += head.length;
        this.pieces.shift();
      } else {
        taken.push(head.subarray(0, room));
        size += room;
        this.pieces[0] = head.subarray(room);
      }
    }
    this.queued -= size;
    if (taken.length === 0) return undefined;
    if (taken.length === 1) return taken[0];
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of taken) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  private dropOverflow(): void {
    while (this.queued > this.maxBytes) {
      const head = this.pieces[0];
      if (!head) return;
      const excess = this.queued - this.maxBytes;
      if (head.length <= excess) {
        this.pieces.shift();
        this.queued -= head.length;
        this.dropped += head.length;
      } else {
        const cut = excess + (excess % 2);
        this.pieces[0] = head.subarray(cut);
        this.queued -= cut;
        this.dropped += cut;
      }
    }
  }
}
