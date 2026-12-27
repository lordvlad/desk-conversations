import { describe, expect, test } from 'bun:test';
import {
  createModelController,
  downloadErrorCode,
  languageName,
  modelOpsReducer,
  overallProgress,
  pickDefaultAsrModel,
  sourceHost,
  type CatalogModel,
  type DownloadProgressEvent,
  type ModelApi,
  type ModelOps,
} from './modelManager';

const FILES = [
  { name: 'encoder.onnx', url: 'https://huggingface.co/x/resolve/abc/encoder.onnx', sha256: 'a'.repeat(64), bytes: 600 },
  { name: 'decoder.onnx', url: 'https://huggingface.co/x/resolve/abc/decoder.onnx', sha256: 'b'.repeat(64), bytes: 300 },
  { name: 'tokens.txt', url: 'https://huggingface.co/x/resolve/abc/tokens.txt', sha256: 'c'.repeat(64), bytes: 100 },
];
const MODEL: CatalogModel = { id: 'zip-en', kind: 'asr', label: 'Zipformer EN', languages: ['en'], files: FILES, bytes: 1000 };

describe('modelOpsReducer', () => {
  const started = modelOpsReducer({}, { type: 'downloadStarted', id: 'm', total: 1000 });

  test('download lifecycle: started → progress → succeeded', () => {
    expect(started.m).toMatchObject({ phase: 'downloading', fraction: 0, cancelling: false });
    const p = modelOpsReducer(started, { type: 'progress', id: 'm', fraction: 0.4, loaded: 400, total: 1000, fileIndex: 0, fileCount: 3 });
    expect(p.m).toMatchObject({ phase: 'downloading', fraction: 0.4, loaded: 400 });
    expect(modelOpsReducer(p, { type: 'downloadSucceeded', id: 'm' }).m).toEqual({ phase: 'done', outcome: 'installed' });
  });

  test('progress never moves backwards and is ignored once the download ended', () => {
    const p = modelOpsReducer(started, { type: 'progress', id: 'm', fraction: 0.6, loaded: 600, total: 1000, fileIndex: 0, fileCount: 3 });
    const back = modelOpsReducer(p, { type: 'progress', id: 'm', fraction: 0.5, loaded: 500, total: 1000, fileIndex: 0, fileCount: 3 });
    expect((back.m as { fraction: number }).fraction).toBe(0.6);
    const failed = modelOpsReducer(p, { type: 'downloadFailed', id: 'm', code: 'network' });
    expect(modelOpsReducer(failed, { type: 'progress', id: 'm', fraction: 0.9, loaded: 900, total: 1000, fileIndex: 2, fileCount: 3 })).toBe(failed);
  });

  test('cancel marks the running download, then the cancelled reject becomes the cancelled outcome', () => {
    const c = modelOpsReducer(started, { type: 'cancelRequested', id: 'm' });
    expect(c.m).toMatchObject({ phase: 'downloading', cancelling: true });
    expect(modelOpsReducer(c, { type: 'downloadFailed', id: 'm', code: 'cancelled' }).m).toEqual({ phase: 'error', code: 'cancelled' });
    expect(modelOpsReducer({}, { type: 'cancelRequested', id: 'm' })).toEqual({});
  });

  test('a second start while downloading is a no-op; a finished model can be downloaded again', () => {
    expect(modelOpsReducer(started, { type: 'downloadStarted', id: 'm', total: 1 })).toBe(started);
    const failed = modelOpsReducer(started, { type: 'downloadFailed', id: 'm', code: 'space' });
    expect(modelOpsReducer(failed, { type: 'downloadStarted', id: 'm', total: 1000 }).m).toMatchObject({ phase: 'downloading' });
  });

  test('dismiss clears finished states but never an operation in flight', () => {
    expect(modelOpsReducer(started, { type: 'dismiss', id: 'm' })).toBe(started);
    const failed = modelOpsReducer(started, { type: 'downloadFailed', id: 'm', code: 'checksum' });
    expect(modelOpsReducer(failed, { type: 'dismiss', id: 'm' })).toEqual({});
  });

  test('delete lifecycle, and no delete while downloading', () => {
    const d = modelOpsReducer({}, { type: 'deleteStarted', id: 'm' });
    expect(d.m).toEqual({ phase: 'deleting' });
    expect(modelOpsReducer(d, { type: 'deleteSucceeded', id: 'm' }).m).toEqual({ phase: 'done', outcome: 'deleted' });
    expect(modelOpsReducer(d, { type: 'deleteFailed', id: 'm', message: 'boom' }).m).toEqual({ phase: 'error', code: 'delete', message: 'boom' });
    expect(modelOpsReducer(started, { type: 'deleteStarted', id: 'm' })).toBe(started);
  });

  test('operations of different models are independent', () => {
    const two: ModelOps = modelOpsReducer(started, { type: 'deleteStarted', id: 'other' });
    expect(Object.keys(two).sort()).toEqual(['m', 'other']);
  });
});

