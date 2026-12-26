/**
 * Message framing for RTCDataChannel text messages. Browsers differ in `maxMessageSize` (Firefox/Safari are
 * conservative), and the host sends whole-session snapshots, so large JSON strings are split into numbered chunks.
 *
 *   `0<payload>`                       whole message
 *   `1<id>:<index>/<count>:<piece>`    chunk of a larger message
 */

export const MAX_FRAME_CHARS = 8000;

export function frameMessage(text: string, nextId: () => string, maxChars = MAX_FRAME_CHARS): string[] {
  if (text.length <= maxChars) return [`0${text}`];
  const id = nextId();
  const count = Math.ceil(text.length / maxChars);
  const frames: string[] = [];
  for (let i = 0; i < count; i++) frames.push(`1${id}:${i}/${count}:${text.slice(i * maxChars, (i + 1) * maxChars)}`);
  return frames;
}

/** Reassembles frames; returns the full message when complete, otherwise `undefined`. Incomplete messages expire. */
export class Deframer {
  private partial = new Map<string, { pieces: (string | undefined)[]; have: number; at: number }>();

  constructor(private maxPartial = 16, private now: () => number = Date.now) {}

  push(frame: string): string | undefined {
    const kind = frame[0];
    if (kind === '0') return frame.slice(1);
    if (kind !== '1') return undefined;
    const m = /^1([A-Za-z0-9_-]{1,24}):(\d{1,6})\/(\d{1,6}):/.exec(frame);
    if (!m) return undefined;
    const [head, id, iStr, nStr] = m as unknown as [string, string, string, string];
    const i = Number(iStr);
    const n = Number(nStr);
    if (n < 1 || i >= n || n > 100_000) return undefined;
    let p = this.partial.get(id);
    if (!p) {
      if (this.partial.size >= this.maxPartial) {
        const oldest = [...this.partial.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) this.partial.delete(oldest[0]);
      }
      p = { pieces: new Array(n), have: 0, at: this.now() };
      this.partial.set(id, p);
    }
    if (p.pieces.length !== n) return undefined;
    if (p.pieces[i] === undefined) {
      p.pieces[i] = frame.slice(head.length);
      p.have++;
    }
    if (p.have < n) return undefined;
    this.partial.delete(id);
    return p.pieces.join('');
  }
}
