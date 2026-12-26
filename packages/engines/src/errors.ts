/**
 * Error thrown by engines (`open()` rejections) and by `Link.connect` implementations.
 * `code` is a stable identifier for i18n (e.g. `'not-allowed'`, `'language-not-installed'`); `fatal` tells
 * the resilient adapter not to retry (bad credentials, unsupported language, ...).
 */
export class SttError extends Error {
  readonly code: string;
  readonly fatal: boolean;

  constructor(code: string, message: string, opts?: { fatal?: boolean; cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'SttError';
    this.code = code;
    this.fatal = opts?.fatal ?? false;
  }
}

export function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(typeof e === 'string' ? e : String(e));
}