describe('downloadErrorCode', () => {
  test('maps the plugin reject codes, anything else is unknown', () => {
    for (const code of ['checksum', 'network', 'space', 'cancelled'] as const) expect(downloadErrorCode({ code })).toBe(code);
    expect(downloadErrorCode({ code: 'weird' })).toBe('unknown');
    expect(downloadErrorCode(new Error('x'))).toBe('unknown');
  });
});

describe('overallProgress', () => {
  const ev = (file: string, loaded: number, total: number, fileIndex: number): DownloadProgressEvent => ({ id: 'm', file, loaded, total, fileIndex, fileCount: 3 });

  test('adds finished files from the catalog sizes to the current file', () => {
    expect(overallProgress(FILES, ev('encoder.onnx', 300, 600, 0)).fraction).toBeCloseTo(0.3);
    const second = overallProgress(FILES, ev('decoder.onnx', 150, 300, 1));
    expect(second.loaded).toBe(750);
    expect(second.fraction).toBeCloseTo(0.75);
    expect(second.fileIndex).toBe(1);
  });
  test('locates the file by name, so 1-based indices from the plugin do not skew the result', () => {
    expect(overallProgress(FILES, ev('decoder.onnx', 0, 300, 2)).loaded).toBe(600);
  });
  test('is clamped to 0..1 even when the server reports more bytes than the catalog', () => {
    const r = overallProgress(FILES, ev('tokens.txt', 5000, 5000, 2));
    expect(r.fraction).toBe(1);
    expect(r.loaded).toBe(1000);
  });
});

describe('sourceHost / pickDefaultAsrModel / languageName', () => {
  test('sourceHost lists distinct hosts', () => {
    expect(sourceHost(MODEL)).toBe('huggingface.co');
    expect(sourceHost({ files: [{ url: 'https://a.example/x' }, { url: 'https://b.example/y' }, { url: 'https://a.example/z' }] })).toBe('a.example, b.example');
  });
  test('default ASR model follows the session language, else the first installed', () => {
    const catalog = [
      { id: 'en-model', languages: ['en'] },
      { id: 'de-model', languages: ['de'] },
    ];
    expect(pickDefaultAsrModel(['en-model', 'de-model'], catalog, 'de-DE')).toBe('de-model');
    expect(pickDefaultAsrModel(['en-model'], catalog, 'fr-FR')).toBe('en-model');
    expect(pickDefaultAsrModel([], catalog, 'en-US')).toBeUndefined();
  });
  test('language names come from Intl in the UI locale', () => {
    expect(languageName('de', 'en')).toBe('German');
    expect(languageName('de', 'de')).toBe('Deutsch');
  });
});

