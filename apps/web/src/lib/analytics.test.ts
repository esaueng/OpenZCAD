import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Analytics from './analytics';
let analytics: typeof Analytics;
let store: Map<string, string>;
let send: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(async () => {
  vi.resetModules();
  store = new Map();
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        }
      }
    })
  );
  vi.stubGlobal('location', { hostname: 'beta.zcad.app' });
  vi.stubGlobal('navigator', { doNotTrack: '0' });
  vi.stubGlobal('localStorage', window.localStorage);
  send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
  analytics = await import('./analytics');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('Glimpse explicit consent', () => {
  it('does not send from the packaged desktop origin even with a saved grant', () => {
    analytics.setAnalyticsEnabled(true);
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {} });
    expect(analytics.hasAnalyticsConsent()).toBe(true);
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.trackUsage('workspace_opened');
    expect(send).not.toHaveBeenCalled();
  });
  it('honors the cloud-off switch and cancels in-flight sends without revoking consent', async () => {
    const { setCloudFunctionsEnabled } = await import('./cloudMode');
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.setAnalyticsEnabled(true);
    analytics.trackUsage('workspace_opened');
    const signal = send.mock.calls[0]![1]!.signal!;
    setCloudFunctionsEnabled(false);
    expect(signal.aborted).toBe(true);
    expect(analytics.hasAnalyticsConsent()).toBe(true);
    analytics.trackUsage('feature_used');
    expect(send).toHaveBeenCalledOnce();
    setCloudFunctionsEnabled(true);
    analytics.trackUsage('feature_used');
    expect(send).toHaveBeenCalledTimes(2);
  });
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])(
    'keeps the stored grant revocable while privacy signals suppress sending: %j',
    (privacySignal) => {
      analytics.setAnalyticsEnabled(true);
      vi.stubGlobal('navigator', privacySignal);
      expect(analytics.hasAnalyticsConsent()).toBe(true);
      expect(analytics.isAnalyticsEnabled()).toBe(false);
      analytics.trackUsage('workspace_opened');
      expect(send).not.toHaveBeenCalled();
      analytics.setAnalyticsEnabled(false);
      vi.stubGlobal('navigator', {});
      expect(analytics.hasAnalyticsConsent()).toBe(false);
      analytics.trackUsage('workspace_opened');
      expect(store.size).toBe(0);
      expect(send).not.toHaveBeenCalled();
    }
  );
  it('defaults off, including the legacy default and opt-out preferences', () => {
    store.set('opencae.analytics.optOut.v1', '0');
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.trackUsage('workspace_opened');
    expect(send).not.toHaveBeenCalled();
  });
  it('sends only allowlisted values after explicit opt-in and never cookies or referrers', async () => {
    expect(analytics.setAnalyticsEnabled(true)).toBe(true);
    analytics.trackUsage('export_completed');
    expect(send).toHaveBeenCalledOnce();
    const [url, options] = send.mock.calls[0]!;
    if (!options) throw new Error('missing fetch options');
    expect(url).toBe('/api/glimpse/usage');
    expect(options.credentials).toBe('omit');
    expect(options.referrerPolicy).toBe('no-referrer');
    expect(
      JSON.parse(typeof options.body === 'string' ? options.body : '')
    ).toEqual({ event: 'export_completed', bucket: 'none' });
    expect([...store.values()]).toEqual(['granted-v2']);
    analytics.trackUsage('operation_latency', 1234);
    expect(JSON.parse(send.mock.calls[1]![1]!.body as string)).toEqual({
      event: 'operation_latency',
      bucket: '1s_10s'
    });
  });
  // Safari before 17.4 combines signals by hand; each completed send left a
  // listener on the offline switch (#2816).
  it('leaves completed sends off the offline switch without AbortSignal.any', async () => {
    vi.stubGlobal(
      'AbortSignal',
      new Proxy(AbortSignal, {
        get: (target, key) =>
          key === 'any' ? undefined : (Reflect.get(target, key) as unknown)
      })
    );
    const { setCloudFunctionsEnabled } = await import('./cloudMode');
    analytics.setAnalyticsEnabled(true);
    for (let sent = 0; sent < 12; sent += 1) {
      analytics.trackUsage('workspace_opened');
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(sent + 1));
      // Let the send settle and leave the pending set.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const completed = send.mock.calls.map(([, init]) => init!.signal!);
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.trackUsage('workspace_opened');
    const inFlight = send.mock.calls.at(-1)![1]!.signal!;

    setCloudFunctionsEnabled(false);

    expect(completed.filter((signal) => signal.aborted)).toEqual([]);
    expect(inFlight.aborted).toBe(true);
    setCloudFunctionsEnabled(true);
    analytics.trackUsage('workspace_opened');
    const withdrawn = send.mock.calls.at(-1)![1]!.signal!;
    analytics.setAnalyticsEnabled(false);
    expect(withdrawn.aborted).toBe(true);
  });
  it('withdraws immediately and aborts in-flight sends without reload or retries', () => {
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.setAnalyticsEnabled(true);
    analytics.trackUsage('workspace_opened');
    const signal = send.mock.calls[0]![1]!.signal as AbortSignal;
    analytics.setAnalyticsEnabled(false);
    expect(signal.aborted).toBe(true);
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.trackUsage('export_completed');
    expect(send).toHaveBeenCalledOnce();
  });
  it('fails closed when preference storage is blocked, including withdrawal write failures', () => {
    analytics.setAnalyticsEnabled(true);
    vi.spyOn(window.localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    analytics.setAnalyticsEnabled(false);
    analytics.trackUsage('workspace_opened');
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(analytics.setAnalyticsEnabled(true)).toBe(false);
    expect(analytics.isAnalyticsEnabled()).toBe(false);
  });
  it('rechecks consent on every send and follows cross-tab withdrawal', () => {
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.setAnalyticsEnabled(true);
    analytics.trackUsage('workspace_opened');
    store.clear();
    const event = new Event('storage');
    Object.defineProperty(event, 'key', { value: null });
    window.dispatchEvent(event);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    analytics.trackUsage('feature_used');
    expect(send).toHaveBeenCalledOnce();
  });
  it('follows a cross-tab opt-in after a successful local withdrawal', () => {
    analytics.setAnalyticsEnabled(true);
    analytics.setAnalyticsEnabled(false);
    store.set('openzcad.glimpse.consent.v1', 'granted-v2');
    const event = new Event('storage');
    Object.defineProperty(event, 'key', {
      value: 'openzcad.glimpse.consent.v1'
    });
    window.dispatchEvent(event);
    expect(analytics.hasAnalyticsConsent()).toBe(true);
    analytics.trackUsage('workspace_opened');
    expect(send).toHaveBeenCalledOnce();
  });
  it('retains the local safety latch after a failed withdrawal despite cross-tab changes', () => {
    analytics.setAnalyticsEnabled(true);
    vi.spyOn(window.localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(analytics.setAnalyticsEnabled(false)).toBe(false);
    const event = new Event('storage');
    Object.defineProperty(event, 'key', {
      value: 'openzcad.glimpse.consent.v1'
    });
    window.dispatchEvent(event);
    expect(analytics.hasAnalyticsConsent()).toBe(false);
    analytics.trackUsage('workspace_opened');
    expect(send).not.toHaveBeenCalled();
  });
  it('honors DNT and GPC and rejects free-text events and invalid timings', () => {
    analytics.setAnalyticsEnabled(true);
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    analytics.trackUsage('workspace_opened');
    vi.stubGlobal('navigator', { doNotTrack: '1' });
    analytics.trackUsage('workspace_opened');
    vi.stubGlobal('navigator', {});
    analytics.trackUsage('operation_latency', Infinity);
    analytics.trackUsage('operation_latency', -1);
    analytics.trackUsage(
      'private.step' as Parameters<typeof analytics.trackUsage>[0]
    );
    expect(send).not.toHaveBeenCalled();
  });
  it('never throws or retries when delivery fails synchronously', () => {
    analytics.setAnalyticsEnabled(true);
    send.mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(() => analytics.trackUsage('export_completed')).not.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
});

it('requires fresh consent for expanded diagnostics and never includes raw data in reports', () => {
  store.set('openzcad.glimpse.consent.v1', 'granted-v1');
  analytics.trackDetail('error_runtime');
  expect(send).not.toHaveBeenCalled();
  analytics.setAnalyticsEnabled(true);
  analytics.trackDetail('error_runtime');
  analytics.trackDetail('private.step');
  analytics.trackDetail('project_size', 'private-project');
  expect(analytics.diagnosticReport()).toEqual({
    schema: 2,
    app: 'openzcad',
    rows: [{ event: 'error_runtime', bucket: 'none', count: 1 }]
  });
  expect(send).toHaveBeenCalledOnce();
  analytics.setAnalyticsEnabled(false);
  expect(analytics.diagnosticReport().rows).toEqual([]);
});
it('records only coarse validated size and part observations', () => {
  analytics.setAnalyticsEnabled(true);
  analytics.trackSize('project_size', 1048576);
  analytics.trackParts(7);
  analytics.trackParts(-1);
  analytics.trackParts(Infinity);
  analytics.trackSize('project_size', NaN);
  expect(analytics.diagnosticReport().rows).toEqual([
    { event: 'project_size', bucket: '1_10mib', count: 1 },
    { event: 'part_count', bucket: '2_10', count: 1 }
  ]);
});

it('honors a persisted cloud-off choice on cold boot and after another tab changes it', async () => {
  store.set('openzcad-cloud-functions-enabled:v1', 'false');
  store.set('openzcad.glimpse.consent.v1', 'granted-v2');
  vi.resetModules();
  analytics = await import('./analytics');
  analytics.trackUsage('workspace_opened');
  expect(send).not.toHaveBeenCalled();
  const { setCloudFunctionsEnabled } = await import('./cloudMode');
  setCloudFunctionsEnabled(true);
  analytics.trackUsage('workspace_opened');
  expect(send).toHaveBeenCalledOnce();
  store.set('openzcad-cloud-functions-enabled:v1', 'false');
  analytics.trackDetail('error_runtime');
  expect(send).toHaveBeenCalledOnce();
});

it('never sends or reports a kernel refusal, even after opt-in', () => {
  // The consent text does not name it and Glimpse has not reviewed it.
  analytics.setAnalyticsEnabled(true);
  for (const bucket of [
    'none',
    'boolean|boolean|cut|internal|operation_failed|build-failed|none|none'
  ])
    analytics.trackDetail('kernel_refused', bucket);
  expect(send).not.toHaveBeenCalled();
  expect(analytics.diagnosticReport().rows).toEqual([]);
});

describe('Basic workspace sessions', () => {
  it('counts a visible startup once with optional analytics off', () => {
    const page = Object.assign(new EventTarget(), {
      visibilityState: 'hidden'
    });
    vi.stubGlobal('document', page);
    analytics.trackWorkspaceSession();
    expect(send).not.toHaveBeenCalled();
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    analytics.trackWorkspaceSession();
    expect(analytics.hasAnalyticsConsent()).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '/api/glimpse/workspace-session',
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      })
    );
    expect(send.mock.calls[0]?.[1]).not.toHaveProperty('body');
  });

  it.each(['cloud off', 'DNT', 'GPC', 'desktop'])(
    'skips the startup count with %s',
    (mode) => {
      vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), { visibilityState: 'visible' })
      );
      if (mode === 'cloud off')
        store.set('openzcad-cloud-functions-enabled:v1', 'false');
      if (mode === 'DNT') vi.stubGlobal('navigator', { doNotTrack: '1' });
      if (mode === 'GPC')
        vi.stubGlobal('navigator', { globalPrivacyControl: true });
      if (mode === 'desktop')
        Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {} });
      analytics.trackWorkspaceSession();
      expect(send).not.toHaveBeenCalled();
    }
  );
});

