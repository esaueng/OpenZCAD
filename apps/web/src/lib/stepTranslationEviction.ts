/**
 * Giving the STEP translation cache's space back to project data (W01).
 *
 * The cache (`stepTranslationStore.ts`) shares this origin's storage quota
 * with the project database and the source blob store. It is always
 * disposable and they never are, so a durable write that runs out of quota
 * drops the whole cache and tries once more. Kept apart from the store so
 * the project store can call it without loading the translation code.
 */

export const STEP_TRANSLATION_DATABASE_NAME = 'openzcad-step-translations';

/** How long a delete may wait on another tab's open connection. */
const RELEASE_BUDGET_MS = 5_000;

/** Whether an IndexedDB or storage error is the origin running out of quota. */
export function isQuotaExceededError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    // Safari reports the legacy numeric code and no matching name.
    return error.name === 'QuotaExceededError' || error.code === 22;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'QuotaExceededError'
  );
}

/**
 * Deletes the whole translation cache. Deleting the database, rather than
 * its records, is what returns the space at once: a deleted record can keep
 * counting against the quota until the engine compacts. Every connection
 * the store opens closes on `versionchange`, so the delete is not held by a
 * worker that happens to be reading. Resolves whether or not it succeeded;
 * never rejects.
 */
export function releaseStepTranslations(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(false);
      return;
    }
    let deleting: IDBOpenDBRequest;
    try {
      deleting = indexedDB.deleteDatabase(STEP_TRANSLATION_DATABASE_NAME);
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => resolve(false), RELEASE_BUDGET_MS);
    deleting.onsuccess = () => {
      clearTimeout(timer);
      resolve(true);
    };
    deleting.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
}

/**
 * Runs a durable write, and when it fails for want of quota, releases the
 * translation cache and runs it once more. The write must be safe to repeat
 * after a failure: an aborted IndexedDB transaction wrote nothing.
 *
 * `mayRetry` is asked once the cache is gone, before the second attempt:
 * false gives up with the original error, as the write would have without
 * the cache. A write that a later one may have overtaken during the release
 * says so here, so it never lands on top of that later write.
 */
export async function withQuotaRelief<T>(
  write: () => Promise<T>,
  mayRetry: () => boolean = () => true
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      !isQuotaExceededError(error) ||
      !(await releaseStepTranslations()) ||
      !mayRetry()
    )
      throw error;
    return write();
  }
}
