import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import {
  isChunkLoadError,
  loadChunkRetryingFresh,
  loadWhenOnline,
  lazyWithStaleChunkNotice,
  loadRetryingOnReconnect,
  onStaleChunk,
  RECONNECT_SETTLE_MS,
  refreshFailedChunk,
  watchPreloadErrors
} from './staleChunk';

function loaderOf(component: unknown): () => Promise<unknown> {
  // React.lazy stores the loader on the exotic component; calling it is what
  // the first render would do.
  return (component as { _payload: { _result: () => Promise<unknown> } })
    ._payload._result;
}

/** Lets the preload-error watcher make its deferred decision. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('stale chunk handling', () => {
  it('recognises the chunk-load failures browsers raise after a deploy', () => {
    expect(
      isChunkLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: https://zcad.app/assets/ModelingOperationsForm-BjEcM817.js'
        )
      )
    ).toBe(true);
    expect(
      isChunkLoadError(new TypeError('Importing a module script failed.'))
    ).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of null'))).toBe(
      false
    );
  });

  it('tells subscribers about a missing chunk and still rejects the import', async () => {
    const listener = vi.fn();
    const stop = onStaleChunk(listener);
    const Lazy = lazyWithStaleChunkNotice(() =>
      Promise.reject(
        new TypeError('Failed to fetch dynamically imported module: x.js')
      )
    );
    await expect(loaderOf(Lazy)()).rejects.toThrow('dynamically imported');
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stays quiet for an ordinary import error', async () => {
    const listener = vi.fn();
    const stop = onStaleChunk(listener);
    const Lazy = lazyWithStaleChunkNotice(() =>
      Promise.reject(new Error('module threw during evaluation'))
    );
    await expect(loaderOf(Lazy)()).rejects.toThrow('module threw');
    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe('preload errors', () => {
  it('reports a chunk the preload helper could not load, and only that', async () => {
    const listener = vi.fn();
    const stopListening = onStaleChunk(listener);
    const stopWatching = watchPreloadErrors(window);
    const fire = (payload: unknown) => {
      const event = new Event('vite:preloadError', { cancelable: true });
      Object.assign(event, { payload });
      window.dispatchEvent(event);
      return event;
    };
    const event = fire(
      new TypeError(
        'Failed to fetch dynamically imported module: https://zcad.app/assets/demos-BLYQ4WoN.js'
      )
    );
    await nextTask();
    expect(listener).toHaveBeenCalledOnce();
    // The caller still gets its own rejection.
    expect(event.defaultPrevented).toBe(false);
    fire(new Error('Cannot read properties of null'));
    await nextTask();
    expect(listener).toHaveBeenCalledOnce();
    stopWatching();
    fire(new TypeError('Importing a module script failed.'));
    await nextTask();
    expect(listener).toHaveBeenCalledOnce();
    stopListening();
  });
});

describe('preloadableLazy', () => {
  it('renders a preloaded component on its first render, without suspending', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { Suspense, createElement } = await import('react');
    const { preloadableLazy } = await import('./staleChunk');
    const Surface = preloadableLazy(() =>
      Promise.resolve({
        default: ({ label }: { label: string }) =>
          createElement('p', null, label)
      })
    );
    await Surface.preload();
    render(
      createElement(
        Suspense,
        { fallback: createElement('p', null, 'loading') },
        createElement(Surface, { label: 'Settings' })
      )
    );
    expect(screen.getByText('Settings')).toBeTruthy();
    expect(screen.queryByText('loading')).toBeNull();
  });

  it('keeps a surface mounted when its chunk lands after a first render', async () => {
    const { act, render, screen } = await import('@testing-library/react');
    const { Suspense, createElement, useState } = await import('react');
    const { preloadableLazy } = await import('./staleChunk');
    let mounts = 0;
    function Keypad({ label }: { label: string }) {
      useState(() => (mounts += 1));
      return createElement('p', null, label);
    }
    let finish!: (module: { default: typeof Keypad }) => void;
    const Surface = preloadableLazy(
      () =>
        new Promise<{ default: typeof Keypad }>((resolve) => (finish = resolve))
    );
    const tree = (label: string) =>
      createElement(
        Suspense,
        { fallback: createElement('p', null, 'loading') },
        createElement(Surface, { label })
      );
    const { rerender } = render(tree('1'));
    await act(async () => {
      finish({ default: Keypad });
      await Promise.resolve();
    });
    expect(screen.getByText('1')).toBeTruthy();
    // The parent re-renders (a keystroke's preview): same instance, no
    // remount. The lazy element never commits — the boundary shows its
    // fallback, and the retry already renders the loaded component.
    rerender(tree('12'));
    expect(screen.getByText('12')).toBeTruthy();
    expect(mounts).toBe(1);
  });

  it('does not report a stale chunk when only a preload fails', async () => {
    const { preloadableLazy } = await import('./staleChunk');
    const listener = vi.fn();
    const stop = onStaleChunk(listener);
    const Surface = preloadableLazy(() =>
      Promise.reject(
        new TypeError('Failed to fetch dynamically imported module: x.js')
      )
    );
    await expect(Surface.preload()).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe('warm-up failures', () => {
  it('keeps a failed warm-up out of the preload-error notice', async () => {
    const { preloadableLazy } = await import('./staleChunk');
    const listener = vi.fn();
    const stopNotice = onStaleChunk(listener);
    const target = new EventTarget() as unknown as Window;
    const stopWatch = watchPreloadErrors(target);
    const failure = new TypeError(
      'Failed to fetch dynamically imported module: settings.js'
    );
    const Surface = preloadableLazy(() => {
      // Vite announces the failed preload before the import rejects.
      const event = new Event('vite:preloadError') as Event & {
        payload?: unknown;
      };
      event.payload = failure;
      target.dispatchEvent(event);
      return Promise.reject(failure);
    });
    await expect(Surface.preload()).rejects.toThrow();
    await nextTask();
    expect(listener).not.toHaveBeenCalled();
    // A load nobody started speculatively still reports.
    const event = new Event('vite:preloadError') as Event & {
      payload?: unknown;
    };
    event.payload = new TypeError(
      'Failed to fetch dynamically imported module: demos.js'
    );
    target.dispatchEvent(event);
    await nextTask();
    expect(listener).toHaveBeenCalledTimes(1);
    stopWatch();
    stopNotice();
  });

  it('still reports an unrelated import that fails while a warm-up is in flight', async () => {
    const { preloadableLazy } = await import('./staleChunk');
    const listener = vi.fn();
    const stopNotice = onStaleChunk(listener);
    const target = new EventTarget() as unknown as Window;
    const stopWatch = watchPreloadErrors(target);
    // A slow warm-up that has not settled.
    const Surface = preloadableLazy(() => new Promise<never>(() => undefined));
    void Surface.preload();
    const event = new Event('vite:preloadError') as Event & {
      payload?: unknown;
    };
    event.payload = new TypeError(
      'Failed to fetch dynamically imported module: demos.js'
    );
    target.dispatchEvent(event);
    await nextTask();
    expect(listener).toHaveBeenCalledTimes(1);
    stopWatch();
    stopNotice();
  });
});

describe('loadWhenOnline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts no download while offline, then loads once the link is back', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const load = vi.fn(() => Promise.resolve('chunk'));
    const result = loadWhenOnline(load);
    await nextTask();
    expect(load).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await expect(result).resolves.toBe('chunk');
    expect(load).toHaveBeenCalledOnce();
  });

  it('refetches the failed chunk past the cache so a reload can load it', () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('export {}'));
    refreshFailedChunk(
      new TypeError(
        `error loading dynamically imported module: ${window.location.origin}/assets/ViewModeBar-CRN-hUHX.js`
      ),
      fetcher
    );
    expect(fetcher).toHaveBeenCalledWith(
      `${window.location.origin}/assets/ViewModeBar-CRN-hUHX.js`,
      { cache: 'reload' }
    );
  });

  it('resolves a CSS preload path and leaves other origins alone', () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(''));
    refreshFailedChunk(
      new Error('Unable to preload CSS for /assets/EncryptionSettings-x.css'),
      fetcher
    );
    refreshFailedChunk(
      new Error(
        'Failed to fetch dynamically imported module: https://elsewhere.example/assets/a.js'
      ),
      fetcher
    );
    refreshFailedChunk(new Error('Importing a module script failed.'), fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![0]).toBe(
      `${window.location.origin}/assets/EncryptionSettings-x.css`
    );
  });
});

describe('loadRetryingOnReconnect', () => {
  // One clock for all of them: the module keeps when a reconnect settles.
  beforeAll(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.advanceTimersByTime(RECONNECT_SETTLE_MS);
    vi.restoreAllMocks();
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const chunkError = () =>
    new TypeError(
      'Failed to fetch dynamically imported module: https://zcad.app/assets/ViewerShell-x.js'
    );

  it('waits for the connection after an offline chunk failure, then loads in place', async () => {
    // 13 November review I5: the surface used to reach the page's
    // "Loading interrupted" card, with Reload as the only way out.
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const listener = vi.fn();
    const stopListening = onStaleChunk(listener);
    const stopWatching = watchPreloadErrors(window);
    const failure = chunkError();
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue('chunk');
    const result = loadRetryingOnReconnect(load);
    // The preload helper announces the same failure; it is being retried,
    // so no Reload is offered for it.
    const event = new Event('vite:preloadError');
    Object.assign(event, { payload: failure });
    window.dispatchEvent(event);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await expect(result).resolves.toBe('chunk');
    expect(load).toHaveBeenCalledTimes(2);
    stopWatching();
    stopListening();
  });

  it('retries quietly while a reconnect settles', async () => {
    // Browsers report `online` before requests get through, and deliver the
    // failure of a download begun offline after it; the workspace then kept
    // a Reload chip for a chunk that had loaded.
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    const listener = vi.fn();
    const stopListening = onStaleChunk(listener);
    const stopWatching = watchPreloadErrors(window);
    const load = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(() => {
        const failure = chunkError();
        const event = new Event('vite:preloadError');
        Object.assign(event, { payload: failure });
        window.dispatchEvent(event);
        return Promise.reject(failure);
      })
      .mockResolvedValue('chunk');
    const result = loadRetryingOnReconnect(load);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBe('chunk');
    expect(load).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
    stopWatching();
    stopListening();
  });

  it('rejects a chunk that still fails once the connection has settled', async () => {
    // No `online` event: the state alone must end the retries.
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    onLine.mockReturnValue(true);
    const load = vi.fn(() => Promise.reject(chunkError()));
    const result = expect(loadRetryingOnReconnect(load)).rejects.toThrow(
      'dynamically imported'
    );
    await vi.advanceTimersByTimeAsync(RECONNECT_SETTLE_MS + 250);
    await result;
    expect(load.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('puts a preload error down to the connection until it has settled', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const listener = vi.fn();
    const stopListening = onStaleChunk(listener);
    const stopWatching = watchPreloadErrors(window);
    const announce = () => {
      const event = new Event('vite:preloadError');
      Object.assign(event, {
        payload: new TypeError(
          'Failed to fetch dynamically imported module: https://zcad.app/assets/savedViews-x.js'
        )
      });
      window.dispatchEvent(event);
    };
    // Announced offline, heard once the connection is back.
    announce();
    onLine.mockReturnValue(true);
    vi.advanceTimersByTime(0);
    // Announced just after it returned.
    announce();
    vi.advanceTimersByTime(0);
    expect(listener.mock.calls).toEqual([[true], [true]]);
    vi.advanceTimersByTime(RECONNECT_SETTLE_MS);
    announce();
    vi.advanceTimersByTime(0);
    expect(listener.mock.calls).toEqual([[true], [true], [false]]);
    stopWatching();
    stopListening();
  });

  it('rejects at once online, and for any other failure', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const failure = chunkError();
    await expect(
      loadRetryingOnReconnect(() => Promise.reject(failure))
    ).rejects.toBe(failure);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const broken = new Error('Cannot read properties of null');
    await expect(
      loadRetryingOnReconnect(() => Promise.reject(broken))
    ).rejects.toBe(broken);
  });
});

describe('loadChunkRetryingFresh (#2550)', () => {
  const failure = (file: string) =>
    new TypeError(
      `Failed to fetch dynamically imported module: ${window.location.origin}/assets/${file}`
    );

  it('asks for the chunk at a fresh URL on every retry after its download failed', async () => {
    // Chrome 155 and earlier keep a failed module download for the page:
    // a retry of the same import() failed again without fetching.
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(failure('ConfigurationRowsHost-AbC_12-x.js'));
    const importUrl = vi
      .fn<(url: string) => Promise<string>>()
      .mockRejectedValueOnce(
        failure('ConfigurationRowsHost-AbC_12-x.js?retry=1')
      )
      .mockResolvedValue('module');
    const loader = loadChunkRetryingFresh(
      'ConfigurationRowsHost',
      load,
      importUrl
    );
    await expect(loader()).rejects.toThrow(/dynamically imported module/);
    await expect(loader()).rejects.toThrow(/dynamically imported module/);
    await expect(loader()).resolves.toBe('module');
    expect(load).toHaveBeenCalledOnce();
    expect(importUrl.mock.calls.map(([url]) => url)).toEqual([
      `${window.location.origin}/assets/ConfigurationRowsHost-AbC_12-x.js?retry=1`,
      `${window.location.origin}/assets/ConfigurationRowsHost-AbC_12-x.js?retry=2`
    ]);
  });

  it('reports a fresh try that fails as a stale chunk, as the build’s own import is', async () => {
    // The fresh import goes around Vite's preload helper and its
    // `vite:preloadError`: a dependency kept failed by the browser would
    // otherwise retry for ever with no Reload offered.
    const listener = vi.fn();
    const stop = onStaleChunk(listener);
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(''));
    try {
      const loader = loadChunkRetryingFresh(
        'ConfigurationRowsHost',
        () => Promise.reject(failure('ConfigurationRowsHost-AbC.js')),
        () => Promise.reject(failure('ConfigurationRowsHost-AbC.js?retry=1'))
      );
      await expect(loader()).rejects.toThrow();
      expect(listener).not.toHaveBeenCalled();
      await expect(loader()).rejects.toThrow();
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      stop();
      fetcher.mockRestore();
    }
  });

  it('asks afresh at the URL a caller names when the failure names none (#2861)', async () => {
    // Safari's import errors name no file; the collaboration room still
    // has to rejoin without a reload, so it names its chunk itself.
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new TypeError('Importing a module script failed.'));
    const importUrl = vi
      .fn<(url: string) => Promise<string>>()
      .mockResolvedValue('module');
    const loader = loadChunkRetryingFresh(
      'collaborationRoom',
      load,
      importUrl,
      () => new URL('/assets/collaborationRoom-AbC_12.js', window.location.href)
    );
    await expect(loader()).rejects.toThrow(/module script failed/);
    await expect(loader()).resolves.toBe('module');
    expect(load).toHaveBeenCalledOnce();
    expect(importUrl.mock.calls.map(([url]) => url)).toEqual([
      `${window.location.origin}/assets/collaborationRoom-AbC_12.js?retry=1`
    ]);
  });

  it('tries the plain import again when the failure names another file or none', async () => {
    // A fresh copy of a dependency would be the wrong module.
    for (const error of [
      failure('react-Dq3x9.js'),
      failure('ConfigurationRowsHostExtra-Dq3x9.js'),
      new TypeError('Importing a module script failed.'),
      new TypeError(
        'Failed to fetch dynamically imported module: https://elsewhere.example/assets/ConfigurationRowsHost-AbC.js'
      )
    ]) {
      const load = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(error)
        .mockResolvedValue('module');
      const importUrl = vi.fn<(url: string) => Promise<string>>();
      const loader = loadChunkRetryingFresh(
        'ConfigurationRowsHost',
        load,
        importUrl
      );
      await expect(loader()).rejects.toBe(error);
      await expect(loader()).resolves.toBe('module');
      expect(load).toHaveBeenCalledTimes(2);
      expect(importUrl).not.toHaveBeenCalled();
    }
  });
});
