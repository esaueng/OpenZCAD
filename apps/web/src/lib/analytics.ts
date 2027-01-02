import {
  CLOUD_FUNCTIONS_STORAGE_KEY,
  cloudFunctionsAreEnabled,
  cloudRequestSignal,
  openCloudRequest,
  type CloudRequestLifetime
} from './cloudMode';
import { isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';
import { DEPLOYMENT_REALM } from './deploymentRealm';

import {
  expandedMetric,
  libraryMetric,
  type LIBRARY_EVENTS,
  type Report
} from './glimpseContract';
// Glimpse optional analytics: app-scoped consent preference, never a visitor ID.
const CONSENT_KEY = 'openzcad.glimpse.consent.v1';
const LIBRARY_KEY = 'openzcad.glimpse.library.v1';
const LIBRARY_DAY = 'openzcad.glimpse.library.day';
let libraryWithdrawn = false;
const EVENTS = [
  'workspace_opened',
  'export_completed',
  'export_failed',
  'solver_completed',
  'solver_failed',
  'workflow_model',
  'workflow_mesh',
  'workflow_setup',
  'workflow_run',
  'workflow_results',
  'feature_used',
  'operation_latency'
] as const;
export type UsageEvent = (typeof EVENTS)[number];
let withdrawn = false;
const pending = new Set<AbortController>();
function stopPending(): void {
  for (const controller of pending) controller.abort();
  pending.clear();
  reportCounts.clear();
}
export function hasAnalyticsConsent(): boolean {
  if (withdrawn || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(CONSENT_KEY) === 'granted-v2';
  } catch {
    return false;
  }
}
export function isAnalyticsEnabled(): boolean {
  return hasAnalyticsConsent() && canSendBrowserAnalytics();
}
function canSendBrowserAnalytics(): boolean {
  // Recheck the persisted master switch too: cold boot/module ordering and
  // changes in another tab must never turn an offline choice into a send.
  try {
    if (window.localStorage.getItem(CLOUD_FUNCTIONS_STORAGE_KEY) === 'false')
      return false;
  } catch {
    return false;
  }
  // The native apps send no usage events.
  if (isDesktopApp() || isIosShell() || !cloudFunctionsAreEnabled())
    return false;
  if (
    typeof navigator !== 'undefined' &&
    (navigator.doNotTrack === '1' ||
      (navigator as Navigator & { globalPrivacyControl?: boolean })
        .globalPrivacyControl)
  )
    return false;
  return true;
}
let workspaceSessionAttempted = false;
export function trackWorkspaceSession(): void {
  if (workspaceSessionAttempted || !DEPLOYMENT_REALM) return;
  workspaceSessionAttempted = true;
  const sendWhenVisible = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', sendWhenVisible);
    void countVisit();
    if (!canSendBrowserAnalytics()) return;
    void fetch('/api/glimpse/workspace-session', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: cloudRequestSignal()
    }).catch(() => undefined);
  };
  document.addEventListener('visibilitychange', sendWhenVisible);
  sendWhenVisible();
}
export function setAnalyticsEnabled(enabled: boolean): boolean {
  if (typeof window === 'undefined') return false;
  if (!enabled) {
    withdrawn = true;
    stopPending();
  }
  try {
    if (enabled) window.localStorage.setItem(CONSENT_KEY, 'granted-v2');
    else window.localStorage.removeItem(CONSENT_KEY);
    // A persisted revocation is represented by storage, so a later opt-in in
    // another tab is visible. Keep the page-local latch only after failure.
    withdrawn = false;
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return true;
  } catch {
    // Withdrawal always takes effect in this page, even if persistence fails.
    withdrawn = true;
    stopPending();
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return false;
  }
}
export function durationBucket(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms < 100
    ? 'lt_100ms'
    : ms < 1000
      ? '100ms_1s'
      : ms < 10000
        ? '1s_10s'
        : ms < 60000
          ? '10s_60s'
          : 'gte_60s';
}
const reportCounts = new Map<
  string,
  { event: string; bucket: string; count: number }
>();
// Library pages have their own opt-in. A previous settings grant does
// not cover an arrival source or a return visit, or vice versa.
export function hasLibraryConsent() {
  try {
    return (
      !libraryWithdrawn &&
      window.localStorage.getItem(LIBRARY_KEY) === 'granted'
    );
  } catch {
    return false;
  }
}

