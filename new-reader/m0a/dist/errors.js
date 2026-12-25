/** Error type mirroring docs/design/interfaces.draft.ts ReaderError (v1.2). */
export class ReaderErrorImpl extends Error {
    code;
    retryable;
    cause;
    constructor(code, message, options = {}) {
        super(message);
        this.name = 'ReaderError';
        this.code = code;
        this.retryable = options.retryable ?? false;
        if (options.cause !== undefined)
            this.cause = options.cause;
    }
}
export function readerError(code, message, cause) {
    return new ReaderErrorImpl(code, message, cause === undefined ? {} : { cause });
}
/** Normalise arbitrary thrown values into ReaderError (stable .code readers can branch on). */
export function toReaderError(error) {
    if (error instanceof ReaderErrorImpl)
        return error;
    if (error instanceof Error) {
        const code = error.code;
        if (typeof code === 'string') {
            const known = [
                'INVALID_ARCHIVE', 'UNSUPPORTED_ENCODING', 'DECODE_FAILED', 'RESOURCE_MISSING',
                'MISSING_OPF', 'MISSING_SECTION', 'UNSUPPORTED_FORMAT', 'OPEN_FAILED'
            ];
            if (known.includes(code))
                return new ReaderErrorImpl(code, error.message, { cause: error });
        }
        return new ReaderErrorImpl('OPEN_FAILED', error.message, { cause: error });
    }
    return new ReaderErrorImpl('OPEN_FAILED', String(error), { cause: error });
}
