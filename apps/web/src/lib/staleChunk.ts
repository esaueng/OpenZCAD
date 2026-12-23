import {
  createElement,
  lazy,
  type ComponentType,
  type ComponentProps,
  type LazyExoticComponent,
  type ReactElement
} from 'react';

/**
 * A lazy chunk can fail after a deploy or a connection loss. The browser's
 * error does not distinguish those causes; only the build-version watch can
 * confirm an update. Preserve the workspace and offer user-controlled retry
 * or reload rather than claiming a deploy or reloading unsaved work.
 */

export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Unable to preload CSS/i.test(message)
  );
}

export const STALE_CHUNK_MESSAGE =
  'Part of OpenZCAD did not load. Reload when convenient, or check your connection if it keeps happening.';

/**
 * Said instead of {@link STALE_CHUNK_MESSAGE} while this browser is offline:
 * a reload then could lose the app shell itself, so it is never suggested.
 */
export const OFFLINE_CHUNK_MESSAGE =
  'You’re offline, so part of OpenZCAD could not load. Your work is saved on this device.';

/** True while the browser reports no connection. */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * How long after a reconnect a failed download is still put down to the
 * connection. Browsers report `online` before requests get through, and can
 * deliver the failure of a download begun offline after it.
 */
export const RECONNECT_SETTLE_MS = 2_000;
const RECONNECT_RETRY_MS = 250;

let wasOffline = isOffline();
let settledAt = 0;

/** True while offline and for {@link RECONNECT_SETTLE_MS} after it. */
function connectionUnsettled(): boolean {
  if (isOffline()) wasOffline = true;
  else if (wasOffline) {
    wasOffline = false;
    settledAt = performance.now() + RECONNECT_SETTLE_MS;
  }
  return wasOffline || performance.now() < settledAt;
}

if (typeof window !== 'undefined') {
  // Read on both, so an interruption counts even when nothing failed in it.
  window.addEventListener('offline', connectionUnsettled);
  window.addEventListener('online', connectionUnsettled);
}

/** Resolves on the next `online` event, or at once when already online. */
export function waitForOnline(): Promise<void> {
  return new Promise<void>((resolve) => {
    const connected = () => {
      if (isOffline()) return;
      window.removeEventListener('online', connected);
      resolve();
    };
    window.addEventListener('online', connected);
    connected();
  });
}

/**
 * Failures a loader is already retrying: the preload watch leaves them be,
 * so the workspace does not offer a Reload for a chunk about to load.
 */
const retryingFailures = new WeakSet<object>();

/**
 * Loads a chunk, and when the download failed because this browser is
 * offline, waits for the connection and tries again in place. The failed
 * surface used to reach the page's "Loading interrupted" card, whose only
 * way out was a reload — while offline, the one action that can lose the
 * app shell — and the state stayed after the connection returned. A browser
 * that re-fetches a failed dynamic import (Chromium does) recovers here; one
 * that does not fails again once online, and only then reports.
 * The tries go on until the connection has settled, so a chunk that is
 * really gone still fails then.
 */
export async function loadRetryingOnReconnect<T>(
  load: () => Promise<T>
): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (!isChunkLoadError(error) || !connectionUnsettled()) throw error;
      if (typeof error === 'object' && error !== null) {
        retryingFailures.add(error);
      }
      if (isOffline()) await waitForOnline();
      else
        await new Promise((resolve) => setTimeout(resolve, RECONNECT_RETRY_MS));
    }
  }
}

/**
 * What the workspace offers to reload for: a confirmed newer deployment, or
 * a download that failed without one (possibly just the connection).
 */
export type ReloadPrompt = 'update' | 'interrupted';

/** A confirmed newer deployment: optional, never urgent. */
export const NEW_VERSION_MESSAGE =
  'A newer OpenZCAD version is available. Reload when you are ready to use it.';

/** Avoid poisoning the browser module cache with a known-offline download. */
export async function loadWhenOnline<T>(load: () => Promise<T>): Promise<T> {
  if (isOffline()) await waitForOnline();
  return load();
}

