import { createStore, type StoreApi } from 'zustand/vanilla';
import { errorCode, errorMessage } from './native';

export type ModelFile = { name: string; url: string; bytes: number };
export type ModelKind = 'asr' | 'speaker';
/** What the manager needs from a catalog entry (structurally satisfied by `SherpaModelEntry`). */
export type CatalogModel = {
  id: string;
  kind: ModelKind;
  label: string;
  description?: string;
  languages: readonly string[];
  files: readonly (ModelFile & { sha256: string })[];
  bytes: number;
};

export type DownloadErrorCode = 'checksum' | 'network' | 'space' | 'cancelled' | 'unknown' | 'delete';

export type ModelOpState =
  | { phase: 'idle' }
  | { phase: 'downloading'; fraction: number; loaded: number; total: number; fileIndex: number; fileCount: number; cancelling: boolean }
  | { phase: 'deleting' }
  | { phase: 'error'; code: DownloadErrorCode; message?: string }
  /** one-shot outcome shown as a status line until the next action */
  | { phase: 'done'; outcome: 'installed' | 'deleted' };

export type ModelOps = Readonly<Record<string, ModelOpState>>;

export type ModelOpAction =
  | { type: 'downloadStarted'; id: string; total: number }
  | { type: 'progress'; id: string; fraction: number; loaded: number; total: number; fileIndex: number; fileCount: number }
  | { type: 'cancelRequested'; id: string }
  | { type: 'downloadSucceeded'; id: string }
  | { type: 'downloadFailed'; id: string; code: DownloadErrorCode; message?: string }
  | { type: 'deleteStarted'; id: string }
  | { type: 'deleteSucceeded'; id: string }
  | { type: 'deleteFailed'; id: string; message: string }
  | { type: 'dismiss'; id: string };

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Pure state machine of per-model operations (download lifecycle, delete). */
export function modelOpsReducer(state: ModelOps, a: ModelOpAction): ModelOps {
  const cur = state[a.id] ?? { phase: 'idle' };
  const set = (next: ModelOpState | undefined): ModelOps => {
    const { [a.id]: _drop, ...rest } = state;
    return next && next.phase !== 'idle' ? { ...rest, [a.id]: next } : rest;
  };
  switch (a.type) {
    case 'downloadStarted':
      if (cur.phase === 'downloading' || cur.phase === 'deleting') return state;
      return set({ phase: 'downloading', fraction: 0, loaded: 0, total: a.total, fileIndex: 0, fileCount: 1, cancelling: false });
    case 'progress':
      // late events after cancel/failure are ignored
      if (cur.phase !== 'downloading') return state;
      return set({
        phase: 'downloading',
        fraction: Math.max(cur.fraction, clamp01(a.fraction)),
        loaded: a.loaded,
        total: a.total,
        fileIndex: a.fileIndex,
        fileCount: a.fileCount,
        cancelling: cur.cancelling,
      });
    case 'cancelRequested':
      return cur.phase === 'downloading' ? set({ ...cur, cancelling: true }) : state;
    case 'downloadSucceeded':
      return set({ phase: 'done', outcome: 'installed' });
    case 'downloadFailed':
      return set({ phase: 'error', code: a.code, ...(a.message ? { message: a.message } : {}) });
    case 'deleteStarted':
      return cur.phase === 'downloading' || cur.phase === 'deleting' ? state : set({ phase: 'deleting' });
    case 'deleteSucceeded':
      return set({ phase: 'done', outcome: 'deleted' });
    case 'deleteFailed':
      return set({ phase: 'error', code: 'delete', message: a.message });
    case 'dismiss':
      return cur.phase === 'downloading' || cur.phase === 'deleting' ? state : set(undefined);
  }
}

/** Plugin reject code → i18n key suffix of `android:models.errors.*`. */
export function downloadErrorCode(e: unknown): DownloadErrorCode {
  const code = errorCode(e);
  return code === 'checksum' || code === 'network' || code === 'space' || code === 'cancelled' ? code : 'unknown';
}

export type DownloadProgressEvent = { id: string; file: string; loaded: number; total: number; fileIndex: number; fileCount: number };

/**
 * Overall fraction over all files of a model. The plugin reports bytes of the current file only, so finished files
 * are counted from the catalog sizes. The file is located by name (robust against 0- or 1-based indices).
 */
