// One error type with stable codes. Every API error body is { error: { code, message, retryable, correlationId, ...extra } }.

export class RelayError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly extra: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}, retryable = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.retryable = retryable;
  }
}

export const badRequest = (code: string, message: string, extra = {}) => new RelayError(400, code, message, extra);
export const unauthorized = (code: string, message: string) => new RelayError(401, code, message);
export const forbidden = (code: string, message: string, extra = {}) => new RelayError(403, code, message, extra);
/** Scoped denial: an object outside the caller's business is indistinguishable from a missing one. */
export const notFound = (what = 'Record') => new RelayError(404, 'NOT_FOUND', `${what} was not found.`);
export const conflict = (code: string, message: string, extra = {}) => new RelayError(409, code, message, extra);
export const unprocessable = (code: string, message: string, extra = {}) => new RelayError(422, code, message, extra);
/** A kitchen screen that was left alone still shows its tickets; doing anything takes a PIN. */
export const pinRequired = () => new RelayError(423, 'PIN_REQUIRED', 'Enter your PIN to continue.');
export const locked = () => new RelayError(423, 'SESSION_LOCKED', 'This device is locked. Unlock to continue.');
export const tooMany = (retryAfterSeconds: number) =>
  new RelayError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${retryAfterSeconds} seconds.`, { retryAfterSeconds }, true);
export const unavailable = (code: string, message: string) => new RelayError(503, code, message, {}, true);
