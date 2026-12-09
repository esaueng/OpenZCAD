import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_FUNCTIONS_STORAGE_KEY,
  CloudFunctionsDisabledError,
  assertCloudFunctionsEnabled,
  cloudFunctionsAreEnabled,
  cloudRequestSignal,
  combineAbortSignals,
  openCloudRequest,
  releaseAfterBody,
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
    const { signal } = openCloudRequest(caller.signal);
    expect(signal.aborted).toBe(false);
    caller.abort(new Error('deadline'));
    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).message).toBe('deadline');
  });

  it('follows the offline switch', () => {
    withoutAny();
    const { signal } = openCloudRequest(new AbortController().signal);
    setCloudFunctionsEnabled(false);
    expect(signal.aborted).toBe(true);
  });

  it('starts aborted when a signal already is', () => {
    withoutAny();
    const caller = new AbortController();
    caller.abort();
    expect(combineAbortSignals([caller.signal]).signal.aborted).toBe(true);
  });

  // Each request's listener on the page-wide offline switch outlived it
  // unless its caller aborted (#2816). A listener still attached would abort
  // its request's signal when cloud features go off.
  it('leaves nothing on the offline switch once requests are released', () => {
    withoutAny();
    const offline = cloudRequestSignal();
    const added = vi.spyOn(offline, 'addEventListener');
    const completed = Array.from({ length: 50 }, () => {
      const request = openCloudRequest(new AbortController().signal);
      request.release();
      return request.signal;
    });
    const inFlight = openCloudRequest(new AbortController().signal);
    expect(added).toHaveBeenCalledTimes(51);

    setCloudFunctionsEnabled(false);

    expect(completed.filter((signal) => signal.aborted)).toEqual([]);
    expect(inFlight.signal.aborted).toBe(true);
  });

  it('still follows the caller after another request is released', () => {
    withoutAny();
    openCloudRequest(new AbortController().signal).release();
    const caller = new AbortController();
    const { signal } = openCloudRequest(caller.signal);
    caller.abort(new Error('stop'));
    expect((signal.reason as Error).message).toBe('stop');
  });
});

describe('releasing a cloud request after its body', () => {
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

  function counted(signal: AbortSignal | null = null) {
    const lifetime = openCloudRequest(signal ?? new AbortController().signal);
    const release = vi.fn(lifetime.release);
    return { ...lifetime, release };
  }

  it('releases once the body is read to the end, not before', async () => {
    withoutAny();
    const request = counted();
    const response = releaseAfterBody(
      new Response('{"ok":true}', {
        status: 201,
        statusText: 'Created',
        headers: { 'content-type': 'application/json' }
      }),
      request
    );
    expect(request.release).not.toHaveBeenCalled();
    expect(response.status).toBe(201);
    expect(response.statusText).toBe('Created');
    expect(response.headers.get('content-type')).toBe('application/json');

    expect(await response.json()).toEqual({ ok: true });
    expect(request.release).toHaveBeenCalled();
    setCloudFunctionsEnabled(false);
    expect(request.signal.aborted).toBe(false);
  });

  it('keeps an unread body cancellable by the offline switch', () => {
    withoutAny();
    const request = counted();
    releaseAfterBody(new Response('pending'), request);

    setCloudFunctionsEnabled(false);

    expect(request.signal.aborted).toBe(true);
  });

  it('releases when the body is cancelled or there is none', async () => {
    withoutAny();
    const cancelled = counted();
    await releaseAfterBody(new Response('x'), cancelled).body?.cancel();
    expect(cancelled.release).toHaveBeenCalled();

    const empty = counted();
    releaseAfterBody(new Response(null, { status: 204 }), empty);
    expect(empty.release).toHaveBeenCalled();
  });

  it('releases an error response at once, read or not', () => {
    withoutAny();
    const request = counted();
    const response = new Response('{"error":"busy"}', { status: 429 });
    expect(releaseAfterBody(response, request)).toBe(response);
    expect(request.release).toHaveBeenCalled();
  });

  it('fails a paused reader as soon as its source fails', async () => {
    withoutAny();
    const request = counted();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
        controller.enqueue(new TextEncoder().encode('first'));
      }
    });
    const reader = releaseAfterBody(
      new Response(body),
      request
    ).body!.getReader();
    expect((await reader.read()).done).toBe(false);

    source.error(new Error('reset'));

    await expect(reader.closed).rejects.toThrow('reset');
    expect(request.release).toHaveBeenCalled();
  });

  it('releases when the body fails', async () => {
    withoutAny();
    const request = counted();
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('reset'));
      }
    });
    await expect(
      releaseAfterBody(new Response(failing), request).text()
    ).rejects.toThrow('reset');
    expect(request.release).toHaveBeenCalled();
  });

  it('returns the response untouched when nothing needs releasing', () => {
    const response = new Response('native');
    const request = openCloudRequest(new AbortController().signal);
    expect(request.needsRelease).toBe(false);
    expect(releaseAfterBody(response, request)).toBe(response);
  });
});