export function overallProgress(
  files: readonly { name: string; bytes: number }[],
  e: DownloadProgressEvent,
): { fraction: number; loaded: number; total: number; fileIndex: number; fileCount: number } {
  const total = files.reduce((n, f) => n + f.bytes, 0);
  const byName = files.findIndex((f) => f.name === e.file);
  const index = byName >= 0 ? byName : Math.min(Math.max(e.fileIndex, 0), Math.max(files.length - 1, 0));
  const before = files.slice(0, index).reduce((n, f) => n + f.bytes, 0);
  const current = files[index];
  const currentBytes = current ? Math.min(e.loaded, Math.max(current.bytes, e.total)) : e.loaded;
  const loaded = before + Math.max(0, currentBytes);
  return { fraction: total > 0 ? clamp01(loaded / total) : 0, loaded: Math.min(loaded, total), total, fileIndex: index, fileCount: files.length };
}

/** Host name of the download source for the consent dialog (`huggingface.co`). */
export function sourceHost(model: { files: readonly { url: string }[] }): string {
  const hosts = new Set<string>();
  for (const f of model.files) {
    try {
      hosts.add(new URL(f.url).host);
    } catch {
      // malformed catalog urls never reach the plugin; ignore here
    }
  }
  return [...hosts].join(', ');
}

/** Native side of the model manager (`SherpaOnnxEngine` subset). */
export type ModelApi = {
  downloadModel(o: { id: string; kind: ModelKind; files: { name: string; url: string; sha256: string; bytes: number }[] }): Promise<void>;
  cancelDownload(o: { id: string }): Promise<void>;
  deleteModel(o: { id: string }): Promise<void>;
  addListener(ev: 'downloadProgress', cb: (e: DownloadProgressEvent) => void): Promise<{ remove(): Promise<void> }>;
};

export type ModelController = {
  store: StoreApi<ModelOps>;
  download(model: CatalogModel): Promise<void>;
  cancel(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  dismiss(id: string): void;
  /** true while any download runs (one at a time) */
  busy(): boolean;
};

/**
 * Orchestrates downloads/deletes against the plugin. Lives at module level (not in a component) so a running
 * download survives navigating away from the settings page. `refresh` re-reads the installed models afterwards.
 */
export function createModelController(api: ModelApi, refresh: () => Promise<void>): ModelController {
  const store = createStore<ModelOps>(() => ({}));
  const dispatch = (a: ModelOpAction) => store.setState((s) => modelOpsReducer(s, a), true);
  const isDownloading = () => Object.values(store.getState()).some((o) => o.phase === 'downloading');

  return {
    store,
    busy: isDownloading,
    async download(model) {
      if (isDownloading()) return;
      dispatch({ type: 'downloadStarted', id: model.id, total: model.bytes });
      let listener: { remove(): Promise<void> } | undefined;
      try {
        listener = await api.addListener('downloadProgress', (e) => {
          if (e.id === model.id) dispatch({ type: 'progress', id: model.id, ...overallProgress(model.files, e) });
        });
        await api.downloadModel({
          id: model.id,
          kind: model.kind,
          files: model.files.map((f) => ({ name: f.name, url: f.url, sha256: f.sha256, bytes: f.bytes })),
        });
        dispatch({ type: 'downloadSucceeded', id: model.id });
      } catch (e) {
        const code = downloadErrorCode(e);
        dispatch({ type: 'downloadFailed', id: model.id, code, ...(code === 'unknown' ? { message: errorMessage(e) } : {}) });
      } finally {
        await listener?.remove().catch(() => undefined);
        await refresh().catch(() => undefined);
      }
    },
    async cancel(id) {
      if (store.getState()[id]?.phase !== 'downloading') return;
      dispatch({ type: 'cancelRequested', id });
      try {
        await api.cancelDownload({ id });
      } catch (e) {
        dispatch({ type: 'downloadFailed', id, code: 'unknown', message: errorMessage(e) });
      }
    },
    async remove(id) {
      dispatch({ type: 'deleteStarted', id });
      if (store.getState()[id]?.phase !== 'deleting') return;
      try {
        await api.deleteModel({ id });
        dispatch({ type: 'deleteSucceeded', id });
      } catch (e) {
        dispatch({ type: 'deleteFailed', id, message: errorMessage(e) });
      } finally {
        await refresh().catch(() => undefined);
      }
    },
    dismiss: (id) => dispatch({ type: 'dismiss', id }),
  };
}

/** `de` → `Deutsch` / `German` in the UI language; falls back to the tag. */
export function languageName(tag: string, uiLocale: string): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * Default ASR model when none (or a no-longer-installed one) is chosen: the first installed model that covers the
 * speech language's base code, else the first installed one.
 */
export function pickDefaultAsrModel(
  installedIds: readonly string[],
  catalog: readonly { id: string; languages: readonly string[] }[],
  speechLanguage: string,
): string | undefined {
  const base = speechLanguage.split(/[-_]/)[0]!.toLowerCase();
  const matching = installedIds.find((id) => catalog.find((m) => m.id === id)?.languages.some((l) => l.toLowerCase() === base));
  return matching ?? installedIds[0];
}