const libraryPending = new Set<AbortController>();
function stopLibrary() {
  for (const controller of libraryPending) controller.abort();
  libraryPending.clear();
}
export function setLibraryConsent(enabled: boolean) {
  if (!enabled) stopLibrary();
  try {
    if (enabled) window.localStorage.setItem(LIBRARY_KEY, 'granted');
    else {
      window.localStorage.removeItem(LIBRARY_KEY);
      window.localStorage.removeItem(LIBRARY_DAY);
    }
    libraryWithdrawn = false;
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return true;
  } catch {
    libraryWithdrawn = true;
    stopLibrary();
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return false;
  }
}

export function trackLibrary(
  event: (typeof LIBRARY_EVENTS)[number],
  bucket: string
) {
  if (
    !libraryMetric(event, bucket) ||
    !hasLibraryConsent() ||
    !canSendBrowserAnalytics()
  )
    return false;
  sendMetric(event, bucket);
  return true;
}

/** `landing`: the page this document was opened at, which has its referrer. */
export function trackLibraryView(bucket: string, landing = true) {
  if (
    !hasLibraryConsent() ||
    !canSendBrowserAnalytics() ||
    !libraryMetric('library_view', bucket)
  )
    return false;
  trackLibrary('library_view', bucket);
  try {
    const source = new URL(landing ? document.referrer : '');
    if (
      ['https://printables.com', 'https://www.printables.com'].includes(
        source.origin
      )
    )
      trackLibrary('library_printables', bucket);
  } catch {
    /* Empty or withheld referrer, or a page opened from within the library. */
  }
  try {
    // Updating the day must never restore a choice withdrawn in another tab.
    const today = new Date().toISOString().slice(0, 10);
    const previous = window.localStorage.getItem(LIBRARY_DAY);
    if (previous !== today && hasLibraryConsent()) {
      window.localStorage.setItem(LIBRARY_DAY, today);
      if (!hasLibraryConsent()) window.localStorage.removeItem(LIBRARY_DAY);
      else if (previous && previous < today)
        trackLibrary('library_return', bucket);
    }
  } catch {
    /* No persistent marker, no inferred return. */
  }
  return true;
}

function sendMetric(event: string, bucket: string, detailed = false): void {
  const library = libraryMetric(event, bucket);
  if (
    library
      ? !hasLibraryConsent() || !canSendBrowserAnalytics()
      : !isAnalyticsEnabled()
  )
    return;
  if (detailed) {
    const key = `${event}:${bucket}`;
    const prior = reportCounts.get(key);
    if (prior) prior.count = Math.min(10000000, prior.count + 1);
    else if (reportCounts.size < 128)
      reportCounts.set(key, { event, bucket, count: 1 });
  }
  if (pending.size >= 4) return;
  const controller = new AbortController();
  pending.add(controller);
  if (library) libraryPending.add(controller);
  let request: CloudRequestLifetime | undefined;
  try {
    // Its body is never read, so the request is done once fetch settles.
    request = openCloudRequest(controller.signal);
    void fetch('/api/glimpse/usage', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, bucket }),
      signal: request.signal
    })
      .catch(() => undefined)
      .finally(() => {
        pending.delete(controller);
        libraryPending.delete(controller);
        request?.release();
      });
  } catch {
    pending.delete(controller);
    libraryPending.delete(controller);
    request?.release();
  }
}
export function trackUsage(event: UsageEvent, elapsedMs?: number): void {
  if (!(EVENTS as readonly string[]).includes(event)) return;
  const bucket =
    event === 'operation_latency' ? durationBucket(elapsedMs ?? NaN) : 'none';
  if (bucket) sendMetric(event, bucket);
}
export function trackDetail(event: string, bucket = 'none'): void {
  if (
    !libraryMetric(event, bucket) &&
    expandedMetric(event, bucket, 'openzcad')
  )
    sendMetric(event, bucket, true);
}
export function sizeBucket(bytes: number): string | null {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return null;
  return bytes < 1048576
    ? 'lt_1mib'
    : bytes < 10485760
      ? '1_10mib'
      : bytes < 104857600
        ? '10_100mib'
        : 'gte_100mib';
}
export function trackSize(
  event: 'project_size' | 'transfer_upload' | 'transfer_download',
  bytes: number
): void {
  const bucket = sizeBucket(bytes);
  if (bucket) trackDetail(event, bucket);
}
export function trackParts(count: number): void {
  if (!Number.isSafeInteger(count) || count < 0) return;
  trackDetail(
    'part_count',
    count === 0
      ? '0'
      : count === 1
        ? '1'
        : count <= 10
          ? '2_10'
          : count <= 100
            ? '11_100'
            : 'gte_101'
  );
}
export function diagnosticReport(): Report {
  // No timestamps, IDs, sequence, URLs, model contents or exception text.
  return {
    schema: 2,
    app: 'openzcad',
    rows: isAnalyticsEnabled()
      ? [...reportCounts.values()].map((r) => ({ ...r }))
      : []
  };
}
export function downloadDiagnosticReport(): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(diagnosticReport(), null, 2)], {
      type: 'application/json'
    })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'glimpse-diagnostics.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
