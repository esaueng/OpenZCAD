export const CLOUD_FUNCTIONS_STORAGE_KEY =
  'openzcad-cloud-functions-enabled:v1';

function readStoredCloudFunctionsEnabled(): boolean {
  try {
    return (
      globalThis.localStorage?.getItem(CLOUD_FUNCTIONS_STORAGE_KEY) !== 'false'
    );
  } catch {
    return true;
  }
}

let enabled = readStoredCloudFunctionsEnabled();
let requestController = new AbortController();

if (!enabled) {
  requestController.abort();
}

export class CloudFunctionsDisabledError extends Error {
  constructor() {
    super('Cloud features are disabled on this device.');
    this.name = 'CloudFunctionsDisabledError';
  }
}

/**
 * Device-local master switch for every network-backed OpenZCAD function.
 *
 * This deliberately does not live in account-synced AppSettings: persisting an
 * offline choice must never depend on contacting the cloud it disables.
 */
export function cloudFunctionsAreEnabled(): boolean {
  return enabled;
}

export function setCloudFunctionsEnabled(next: boolean): void {
  if (next === enabled) {
    return;
  }
  enabled = next;
  try {
    globalThis.localStorage?.setItem(CLOUD_FUNCTIONS_STORAGE_KEY, String(next));
  } catch {
    // The runtime gate still applies for this session when storage is blocked.
  }
  if (!next) {
    requestController.abort();
  } else {
    requestController = new AbortController();
  }
}

export function assertCloudFunctionsEnabled(): void {
  if (!enabled) {
    throw new CloudFunctionsDisabledError();
  }
}

/**
 * As `assertCloudFunctionsEnabled`, but also refuses when another tab has
 * turned cloud features off since this page loaded.
 */
export function assertCloudFunctionsEnabledOnDevice(): void {
  if (!enabled || !readStoredCloudFunctionsEnabled()) {
    throw new CloudFunctionsDisabledError();
  }
}

/**
 * The offline switch's own signal, for a request with no caller-owned
 * cancellation. It holds nothing per request, so there is nothing to release.
 */
export function cloudRequestSignal(): AbortSignal {
  assertCloudFunctionsEnabled();
  return requestController.signal;
}

/**
 * One cloud request's cancellation: aborted by its caller's signal or by
 * turning cloud features off, whichever comes first.
 *
 * Call `release()` once the request has settled and its response is no
 * longer read. Without `AbortSignal.any` the combined signal listens on the
 * page-wide offline switch, and only `release()` (or an abort) removes that
 * listener (#2816). `needsRelease` is false when there is nothing to remove;
 * `release()` is then a no-op and always safe to call.
 */
export interface CloudRequestLifetime {
  readonly signal: AbortSignal;
  readonly needsRelease: boolean;
  release(): void;
}

const NOTHING_TO_RELEASE = (): void => undefined;

/** Statuses `new Response` refuses a body for. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Combines a caller-owned cancellation signal with the master offline switch.
 * Disabling cloud features therefore cancels active browser fetches as well as
 * preventing new ones.
 */
export function openCloudRequest(
  signal?: AbortSignal | null
): CloudRequestLifetime {
  assertCloudFunctionsEnabled();
  return signal
    ? combineAbortSignals([signal, requestController.signal])
    : {
        signal: requestController.signal,
        needsRelease: false,
        release: NOTHING_TO_RELEASE
      };
}

/**
 * `AbortSignal.any`, which Safari has only from 17.4: the build targets
 * Safari 17, where calling it threw before the request was ever sent.
 *
 * The fallback's listeners live until the combined signal aborts or
 * `release()` runs, an explicit lifetime: holding them weakly instead let
 * garbage collection drop cancellation of a request still in flight (#2784).
 */
export function combineAbortSignals(
  signals: readonly AbortSignal[]
): CloudRequestLifetime {
  if (typeof AbortSignal.any === 'function')
    return {
      signal: AbortSignal.any([...signals]),
      needsRelease: false,
      release: NOTHING_TO_RELEASE
    };
  const controller = new AbortController();
  const listening = new AbortController();
  const release = (): void => listening.abort();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      release();
      break;
    }
    signal.addEventListener(
      'abort',
      () => {
        controller.abort(signal.reason);
        release();
      },
      { once: true, signal: listening.signal }
    );
  }
  return { signal: controller.signal, needsRelease: true, release };
}

/**
 * Releases `lifetime` once `response` can no longer be cancelled through it:
 * when its body is read to the end, fails or is cancelled, or at once when it
 * has none. Until then turning cloud features off still aborts the body.
 *
 * An error response is released at once: callers often refuse it without
 * reading its short body, which would otherwise keep the lifetime for good.
 * A successful body nobody reads keeps the lifetime until its caller aborts
 * or cloud features are turned off.
 *
 * The response is rebuilt around the watched body only when the lifetime
 * holds something; otherwise it is returned untouched.
 */
export function releaseAfterBody(
  response: Response,
  lifetime: CloudRequestLifetime
): Response {
  if (!lifetime.needsRelease) return response;
  const body = response.body;
  if (!body || !response.ok || NULL_BODY_STATUSES.has(response.status)) {
    lifetime.release();
    return response;
  }
  const reader = body.getReader();
  let fail: (error: unknown) => void = () => undefined;
  const watched = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        fail = (error) => {
          lifetime.release();
          try {
            controller.error(error);
          } catch {
            // Already closed or errored.
          }
        };
        // A source that fails between reads (cloud features turned off, say)
        // fails this body at once, as it would have unwrapped.
        reader.closed.catch(fail);
      },
      async pull(controller) {
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await reader.read();
        } catch (error) {
          fail(error);
          return;
        }
        if (next.done) {
          lifetime.release();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      cancel(reason) {
        lifetime.release();
        return reader.cancel(reason);
      }
    },
    // Read only when the caller asks, as the source would be.
    { highWaterMark: 0 }
  );
  const rebuilt = new Response(watched, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
  // `new Response` cannot set these; callers may read them.
  Object.defineProperties(rebuilt, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type }
  });
  return rebuilt;
}
