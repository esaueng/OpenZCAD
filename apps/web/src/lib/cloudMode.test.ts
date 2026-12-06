import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_FUNCTIONS_STORAGE_KEY,
  CloudFunctionsDisabledError,
  assertCloudFunctionsEnabled,
  cloudFunctionsAreEnabled,
  anySignal,
  cloudRequestSignal,
  setCloudFunctionsEnabled
} from './cloudMode';

afterEach(() => {
  setCloudFunctionsEnabled(true);
  globalThis.localStorage?.removeItem(CLOUD_FUNCTIONS_STORAGE_KEY);
});

describe('cloud functions master switch', () => {
  it('persists the device-local choice and blocks new requests', () => {
    setCloudFunctionsEnabled(false);

    expect(cloudFunctionsAreEnabled()).toBe(false);
    expect(globalThis.localStorage?.getItem(CLOUD_FUNCTIONS_STORAGE_KEY)).toBe(
      'false'
    );
    expect(() => assertCloudFunctionsEnabled()).toThrow(
      CloudFunctionsDisabledError
    );
    expect(() => cloudRequestSignal()).toThrow(
      'Cloud features are disabled on this device.'
    );
  });

  it('aborts active cloud requests when switched off', () => {
    const signal = cloudRequestSignal();
    expect(signal.aborted).toBe(false);

    setCloudFunctionsEnabled(false);

    expect(signal.aborted).toBe(true);
  });

  it('starts a fresh request lifetime after cloud features are restored', () => {
    const previous = cloudRequestSignal();
    setCloudFunctionsEnabled(false);
    setCloudFunctionsEnabled(true);

    const restored = cloudRequestSignal();
    expect(previous.aborted).toBe(true);
    expect(restored.aborted).toBe(false);
  });
});

// Safari before 17.4 has no `AbortSignal.any`; a caller's signal threw there
// before the request was sent (the startup session check, #2408).
describe('cloud request signal without AbortSignal.any', () => {
  afterEach(() => vi.unstubAllGlobals());

  function withoutAny() {
    vi.stubGlobal(
      'AbortSignal',
      new Proxy(AbortSignal, {
        get: (target, key) =>
          key === 'any' ? undefined : (Reflect.get(target, key) as unknown)
      })
    );
  }

  it('follows the caller’s signal', () => {
    withoutAny();
    const caller = new AbortController();
    const signal = cloudRequestSignal(caller.signal);
    expect(signal.aborted).toBe(false);
    caller.abort(new Error('deadline'));
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).message).toBe('deadline');
  });

  it('follows the offline switch', () => {
    withoutAny();
    const signal = cloudRequestSignal(new AbortController().signal);
    setCloudFunctionsEnabled(false);
    expect(signal.aborted).toBe(true);
  });

  it('starts aborted when a signal already is', () => {
    withoutAny();
    const caller = new AbortController();
    caller.abort();
    expect(anySignal([caller.signal]).aborted).toBe(true);
  });

  /** The `signal` option each listener on `source` was added with. */
  function listenerLifetimes(source: AbortController) {
    const lifetimes: AbortSignal[] = [];
    const add = source.signal.addEventListener.bind(source.signal);
    vi.spyOn(source.signal, 'addEventListener').mockImplementation(
      (type, listener, options) => {
        if (typeof options === 'object' && options.signal)
          lifetimes.push(options.signal);
        add(type, listener, options);
      }
    );
    return lifetimes;
  }

  // A long-lived input (the page-wide offline switch) must not keep a
  // listener for every request that has finished.
  it('removes its listener from the other inputs once one aborts', () => {
    withoutAny();
    const lasting = new AbortController();
    const lifetimes = listenerLifetimes(lasting);
    const caller = new AbortController();
    anySignal([caller.signal, lasting.signal]);
    expect(lifetimes).toHaveLength(1);
    expect(lifetimes[0]!.aborted).toBe(false);
    caller.abort();
    expect(lifetimes[0]!.aborted).toBe(true);
  });

  // Review of #2784: the combined signal outlives its controller only if the
  // controller is kept for it; collected, switching cloud off no longer
  // aborted a request still in flight.
  it('still aborts after a collection while the signal is in use', async () => {
    withoutAny();
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const lasting = new AbortController();
    const inFlight = anySignal([new AbortController().signal, lasting.signal]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    lasting.abort(new Error('offline'));
    expect(inFlight.aborted).toBe(true);
  });

  // A request whose caller never aborts (analytics) leaves nothing on the
  // switch once its signal is collected.
  it('removes its listeners once the combined signal is collected', async () => {
    withoutAny();
    const collected: Array<{ target: object; release: AbortController }> = [];
    let finalize: ((release: AbortController) => void) | undefined;
    vi.stubGlobal(
      'FinalizationRegistry',
      class {
        constructor(callback: (release: AbortController) => void) {
          finalize = callback;
        }
        register(target: object, release: AbortController) {
          collected.push({ target, release });
        }
      }
    );
    vi.resetModules();
    const fresh = await import('./cloudMode');
    const lasting = new AbortController();
    const lifetimes = listenerLifetimes(lasting);
    const combined = fresh.anySignal([
      new AbortController().signal,
      lasting.signal
    ]);
    expect(collected).toHaveLength(1);
    expect(collected[0]!.target).toBe(combined);
    expect(lifetimes[0]!.aborted).toBe(false);
    finalize!(collected[0]!.release);
    expect(lifetimes[0]!.aborted).toBe(true);
  });
});