if (typeof window !== 'undefined') {
  window.addEventListener('error', () => trackDetail('error_runtime'));
  window.addEventListener('unhandledrejection', () =>
    trackDetail('error_runtime')
  );
  window.addEventListener('storage', (event) => {
    if (
      event.key === LIBRARY_KEY ||
      event.key === CONSENT_KEY ||
      event.key === CLOUD_FUNCTIONS_STORAGE_KEY ||
      event.key === null
    ) {
      if (event.key !== LIBRARY_KEY && !isAnalyticsEnabled()) stopPending();
      if (!hasLibraryConsent() || !canSendBrowserAnalytics()) stopLibrary();
      window.dispatchEvent(new Event('glimpse-consent-changed'));
    }
  });
}

// Visit counting is a separate, default-off choice. No existing usage grant
// covers it. Public Glimpse keys are scoped to exact production origins.
const VISIT_KEY = 'openzcad.glimpse.visits.v1';
const VISIT_CHANGED = 'glimpse-visits-changed';
const visitSites = new Map([
  ['https://beta.zcad.app', 'gl_806c4bc5d09d3218'],
  ['https://zcad.app', 'gl_570900c2a5c3765e'],
  ['https://stable.zcad.app', 'gl_570900c2a5c3765e']
]);
let visitAttempted = false;
let visitBlocked = false;
let visitRequest: AbortController | undefined;

export function hasVisitConsent(): boolean {
  try {
    return !visitBlocked && window.localStorage.getItem(VISIT_KEY) === 'yes';
  } catch {
    return false;
  }
}

export function subscribeVisitConsent(listener: () => void) {
  window.addEventListener(VISIT_CHANGED, listener);
  return () => window.removeEventListener(VISIT_CHANGED, listener);
}

export function setVisitConsent(enabled: boolean): boolean {
  if (typeof window === 'undefined') return false;
  if (!enabled) visitRequest?.abort();
  try {
    if (enabled) window.localStorage.setItem(VISIT_KEY, 'yes');
    else window.localStorage.removeItem(VISIT_KEY);
    visitBlocked = false;
  } catch {
    visitBlocked = true;
    window.dispatchEvent(new Event(VISIT_CHANGED));
    return false;
  }
  window.dispatchEvent(new Event(VISIT_CHANGED));
  if (enabled) void countVisit();
  return true;
}

async function countVisit() {
  if (
    visitAttempted ||
    typeof document === 'undefined' ||
    document.visibilityState !== 'visible'
  )
    return;
  const site = visitSites.get(window.location?.origin);
  if (!site || !hasVisitConsent() || !canSendBrowserAnalytics()) return;
  visitAttempted = true;
  visitRequest = new AbortController();
  let request: CloudRequestLifetime | undefined;
  try {
    request = openCloudRequest(visitRequest.signal);
    await fetch('https://glimpse.esau.app/t/event', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: request.signal,
      body: JSON.stringify({ v: 2, site, kind: 'view', page: '/' })
    });
  } catch {
    // Best effort. Never retry or let a blocked request affect the app.
  } finally {
    request?.release();
    visitRequest = undefined;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (
      (event.key === CLOUD_FUNCTIONS_STORAGE_KEY || event.key === null) &&
      !canSendBrowserAnalytics()
    )
      visitRequest?.abort();
    if (event.key !== VISIT_KEY && event.key !== null) return;
    if (!hasVisitConsent()) visitRequest?.abort();
    window.dispatchEvent(new Event(VISIT_CHANGED));
  });
}
