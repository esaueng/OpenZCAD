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
});
