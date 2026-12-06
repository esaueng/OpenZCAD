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
 * Combines a caller-owned cancellation signal with the master offline switch.
 * Disabling cloud features therefore cancels active browser fetches as well as
 * preventing new ones.
 */
export function cloudRequestSignal(signal?: AbortSignal | null): AbortSignal {
  assertCloudFunctionsEnabled();
  return signal
    ? anySignal([signal, requestController.signal])
    : requestController.signal;
}

/**
 * `AbortSignal.any`, which Safari has only from 17.4: the build targets
 * Safari 17, where calling it threw before the request was ever sent.
 *
 * Like the native one, the fallback is held by its inputs only weakly: an
 * input that outlives it (the page-wide offline switch) keeps no listener
 * once the combined signal has aborted or been collected, so requests whose
 * callers never abort them leave nothing behind.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function')
    return AbortSignal.any([...signals]);
  const controller = new AbortController();
  const aborted = signals.find((signal) => signal.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  // A signal does not keep its controller: kept for as long as the signal
  // is in use, so an input can still abort a request in flight.
  combinedControllers.set(controller.signal, controller);
  // Aborted once the combined signal is done with, removing every listener.
  const release = new AbortController();
  const target = new WeakRef(controller);
  for (const signal of signals) {
    forwardAbort(signal, target, release);
  }
  controller.signal.addEventListener('abort', () => release.abort(), {
    once: true
  });
  releaseWhenCollected()?.register(controller.signal, release);
  return controller.signal;
}

const combinedControllers = new WeakMap<AbortSignal, AbortController>();

/** Kept apart so the listener captures only the weak reference. */
function forwardAbort(
  signal: AbortSignal,
  target: WeakRef<AbortController>,
  release: AbortController
) {
  signal.addEventListener(
    'abort',
    () => {
      target.deref()?.abort(signal.reason);
      release.abort();
    },
    { once: true, signal: release.signal }
  );
}

let collectedSignals: FinalizationRegistry<AbortController> | null | undefined;

function releaseWhenCollected() {
  if (collectedSignals === undefined) {
    collectedSignals =
      typeof FinalizationRegistry === 'function'
        ? new FinalizationRegistry<AbortController>((release) =>
            release.abort()
          )
        : null;
  }
  return collectedSignals;
}
