import { E2eeApiError, type E2eeApi } from './e2eeApi';

/**
 * How long a cancellation may keep others waiting, both requests together,
 * where the caller holds a lock that every open project needs.
 */
export const LOCKED_CANCELLATION_TIMEOUT_MS = 10_000;

/**
 * An idempotent cancellation acknowledgement alone does not prove removal.
 *
 * With `timeoutMs`, it rejects once that long has passed over both requests.
 * A request that answers later changes nothing here: nothing after it runs.
 * The server may still have cancelled the approval by then, which a retry
 * finds confirmed.
 */
export async function confirmApprovalCancellation(
  api: E2eeApi,
  approvalId: string,
  requireCurrent: () => void = () => {},
  options: { readonly timeoutMs?: number } = {}
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { timeoutMs } = options;
  const expired =
    timeoutMs === undefined
      ? null
      : new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  'Canceling this device’s approval request took too long, so nothing was removed. Check your connection and try again.'
                )
              ),
            timeoutMs
          );
        });
  const inTime = <T>(request: Promise<T>): Promise<T> =>
    expired ? Promise.race([request, expired]) : request;
  try {
    await inTime(api.cancelApproval(approvalId));
    requireCurrent();
    let unavailable = false;
    try {
      await inTime(api.getApproval(approvalId));
    } catch (error) {
      if (!(error instanceof E2eeApiError) || error.status !== 404) throw error;
      unavailable = true;
    }
    requireCurrent();
    if (!unavailable)
      throw new Error('Device approval could not be canceled. Try again.');
  } finally {
    clearTimeout(timer);
  }
}