/** `unsettled`: it failed offline, or before a reconnect had settled. */
type StaleChunkListener = (unsettled: boolean) => void;
const listeners = new Set<StaleChunkListener>();

/** Reports a chunk-load symptom, not proof of a newer deployment. */
export function onStaleChunk(listener: StaleChunkListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportStaleChunk(
  error?: unknown,
  unsettled = isOffline()
): void {
  if (error !== undefined) refreshFailedChunk(error);
  for (const listener of listeners) listener(unsettled);
}

/**
 * Until the Worker answered asset misses itself (`worker/assetFallback.ts`),
 * a missing chunk came back as the app shell, and `_headers` marked that HTML
 * immutable under the chunk's URL. A reload does not revalidate an immutable
 * entry, so the import kept failing. Fetching the failed URL past the cache
 * replaces the entry, and the reload the notice offers then loads the chunk.
 */
export function refreshFailedChunk(
  error: unknown,
  fetcher: typeof fetch | undefined = globalThis.fetch
): void {
  const url = failedChunkUrl(error);
  if (!url || typeof fetcher !== 'function') return;
  void fetcher(url.href, { cache: 'reload' })
    .then((response) => response.arrayBuffer())
    .catch(() => undefined);
}

/** The same-origin built chunk (`/assets/…`) a load failure names, if any. */
function failedChunkUrl(error: unknown): URL | null {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  const named =
    /(?:https?:\/\/[^\s'"]+)?\/assets\/[^\s'"]+?\.(?:js|css)\b/.exec(message);
  if (!named) return null;
  let url: URL;
  try {
    url = new URL(named[0], window.location.href);
  } catch {
    return null;
  }
  return url.origin === window.location.origin ? url : null;
}

function importChunkUrl<T>(url: string): Promise<T> {
  return import(/* @vite-ignore */ url) as Promise<T>;
}

/**
 * A loader of the built chunk `chunk` (its file name before the hash) whose
 * tries after a failed download ask for the chunk at a URL never asked for
 * before (#2550). Chrome 155 and earlier keep a failed module download for
 * the page's life, so a retry of the same `import()` failed again at once
 * until a reload, however long the wait. Each retry adds its own `retry`
 * query: a new module the browser fetches afresh, whose own imports resolve
 * to the very modules the rest of the app shares. Only a failure that names
 * `chunk` itself is retried so: one naming another file (a dependency of
 * it, a stylesheet) or none (Safari names none) is tried the plain way
 * again, as before, since a fresh copy of another module would be the
 * wrong module. A fresh try that fails is reported as a stale chunk, as
 * the build's own import would be. For chunks with no stylesheet of their
 * own: the fresh import skips the build's stylesheet preload.
 */
export function loadChunkRetryingFresh<T>(
  chunk: string,
  load: () => Promise<T>,
  importUrl: (url: string) => Promise<T> = importChunkUrl,
  /**
   * Where the chunk is when a failure names no file (Safari names none).
   * Only a caller that must recover without a reload passes it: its retry
   * then asks for the chunk afresh too (#2861, the collaboration room).
   */
  unnamedFailureUrl?: () => URL | null
): () => Promise<T> {
  const file = new RegExp(`^${escapeRegExp(chunk)}-[\\w-]+\\.js$`);
  let failed: URL | null = null;
  let retries = 0;
  return () => {
    if (!failed)
      return load().catch((error: unknown) => {
        const url = failedChunkUrl(error) ?? unnamedFailureUrl?.() ?? null;
        if (url && file.test(url.pathname.split('/').pop() ?? '')) failed = url;
        throw error;
      });
    retries += 1;
    const fresh = new URL(failed.href);
    fresh.searchParams.set('retry', String(retries));
    // Vite's preload helper announces a failed import, which offers the
    // Reload (`watchPreloadErrors`); a fresh import goes around it, so its
    // failure is reported here. A dependency of the chunk that failed is
    // kept failed by the same browsers, and only a reload clears it.
    return importUrl(fresh.href).catch((error: unknown) => {
      if (isChunkLoadError(error)) reportStaleChunk(error);
      throw error;
    });
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `React.lazy` that tells the workspace when a chunk cannot load before the
 * error reaches the panel's boundary, so the boundary's fallback and a
 * Reload notice land together.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors React.lazy's own constraint
export function lazyWithStaleChunkNotice<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(() =>
    loadRetryingOnReconnect(factory).catch((error: unknown) => {
      if (isChunkLoadError(error)) reportStaleChunk(error);
      throw error;
    })
  );
}

/**
 * Reports chunks that fail to load through Vite's preload helper, which wraps
 * every `import()` in the build and announces a failure as
 * `vite:preloadError`. The lazy panels above already report theirs; this
 * covers the plain `await import()` calls — the demo builders, the import
 * workers — whose failures otherwise reached only a status line. The event
 * is not cancelled: each caller still sees its own rejection.
 */
export function watchPreloadErrors(target: Window = window): () => void {
  const timers = new Set<number>();
  const listener = (event: Event) => {
    const error = (event as Event & { payload?: unknown }).payload;
    if (!isChunkLoadError(error)) return;
    // Vite announces the failure before the import rejects with this same
    // error; decide once the rejection has reached its importer, so a
    // warm-up's failure can be told apart from one the user is waiting on.
    // The connection may return before then, so its state is read now.
    const unsettled = connectionUnsettled();
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      if (!isSpeculativeFailure(error) && !isRetrying(error)) {
        reportStaleChunk(error, unsettled);
      }
    }, 0);
    timers.add(timer);
  };
  target.addEventListener('vite:preloadError', listener);
  return () => {
    target.removeEventListener('vite:preloadError', listener);
    for (const timer of timers) window.clearTimeout(timer);
    timers.clear();
  };
}

/**
 * Errors from warm-ups nobody asked for. They fail silently; the surface's
 * own load reports when the user actually opens it.
 */
const speculativeFailures = new WeakSet<object>();

function isRetrying(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && retryingFailures.has(error)
  );
}

function isSpeculativeFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    speculativeFailures.has(error)
  );
}

