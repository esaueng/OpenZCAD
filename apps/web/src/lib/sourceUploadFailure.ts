/**
 * Why an import source did not reach the account, in words a person can act
 * on.
 *
 * Every archive path used to catch the failure and keep only the file name, so
 * a source the account refused for being over the storage allowance read
 * "upload failed — try again" — and trying again re-sent tens of megabytes to
 * be refused the same way. The refusal's own reason is what tells someone
 * whether to retry, free space or upgrade.
 */

/** The Worker's code for an upload over the owner's storage allowance. */
export const ARTIFACT_QUOTA_EXCEEDED_CODE = 'ARTIFACT_QUOTA_EXCEEDED';

/**
 * The Worker's code for a part or completion naming an expired upload
 * session (`UploadSessionExpiredError` in @openzcad/persistence).
 */
export const UPLOAD_SESSION_EXPIRED_CODE = 'UPLOAD_SESSION_EXPIRED';

const MAX_REASON_LENGTH = 200;
const MiB = 1024 * 1024;

interface RefusalShape {
  status?: unknown;
  code?: unknown;
  details?: unknown;
  message?: unknown;
  name?: unknown;
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / MiB))} MB`;
}

function httpStatusOf(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as RefusalShape).status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

/** The JSON refusal body when a transport passed it through as the message. */
function parsedBody(message: string): Record<string, unknown> | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A message that is a response body rather than words written for a person:
 * markup, a multi-line trace, or any unexplained server-error text. A
 * refusal this client wrote itself, or the account's JSON refusal, is not.
 */
function looksRaw(message: string | null, error: unknown): boolean {
  if (!message) return false;
  if (/^\s*</.test(message) || message.includes('\n')) return true;
  const status = httpStatusOf(error);
  return status !== null && status >= 500;
}

function refusalOf(error: unknown): {
  status: number | null;
  code: string | null;
  limitBytes: number | null;
  message: string | null;
  /** The message came from a JSON refusal body, not raw response text. */
  structured: boolean;
} {
  const shape: RefusalShape = error && typeof error === 'object' ? error : {};
  const rawMessage =
    typeof shape.message === 'string' && shape.message.trim()
      ? shape.message.trim()
      : null;
  const body = rawMessage ? parsedBody(rawMessage) : null;
  const details =
    shape.details && typeof shape.details === 'object'
      ? (shape.details as Record<string, unknown>)
      : body;
  const code =
    typeof shape.code === 'string'
      ? shape.code
      : typeof details?.code === 'string'
        ? details.code
        : null;
  const limit = details?.limitBytes;
  const bodyError =
    typeof details?.error === 'string' && details.error.trim()
      ? details.error.trim()
      : null;
  const message = bodyError ?? rawMessage;
  return {
    status: httpStatusOf(error),
    code,
    limitBytes:
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? limit
        : null,
    message: message || null,
    structured:
      bodyError !== null ||
      code !== null ||
      // `apiErrorFromResponse` marks a response body that was not JSON.
      (details?.unstructuredBody !== true && !looksRaw(rawMessage, error))
  };
}

/** True when the account refused over the owner's storage allowance. */
export function isStorageQuotaRefusal(error: unknown): boolean {
  return refusalOf(error).code === ARTIFACT_QUOTA_EXCEEDED_CODE;
}

/**
 * A request that never reached the account. Browsers reject `fetch` with a
 * TypeError; the desktop host's native transport rejects with a bare string,
 * since an HTTP refusal comes back to it as a response instead.
 */
function isTransportFailure(error: unknown): boolean {
  return (
    (error instanceof TypeError && httpStatusOf(error) === null) ||
    typeof error === 'string'
  );
}

/**
 * Whether sending the same bytes again could succeed. A refusal of the
 * request itself (4xx, other than a timeout or rate limit) answers the same
 * way every time, and so does a session that has expired (a 503 with its own
 * code); re-sending a 16 MiB part to hear it again only delays the answer and
 * spends the person's bandwidth.
 */
export function isRetryableUploadFailure(error: unknown): boolean {
  const { code } = refusalOf(error);
  if (
    code === ARTIFACT_QUOTA_EXCEEDED_CODE ||
    code === UPLOAD_SESSION_EXPIRED_CODE
  )
    return false;
  const status = httpStatusOf(error);
  if (status === null) return true;
  if (status === 408 || status === 429) return true;
  return status < 400 || status >= 500;
}

function quotaReason(
  limitBytes: number | null,
  sourceBytes: number | undefined
): string {
  const size = sourceBytes && sourceBytes > 0 ? sourceBytes : null;
  // No amount of freed space makes a file fit an allowance smaller than it.
  if (limitBytes && size && size >= limitBytes) {
    return `this file (${megabytes(size)}) is larger than your account's whole ${megabytes(limitBytes)} storage allowance; it needs a larger allowance or a smaller file`;
  }
  const sizes = [
    limitBytes ? `${megabytes(limitBytes)} allowance` : '',
    size ? `this file is ${megabytes(size)}` : ''
  ].filter(Boolean);
  return `your account storage is full${sizes.length ? ` (${sizes.join('; ')})` : ''}; free space in Settings › Storage`;
}

/**
 * One clause, without a trailing full stop, saying why a source upload
 * failed: "your account storage is full (100 MB allowance; this file is
 * 68 MB); free space in Settings › Storage".
 */
export function sourceUploadFailureReason(
  error: unknown,
  sourceBytes?: number
): string {
  if (
    error &&
    typeof error === 'object' &&
    (error as RefusalShape).name === 'AbortError'
  ) {
    return 'the upload was cancelled';
  }
  if (isTransportFailure(error)) {
    // "Failed to fetch", "Load failed" or a native error string name nothing
    // a person can act on.
    return 'the account could not be reached';
  }
  const refusal = refusalOf(error);
  if (refusal.code === ARTIFACT_QUOTA_EXCEEDED_CODE) {
    return quotaReason(refusal.limitBytes, sourceBytes);
  }
  if (refusal.code === UPLOAD_SESSION_EXPIRED_CODE) {
    return 'the upload session ended before it finished; try again';
  }
  // Only the account's own structured refusal is worded for a person. A
  // proxy's HTML error page or a plain-text trace is not shown verbatim.
  if (refusal.status !== null && !refusal.structured) {
    return refusal.status >= 500
      ? `the account had a server error (${refusal.status}); try again`
      : `the account refused it (${refusal.status})`;
  }
  if (refusal.message) {
    const sentence = refusal.message.replace(/\.+$/, '');
    return sentence.length > MAX_REASON_LENGTH
      ? `${sentence.slice(0, MAX_REASON_LENGTH - 1)}…`
      : sentence;
  }
  return refusal.status !== null
    ? `the account refused it (${refusal.status})`
    : 'the upload did not finish';
}

/**
 * {@link sourceUploadFailureReason}, but only for a failure the account or
 * the network produced. An import into a device-only project declines to
 * archive by design, and its own explanation is not news worth a warning.
 */
export function accountUploadFailureReason(
  error: unknown,
  sourceBytes?: number
): string | null {
  const reachedAccount =
    httpStatusOf(error) !== null ||
    isStorageQuotaRefusal(error) ||
    isTransportFailure(error);
  return reachedAccount ? sourceUploadFailureReason(error, sourceBytes) : null;
}