describe('createModelController', () => {
  function fakeApi(over: Partial<ModelApi> = {}) {
    const listeners: ((e: DownloadProgressEvent) => void)[] = [];
    const calls: string[] = [];
    const api: ModelApi = {
      async downloadModel(o) {
        calls.push(`download:${o.id}:${o.kind}:${o.files.length}`);
      },
      async cancelDownload(o) {
        calls.push(`cancel:${o.id}`);
      },
      async deleteModel(o) {
        calls.push(`delete:${o.id}`);
      },
      async addListener(_ev, cb) {
        listeners.push(cb);
        calls.push('listen');
        return {
          remove: async () => {
            listeners.splice(listeners.indexOf(cb), 1);
            calls.push('unlisten');
          },
        };
      },
      ...over,
    };
    return { api, listeners, calls };
  }

  test('download: passes the catalog files, streams progress, refreshes and unlistens', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api, listeners, calls } = fakeApi({
      async downloadModel(o) {
        calls.push(`download:${o.id}`);
        await gate;
      },
    });
    let refreshed = 0;
    const c = createModelController(api, async () => void refreshed++);
    const run = c.download(MODEL);
    await Promise.resolve();
    await Promise.resolve();
    expect(c.busy()).toBe(true);
    listeners[0]!({ id: 'zip-en', file: 'encoder.onnx', loaded: 300, total: 600, fileIndex: 0, fileCount: 3 });
    listeners[0]!({ id: 'other', file: 'x', loaded: 1, total: 1, fileIndex: 0, fileCount: 1 });
    expect(c.store.getState()['zip-en']).toMatchObject({ phase: 'downloading', fraction: 0.3 });
    expect(c.store.getState().other).toBeUndefined();
    release();
    await run;
    expect(c.store.getState()['zip-en']).toEqual({ phase: 'done', outcome: 'installed' });
    expect(refreshed).toBe(1);
    expect(listeners).toHaveLength(0);
    expect(c.busy()).toBe(false);
  });

  test('only one download at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api, calls } = fakeApi({
      async downloadModel(o) {
        calls.push(`download:${o.id}`);
        await gate;
      },
    });
    const c = createModelController(api, async () => undefined);
    const first = c.download(MODEL);
    await Promise.resolve();
    await Promise.resolve();
    await c.download({ ...MODEL, id: 'second' });
    expect(calls.filter((x) => x.startsWith('download:'))).toEqual(['download:zip-en']);
    release();
    await first;
  });

  test('cancel: asks the plugin; the cancelled reject ends in the cancelled state', async () => {
    let rejectDownload!: (e: unknown) => void;
    const pending = new Promise<void>((_, rej) => (rejectDownload = rej));
    const { api, calls } = fakeApi({ downloadModel: () => pending });
    const c = createModelController(api, async () => undefined);
    const run = c.download(MODEL);
    await Promise.resolve();
    await Promise.resolve();
    await c.cancel('zip-en');
    expect(calls).toContain('cancel:zip-en');
    expect(c.store.getState()['zip-en']).toMatchObject({ phase: 'downloading', cancelling: true });
    rejectDownload(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
    await run;
    expect(c.store.getState()['zip-en']).toEqual({ phase: 'error', code: 'cancelled' });
  });

  test.each([['checksum'], ['network'], ['space']] as const)('reject code %s lands in the error state', async (code) => {
    const { api } = fakeApi({
      downloadModel: async () => {
        throw Object.assign(new Error('x'), { code });
      },
    });
    const c = createModelController(api, async () => undefined);
    await c.download(MODEL);
    expect(c.store.getState()['zip-en']).toEqual({ phase: 'error', code });
  });

  test('unknown failures keep the message', async () => {
    const { api } = fakeApi({
      downloadModel: async () => {
        throw new Error('disk on fire');
      },
    });
    const c = createModelController(api, async () => undefined);
    await c.download(MODEL);
    expect(c.store.getState()['zip-en']).toEqual({ phase: 'error', code: 'unknown', message: 'disk on fire' });
  });

  test('delete refreshes the installed list; failure is reported', async () => {
    let refreshed = 0;
    const ok = createModelController(fakeApi().api, async () => void refreshed++);
    await ok.remove('zip-en');
    expect(ok.store.getState()['zip-en']).toEqual({ phase: 'done', outcome: 'deleted' });
    expect(refreshed).toBe(1);

    const bad = createModelController(
      fakeApi({
        deleteModel: async () => {
          throw new Error('busy');
        },
      }).api,
      async () => undefined,
    );
    await bad.remove('zip-en');
    expect(bad.store.getState()['zip-en']).toEqual({ phase: 'error', code: 'delete', message: 'busy' });
  });
});