describe('library counts', () => {
  it('requires separate permission and transmits fixed codes only', () => {
    analytics.setAnalyticsEnabled(true);
    analytics.trackDetail('library_view', 'rack');
    analytics.trackLibraryView('rack');
    expect(send).not.toHaveBeenCalled();
    analytics.setAnalyticsEnabled(false);
    analytics.setLibraryConsent(true);
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    vi.stubGlobal('document', {
      referrer: 'https://www.printables.com/model/secret?width=55'
    });
    analytics.trackLibraryView('rack');
    analytics.trackLibraryView('bin', false);
    analytics.trackLibrary('library_order', 'rack');
    analytics.trackLibraryView('secret.step');
    expect(
      send.mock.calls.map(
        ([, init]) => JSON.parse(init?.body as string) as unknown
      )
    ).toEqual([
      { event: 'library_view', bucket: 'rack' },
      { event: 'library_printables', bucket: 'rack' },
      { event: 'library_view', bucket: 'bin' }
    ]);
    expect(send.mock.calls[0]![1]).toMatchObject({
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    });
    analytics.setLibraryConsent(false);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(store.size).toBe(0);
  });
  it('counts a return only once on a later UTC day, rejecting lookalike domains', () => {
    vi.stubGlobal('document', {
      referrer: 'https://www.printables.com.invalid/'
    });
    analytics.setLibraryConsent(true);
    store.set('openzcad.glimpse.library.day', '2001-01-01');
    analytics.trackLibraryView('bin');
    analytics.trackLibraryView('catalog');
    expect(
      send.mock.calls.map(
        ([, init]) => JSON.parse(init?.body as string) as unknown
      )
    ).toEqual([
      { event: 'library_view', bucket: 'bin' },
      { event: 'library_return', bucket: 'bin' },
      { event: 'library_view', bucket: 'catalog' }
    ]);
  });
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])(
    'respects privacy signals %j',
    (signal) => {
      analytics.setLibraryConsent(true);
      vi.stubGlobal('navigator', signal);
      analytics.trackLibraryView('bin');
      analytics.trackLibrary('library_editor', 'bin');
      expect([...store.values()]).toEqual(['granted']);
      expect(send).not.toHaveBeenCalled();
    }
  );
});

