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

function refusalOf(error: unknown): {
  status: number | null;
  code: string | null;
  limitBytes: number | null;
  message: string | null;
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
  const message =
    body && typeof body.error === 'string' ? body.error.trim() : rawMessage;
  return {
    status: httpStatusOf(error),
    code,
    limitBytes:
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? limit
        : null,
    message: message || null
  };
}

/** True when the account refused over the owner's storage allowance. */
export function isStorageQuotaRefusal(error: unknown): boolean {
  return refusalOf(error).code === ARTIFACT_QUOTA_EXCEEDED_CODE;
}

/**
 * Whether sending the same bytes again could succeed. A refusal of the
 * request itself (4xx, other than a timeout or rate limit) answers the same
 * way every time, so re-sending a 16 MiB part to hear it again only delays
 * the answer and spends the person's bandwidth.
 */
export function isRetryableUploadFailure(error: unknown): boolean {
  if (isStorageQuotaRefusal(error)) return false;
  const status = httpStatusOf(error);
  if (status === null) return true;
  if (status === 408 || status === 429) return true;
  return status < 400 || status >= 500;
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
  const refusal = refusalOf(error);
  if (refusal.code === ARTIFACT_QUOTA_EXCEEDED_CODE) {
    const sizes = [
      refusal.limitBytes ? `${megabytes(refusal.limitBytes)} allowance` : '',
      sourceBytes && sourceBytes > 0
        ? `this file is ${megabytes(sourceBytes)}`
        : ''
    ].filter(Boolean);
    return `your account storage is full${sizes.length ? ` (${sizes.join('; ')})` : ''}; free space in Settings › Storage`;
  }
  // A fetch that never reached the server rejects with a TypeError whose
  // message ("Failed to fetch", "Load failed") names nothing useful.
  if (error instanceof TypeError && refusal.status === null) {
    return 'the account could not be reached';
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
    error instanceof TypeError;
  return reachedAccount ? sourceUploadFailureReason(error, sourceBytes) : null;
}
