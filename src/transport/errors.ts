/**
 * Transport failures a caller may want to distinguish from bugs.
 *
 * `retryable` is the reconnect decision: network and timeout errors are
 * retryable, auth/chain/version rejections and protocol violations are not.
 */
export class TransportError extends Error {
  readonly retryable: boolean;
  /** WebSocket close code, when the failure came from one. */
  readonly code: number | null;

  constructor(message: string, retryable: boolean, code: number | null = null) {
    super(message);
    this.name = "TransportError";
    this.retryable = retryable;
    this.code = code;
  }
}