/** A lazy component that can be loaded ahead of its first use. */
export interface PreloadableLazy<P extends object> {
  (props: P): ReactElement;
  /** Loads and evaluates the chunk; later renders need no Suspense. */
  preload(): Promise<void>;
  /** Whether a render now shows the component rather than suspending. */
  isLoaded(): boolean;
}

/**
 * {@link lazyWithStaleChunkNotice} for a surface that opens on a click and
 * must not open empty. `React.lazy` suspends on its first render even when the
 * chunk is already in the HTTP cache — the module still evaluates
 * asynchronously — so Settings opened blank and the Move panel left a gap for
 * a few frames the first time. Preloaded (or once loaded), this renders the
 * component directly instead.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors React.lazy's own constraint
export function preloadableLazy<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): PreloadableLazy<ComponentProps<T>> {
  type P = ComponentProps<T>;
  let loaded: T | null = null;
  let pending: Promise<{ default: T }> | null = null;
  const load = () =>
    (pending ??= factory().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error: unknown) => {
        // A later render or preload may try again (the link may be back).
        pending = null;
        throw error;
      }
    ));
  // Only a render that fails reports a stale chunk: a warm-up that fails
  // offline is not something the user asked for or can see.
  const Lazy = lazy(() =>
    loadRetryingOnReconnect(load).catch((error: unknown) => {
      if (isChunkLoadError(error)) reportStaleChunk(error);
      throw error;
    })
  );
  const Preloadable = ((props: P) =>
    loaded
      ? createElement(loaded, props)
      : createElement(Lazy, props)) as PreloadableLazy<P>;
  Preloadable.preload = () =>
    load().then(
      () => undefined,
      (error: unknown) => {
        if (typeof error === 'object' && error !== null) {
          speculativeFailures.add(error);
        }
        throw error;
      }
    );
  Preloadable.isLoaded = () => loaded !== null;
  return Preloadable;
}
