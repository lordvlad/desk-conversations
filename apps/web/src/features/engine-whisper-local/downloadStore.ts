import { createStore } from 'zustand/vanilla';
import { ensureVad } from '@dc/analysis';
import { DownloadError, downloadResources, downloadTodo, type DownloadProgress, type InstalledState, type VariantRef } from '@dc/engines';

export type DownloadState =
  | { phase: 'idle' }
  | { phase: 'running'; tier: string; progress: DownloadProgress }
  | { phase: 'error'; tier: string; code: DownloadError['code'] | 'unknown' }
  | { phase: 'done'; tier: string };

/** Process-wide, so a running download survives leaving the settings page (a page reload still ends it). */
export const downloadStore = createStore<DownloadState>(() => ({ phase: 'idle' }));

const set = (next: DownloadState) => downloadStore.setState(next, true);
let running: AbortController | undefined;

/** One download at a time; a second call while one runs does nothing. */
export async function startDownload(tier: string, variants: readonly VariantRef[], installed: InstalledState): Promise<void> {
  if (running) return;
  const ctrl = new AbortController();
  running = ctrl;
  const todo = downloadTodo(variants, installed);
  set({ phase: 'running', tier, progress: { loadedBytes: 0, totalBytes: todo.reduce((n, r) => n + r.bytes, 0), file: '', fileIndex: 0, fileCount: todo.length } });
  try {
    await downloadResources(todo, { signal: ctrl.signal, onProgress: (progress) => set({ phase: 'running', tier, progress }) });
    // the speech detector must be cached too, or it is missing offline; sessions retry if this fails
    await ensureVad().catch((e) => console.warn('[whisper-local] speech detector not cached:', e));
    running = undefined;
    set({ phase: 'done', tier });
  } catch (e) {
    running = undefined;
    if (e instanceof DownloadError && e.code === 'aborted') set({ phase: 'idle' });
    else set({ phase: 'error', tier, code: e instanceof DownloadError ? e.code : 'unknown' });
  }
}

export const cancelDownload = (): void => running?.abort();

/** Forgets a finished or failed download. */
export function dismissDownload(): void {
  if (!running) set({ phase: 'idle' });
}
