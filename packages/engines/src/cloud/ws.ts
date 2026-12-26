import { SttError, toError } from '../errors';

export type WebSocketCtor = new (url: string, protocols?: string | string[]) => WebSocket;

export type OpenSocketOptions = {
  protocols?: string | string[];
  WebSocketCtor?: WebSocketCtor;
  /** give up connecting after this long, default 15 s */
  timeoutMs?: number;
  signal?: AbortSignal;
};

/**
 * Opens a WebSocket and resolves once it is open. A failure before the handshake completes (browsers hide the HTTP
 * status) rejects with a non-fatal `SttError('connect-failed')`, so the resilient session retries with backoff.
 */
export function openSocket(url: string, opts: OpenSocketOptions = {}): Promise<WebSocket> {
  const Ctor = opts.WebSocketCtor ?? (globalThis.WebSocket as WebSocketCtor);
  return new Promise<WebSocket>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = opts.protocols !== undefined ? new Ctor(url, opts.protocols) : new Ctor(url);
    } catch (e) {
      reject(new SttError('connect-failed', 'Could not open the connection', { cause: toError(e) }));
      return;
    }
    ws.binaryType = 'arraybuffer';
    const timer = setTimeout(() => fail('timeout'), opts.timeoutMs ?? 15_000);
    const onAbort = (): void => fail('aborted');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = (): void => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      ws.onopen = ws.onerror = ws.onclose = null;
    };
    const fail = (why: string): void => {
      cleanup();
      try {
        ws.close();
      } catch {
        /* never opened */
      }
      reject(new SttError('connect-failed', `Could not open the connection (${why})`));
    };
    ws.onopen = () => {
      cleanup();
      resolve(ws);
    };
    ws.onerror = () => fail('error');
    ws.onclose = (e) => fail(`closed ${e.code}`);
  });
}

/** Text of a message frame (`ArrayBuffer`/`Blob` frames are not expected from the JSON protocols used here). */
export function frameText(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return undefined;
}

/** Resolves when `ws` has closed or after `timeoutMs`. */
export function closed(ws: WebSocket, timeoutMs: number): Promise<void> {
  if (ws.readyState === 3) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(done, timeoutMs);
    function done(): void {
      clearTimeout(t);
      ws.removeEventListener('close', done);
      resolve();
    }
    ws.addEventListener('close', done);
  });
}
