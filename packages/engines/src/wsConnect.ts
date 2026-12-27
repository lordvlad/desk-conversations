import { SttError } from './errors';

export type WebSocketCtor = new (url: string, protocols?: string | string[]) => WebSocket;

export type ConnectOptions = {
  /** default `globalThis.WebSocket` */
  ctor?: WebSocketCtor;
  /** give up when the handshake takes longer (default 10 s) */
  timeoutMs?: number;
  signal?: AbortSignal;
};

/**
 * Opens a WebSocket and resolves once it is open. Browsers expose neither the HTTP status of a failed upgrade nor
 * the reason, so every failure before `open` is a **non-fatal** `SttError('connect-failed')`; adapters decide
 * whether repeated failures mean bad credentials (see `classifyHandshakeFailure`).
 */
export function connectWebSocket(url: string, protocols: string | string[] | undefined, opts: ConnectOptions = {}): Promise<WebSocket> {
  const Ctor = opts.ctor ?? (globalThis.WebSocket as WebSocketCtor | undefined);
  if (!Ctor) return Promise.reject(new SttError('unsupported', 'WebSocket is not available', { fatal: true }));
  return new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    const timer = setTimeout(() => fail('handshake timed out'), opts.timeoutMs ?? 10_000);
    const onAbort = () => fail('aborted');
    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        ws?.close();
      } catch {
        /* already closing */
      }
      reject(new SttError('connect-failed', `WebSocket connection failed: ${why}`));
    };
    if (opts.signal?.aborted) return fail('aborted');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      ws = protocols === undefined ? new Ctor(url) : new Ctor(url, protocols);
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ws);
    });
    ws.addEventListener('error', () => fail('error before open'));
    ws.addEventListener('close', (e) => fail(`closed before open (code ${e.code})`));
  });
}

/**
 * Turns a failed handshake into the right error. `probe` is an optional authenticated HTTP request that tells a
 * rejected credential (`'unauthorized'`) from a network problem (`'ok'` / `'unreachable'`). Without a probe verdict
 * the first failures are retried and the third consecutive one becomes fatal (a key that never connects).
 */
export async function classifyHandshakeFailure(
  err: unknown,
  attempt: number,
  probe?: () => Promise<'ok' | 'unauthorized' | 'unreachable'>,
): Promise<SttError> {
  if (err instanceof SttError && err.fatal) return err;
  const verdict = probe ? await probe().catch(() => 'unreachable' as const) : 'unreachable';
  if (verdict === 'unauthorized') {
    return new SttError('auth', 'The provider rejected the credentials', { fatal: true, cause: err });
  }
  if (attempt >= 2 && verdict === 'ok') {
    return new SttError('connect-failed', 'The provider accepts the credentials but refuses the streaming connection', { fatal: true, cause: err });
  }
  return err instanceof SttError ? err : new SttError('connect-failed', String(err), { cause: err });
}
