/** Error type mirroring docs/design/interfaces.draft.ts ReaderError (v1.2). */

export type ReaderErrorCode =
  | 'OPEN_FAILED'
  | 'INVALID_ARCHIVE'
  | 'MISSING_OPF'
  | 'INVALID_CFI'
  | 'RESOURCE_MISSING'
  | 'MISSING_SECTION'
  | 'FONT_FAILED'
  | 'REQUEST_TIMEOUT'
  | 'STORAGE_FULL'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_ENCODING'
  | 'DECODE_FAILED'
  | 'ABORTED'
  | 'DISPOSED'
  | 'SELECTION_UNSUPPORTED';

export interface ReaderError extends Error {
  readonly code: ReaderErrorCode;
  readonly cause?: unknown;
  readonly retryable: boolean;
}

export class ReaderErrorImpl extends Error implements ReaderError {
  readonly code: ReaderErrorCode;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(code: ReaderErrorCode, message: string, options: { readonly cause?: unknown; readonly retryable?: boolean } = {}) {
    super(message);
    this.name = 'ReaderError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export function readerError(code: ReaderErrorCode, message: string, cause?: unknown): ReaderErrorImpl {
  return new ReaderErrorImpl(code, message, cause === undefined ? {} : { cause });
}

/** Normalise arbitrary thrown values into ReaderError (stable .code readers can branch on). */
export function toReaderError(error: unknown): ReaderErrorImpl {
  if (error instanceof ReaderErrorImpl) return error;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      const known: readonly string[] = [
        'INVALID_ARCHIVE', 'UNSUPPORTED_ENCODING', 'DECODE_FAILED', 'RESOURCE_MISSING',
        'MISSING_OPF', 'MISSING_SECTION', 'UNSUPPORTED_FORMAT', 'OPEN_FAILED'
      ];
      if (known.includes(code)) return new ReaderErrorImpl(code as ReaderErrorCode, error.message, { cause: error });
    }
    return new ReaderErrorImpl('OPEN_FAILED', error.message, { cause: error });
  }
  return new ReaderErrorImpl('OPEN_FAILED', String(error), { cause: error });
}
