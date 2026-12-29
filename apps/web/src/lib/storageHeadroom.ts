/** The least origin quota a translation write leaves free for project data. */
export const MIN_STEP_TRANSLATION_QUOTA_HEADROOM_BYTES = 256 * 1024 * 1024;
/** ...or this share of the quota, when that is more. */
const QUOTA_HEADROOM_FRACTION = 0.2;

/** Free origin quota a translation write must leave for project data. */
export function stepTranslationQuotaHeadroom(quota: number): number {
  return Math.max(
    MIN_STEP_TRANSLATION_QUOTA_HEADROOM_BYTES,
    quota * QUOTA_HEADROOM_FRACTION
  );
}

export interface StorageEstimateLike {
  usage?: number;
  quota?: number;
}

export function browserStorageEstimate(): Promise<
  StorageEstimateLike | undefined
> {
  const storage =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as { storage?: StorageManager }).storage;
  return typeof storage?.estimate === 'function'
    ? storage.estimate()
    : Promise.resolve(undefined);
}

/**
 * Bytes this write may add to the origin before it eats into the headroom
 * (negative: the origin is already inside it). Infinite when the browser
 * gives no estimate, as before the bound existed.
 */
export async function originRoom(
  estimate: () => Promise<
    StorageEstimateLike | undefined
  > = browserStorageEstimate
): Promise<number> {
  let measured: StorageEstimateLike | undefined;
  try {
    measured = await estimate();
  } catch {
    return Infinity;
  }
  const quota = measured?.quota;
  const usage = measured?.usage;
  if (
    typeof quota !== 'number' ||
    typeof usage !== 'number' ||
    !Number.isFinite(quota) ||
    !Number.isFinite(usage) ||
    usage < 0 ||
    quota <= 0
  )
    return Infinity;
  return quota - stepTranslationQuotaHeadroom(quota) - usage;
}