describe('optional web visits', () => {
  const endpoint = 'https://glimpse.esau.app/t/event';
  const page = (hostname = 'beta.zcad.app') => {
    Object.assign(window, {
      location: {
        hostname,
        origin: 'https://' + hostname,
        pathname: '/private',
        search: '?name=secret'
      }
    });
    vi.stubGlobal(
      'document',
      Object.assign(new EventTarget(), { visibilityState: 'visible' })
    );
  };
  it.each([
    ['beta.zcad.app', 'gl_806c4bc5d09d3218'],
    ['zcad.app', 'gl_570900c2a5c3765e'],
    ['stable.zcad.app', 'gl_570900c2a5c3765e']
  ])(
    'sends one fixed root view on %s only after separate permission',
    (hostname, site) => {
      page(hostname);
      analytics.setAnalyticsEnabled(true);
      expect(analytics.hasVisitConsent()).toBe(false);
      analytics.trackWorkspaceSession();
      expect(send).not.toHaveBeenCalledWith(endpoint, expect.anything());
      send.mockClear();
      expect(analytics.setVisitConsent(true)).toBe(true);
      analytics.setVisitConsent(true);
      expect(send).toHaveBeenCalledExactlyOnceWith(
        endpoint,
        expect.objectContaining({
          method: 'POST',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          body: JSON.stringify({ v: 2, site, kind: 'view', page: '/' })
        })
      );
      analytics.setVisitConsent(false);
      expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
      expect(analytics.hasAnalyticsConsent()).toBe(true);
    }
  );
  it('honors a saved grant only after visibility and follows cross-tab withdrawal', () => {
    page();
    Object.assign(document, { visibilityState: 'hidden' });
    store.set('openzcad.glimpse.visits.v1', 'yes');
    analytics.trackWorkspaceSession();
    expect(send).not.toHaveBeenCalled();
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    const visit = send.mock.calls.find(([url]) => url === endpoint);
    expect(visit).toBeDefined();
    store.clear();
    window.dispatchEvent(Object.assign(new Event('storage'), { key: null }));
    expect(visit![1]!.signal!.aborted).toBe(true);
  });
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])(
    'respects %j',
    (signal) => {
      page();
      vi.stubGlobal('navigator', signal);
      analytics.setVisitConsent(true);
      expect(send).not.toHaveBeenCalled();
    }
  );
  it('does not count preview origins or trust blocked storage', () => {
    page('preview.workers.dev');
    analytics.setVisitConsent(true);
    page();
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(analytics.setVisitConsent(true)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it('stops visits with cloud features and excludes packaged apps', async () => {
    page();
    const cloud = await import('./cloudMode');
    cloud.setCloudFunctionsEnabled(false);
    analytics.setVisitConsent(true);
    expect(send).not.toHaveBeenCalled();
    cloud.setCloudFunctionsEnabled(true);
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true
    });
    analytics.setVisitConsent(true);
    expect(send).not.toHaveBeenCalled();
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    analytics.setVisitConsent(true);
    expect(send).toHaveBeenCalledOnce();
    cloud.setCloudFunctionsEnabled(false);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });
});
