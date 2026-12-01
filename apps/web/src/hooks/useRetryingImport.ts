import { useEffect, useRef, useState } from 'react';

/** The first retry's wait; each failure doubles it, up to the cap. */
export const IMPORT_RETRY_MS = 2_000;
export const IMPORT_RETRY_MAX_MS = 60_000;

/**
 * A module loaded on demand once `wanted`, kept once it loads. A failed
 * load is never kept as an answer (as `React.lazy` keeps whatever its first
 * load gave): it is tried again after a wait that doubles with each
 * failure, and at once when `retryKey` changes (a new document, say).
 * `failed` says the last try failed, so the caller can say so rather than
 * wait for ever.
 */
export function useRetryingImport<T>(
  wanted: boolean,
  load: () => Promise<T>,
  retryKey?: unknown
): { module: T | null; failed: boolean } {
  const [state, setState] = useState<{
    module: T | null;
    failures: number;
    failedAt: number | null;
  }>({ module: null, failures: 0, failedAt: null });
  const loading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const loadRef = useRef(load);
  loadRef.current = load;
  const lastKey = useRef(retryKey);

  useEffect(() => {
    if (!wanted || state.module || loading.current) return;
    const keyChanged = !Object.is(lastKey.current, retryKey);
    lastKey.current = retryKey;
    const wait =
      state.failedAt === null || keyChanged
        ? 0
        : Math.max(
            0,
            state.failedAt +
              Math.min(
                IMPORT_RETRY_MAX_MS,
                IMPORT_RETRY_MS * 2 ** (state.failures - 1)
              ) -
              Date.now()
          );
    const timer = setTimeout(() => {
      loading.current = true;
      loadRef.current().then(
        (module) => {
          loading.current = false;
          if (mounted.current)
            setState({ module, failures: 0, failedAt: null });
        },
        () => {
          loading.current = false;
          if (mounted.current)
            setState((previous) => ({
              module: null,
              failures: previous.failures + 1,
              failedAt: Date.now()
            }));
        }
      );
    }, wait);
    return () => clearTimeout(timer);
  }, [wanted, state, retryKey]);

  return { module: state.module, failed: state.failedAt !== null };
}
