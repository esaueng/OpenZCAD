import { trackUsage, trackWorkspaceSession } from './lib/analytics';
import { LucideProvider } from 'lucide-react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ICON_STROKE_WIDTH } from './lib/iconStroke';
import type * as E2eSmoke from './lib/e2ee/mls/e2eSmoke';
import type * as LocalProjectStore from './lib/localProjectStore';
// Self-hosted rather than fetched from Google Fonts: as a stylesheet in
// <head> that request was render-blocking on every cold visit. Bundled here,
// the @font-face rules ride along in the CSS we already load. Latin subsets
// only, and the design's two weights only: both faces carry 600 because the
// browser would otherwise smear a semibold out of the regular.
import '@fontsource/geist-sans/latin-400.css';
import '@fontsource/geist-sans/latin-600.css';
import '@fontsource/geist-mono/latin-400.css';
import '@fontsource/geist-mono/latin-600.css';
import {
  getActivityLogSnapshot,
  installRuntimeErrorCapture,
  readStoredErrors
} from './lib/activityLog';
import { startAgentConnectLink } from './lib/agent/agentConnectLink';
import { installAccountRecordRotation } from './lib/e2ee/accountRecordRotation';
import { mark } from './lib/perf';
import { installRuntimeDiagnostics } from './lib/runtimeDiagnostics';
import { loadWhenOnline } from './lib/staleChunk';
import { installTouchLongPress } from './lib/touchLongPress';
import './theme/tokens.css';
import './styles/app.css';

declare global {
  interface Window {
    /** Production storage functions exposed only in `VITE_E2E=1` builds. */
    __openzcadE2ESourceBlobStore?: Pick<
      typeof LocalProjectStore,
      | 'deleteSourceBlobIfUnreferenced'
      | 'ensureLocalProjectStorage'
      | 'hasSourceBlob'
      | 'putSourceBlobIfAbsent'
      | 'releaseSourceBlobClaim'
      | 'saveLocalProject'
    >;
    /** The MLS client smoke hooks, loaded on demand in `VITE_E2E=1` builds. */
    __openzcadE2EMls?: () => Promise<typeof E2eSmoke>;
  }
}

if (import.meta.env.VITE_E2E === '1') {
  void import('./lib/localProjectStore').then((store) => {
    window.__openzcadE2ESourceBlobStore = {
      deleteSourceBlobIfUnreferenced: store.deleteSourceBlobIfUnreferenced,
      ensureLocalProjectStorage: store.ensureLocalProjectStorage,
      hasSourceBlob: store.hasSourceBlob,
      putSourceBlobIfAbsent: store.putSourceBlobIfAbsent,
      releaseSourceBlobClaim: store.releaseSourceBlobClaim,
      saveLocalProject: store.saveLocalProject
    };
  });
  // Nothing loads until a spec calls it, so other specs keep their chunks.
  window.__openzcadE2EMls = () => import('./lib/e2ee/mls/e2eSmoke');
}

// Errors kept from before a reload, read before this load records any, come
// back at the head of the log with a line naming the build and browser. Both
// load just after startup rather than weigh on the entry chunk.
const storedErrors = readStoredErrors();
const { startedAt: loadedAt } = getActivityLogSnapshot();
void import('./lib/activityLogPersistence').then(
  ({ restoreActivityLog }) =>
    restoreActivityLog({ stored: storedErrors, loadedAt }),
  () => undefined
);
// L21: an `/agent-connect#<slot>.<secret>` link leaves the address bar and
// history before anything else reads the URL.
startAgentConnectLink();
// Uncaught errors join the activity log (Settings › Activity log).
installRuntimeErrorCapture();
// Opt-in fixed diagnostic codes: unresponsive page and out-of-memory signals.
installRuntimeDiagnostics();
// A finger's hold opens context menus and help the chrome otherwise hides.
installTouchLongPress();
// A field low in a panel stays in view as the on-screen keyboard rises.
if (window.matchMedia?.('(any-pointer: coarse)').matches) {
  void import('./lib/fieldReveal').then(
    (reveal) => reveal.installFieldReveal(),
    () => undefined
  );
}
// A rotated account key reseals the account's records under the new one.
installAccountRecordRotation();
mark('bundle.evaluated');
// Prefetch every on-demand chunk once the page has settled. Not in e2e
// builds, whose specs assert which chunks a flow loads. The helper itself
// waits for a connection before it loads, and a failure is only a missed
// optimisation: each chunk still loads on demand.
if (import.meta.env.VITE_E2E !== '1') {
  const startupReady = new Promise<void>((resolve) => {
    window.addEventListener('openzcad:startup-ready', () => resolve(), {
      once: true
    });
  });
  window.addEventListener(
    'load',
    () =>
      void startupReady
        .then(() => loadWhenOnline(() => import('./lib/lazyChunkPrefetch')))
        .then(
          (m) => m.prefetchLazyChunks(),
          () => undefined
        ),
    { once: true }
  );
}
trackUsage('workspace_opened');
window.addEventListener('openzcad:startup-ready', trackWorkspaceSession, {
  once: true
});

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    {/* One icon stroke for every layout (lib/iconStroke.ts). */}
    <LucideProvider strokeWidth={ICON_STROKE_WIDTH}>
      <ErrorBoundary label="OpenZCAD workspace" scope="page">
        <App />
      </ErrorBoundary>
    </LucideProvider>
  </StrictMode>
);
