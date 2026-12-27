import { SherpaOnnxEngine, type SherpaInstalledModel, type SherpaOnnxEnginePlugin } from './plugins/sherpaOnnxEngine';

/** Snapshot of the on-device Sherpa models; replaced (never mutated) so it is a valid `useSyncExternalStore` snapshot. */
export type InstalledModelsState = {
  models: SherpaInstalledModel[];
  /** free internal storage in bytes, `null` until the first successful query */
  freeBytes: number | null;
  /** a query has completed successfully at least once */
  loaded: boolean;
  /** message of the last failed query (cleared by the next success) */
  error?: string;
};

export type InstalledModelsStore = {
  getState(): InstalledModelsState;
  subscribe(cb: () => void): () => void;
  refresh(): Promise<void>;
};

const INITIAL: InstalledModelsState = { models: [], freeBytes: null, loaded: false };

function sameModels(a: SherpaInstalledModel[], b: SherpaInstalledModel[]): boolean {
  return a.length === b.length && a.every((m, i) => m.id === b[i]!.id && m.kind === b[i]!.kind && m.bytes === b[i]!.bytes);
}

export function createInstalledModelsStore(plugin: Pick<SherpaOnnxEnginePlugin, 'getInstalledModels'>): InstalledModelsStore {
  let state = INITIAL;
  const subscribers = new Set<() => void>();
  let inflight: Promise<void> | undefined;

  const set = (next: InstalledModelsState): void => {
    if (next.loaded === state.loaded && next.freeBytes === state.freeBytes && next.error === state.error && sameModels(next.models, state.models)) return;
    state = next;
    for (const cb of [...subscribers]) cb();
  };

  return {
    getState: () => state,
    subscribe(cb) {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
    /** Concurrent calls share one query. Never rejects: failures land in `state.error`. */
    refresh() {
      inflight ??= (async () => {
        try {
          const res = await plugin.getInstalledModels();
          const models = [...res.models].sort((a, b) => a.id.localeCompare(b.id));
          set({ models, freeBytes: res.freeBytes, loaded: true });
        } catch (e) {
          set({ ...state, error: e instanceof Error ? e.message : String(e) });
        } finally {
          inflight = undefined;
        }
      })();
      return inflight;
    },
  };
}

/** Process-wide store bound to the real plugin; WEBUI and the Sherpa engine share it. */
export const installedModels: InstalledModelsStore = createInstalledModelsStore({ getInstalledModels: () => SherpaOnnxEngine.getInstalledModels() });

export const getInstalledModelsState = (): InstalledModelsState => installedModels.getState();
export const subscribeInstalledModels = (cb: () => void): (() => void) => installedModels.subscribe(cb);
export const refreshInstalledModels = (): Promise<void> => installedModels.refresh();

export function installedAsrModelIds(state: InstalledModelsState): string[] {
  return state.models.filter((m) => m.kind === 'asr').map((m) => m.id);
}
