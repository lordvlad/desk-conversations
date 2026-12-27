import type { SttEvent } from './types';

type Emit = (ev: SttEvent) => void;
type InterimExtra = { t0?: number; t1?: number; providerSpeaker?: string };
type FinalExtra = InterimExtra & { words?: Extract<SttEvent, { type: 'final' }>['words']; confidence?: number };

/**
 * Bookkeeping for segments an adapter has shown as *interim*. The session turns every `interim`/`final` pair with
 * the same `segKey` into one bubble, so when an interim can never be finalised (the provider drops the chunk, the
 * link dies mid-sentence, diarization re-splits a chunk) the adapter must **retract** it: a `final` with empty text
 * (the transcript view hides empty segments). `final()` of a key that was never shown and has no text is skipped.
 */
export class OpenSegments {
  private readonly open = new Set<string>();

  constructor(private readonly emit: Emit) {}

  interim(segKey: string, text: string, extra: InterimExtra = {}): void {
    this.open.add(segKey);
    this.emit({ type: 'interim', segKey, text, ...extra });
  }

  final(segKey: string, text: string, extra: FinalExtra = {}): void {
    const wasOpen = this.open.delete(segKey);
    if (text.trim() === '' && !wasOpen) return;
    this.emit({ type: 'final', segKey, text, ...extra });
  }

  /** Empties an interim segment (no-op when `segKey` isn't open). */
  retract(segKey: string): void {
    if (this.open.delete(segKey)) this.emit({ type: 'final', segKey, text: '' });
  }

  retractAll(): void {
    for (const key of [...this.open]) this.retract(key);
  }

  has(segKey: string): boolean {
    return this.open.has(segKey);
  }

  keys(): string[] {
    return [...this.open];
  }
}
