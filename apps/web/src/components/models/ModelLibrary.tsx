import { ArrowLeft, Search } from 'lucide-react';
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent
} from 'react';
import type { UserId } from '@openzcad/shared';
import type { DemoSeed } from '../../lib/demos';
import type { GeometryWorkerApi } from '../../hooks/useGeometryWorker';
import {
  dimensionsFromSearch,
  isDefault,
  modelAtPath,
  modelPath,
  publicModels,
  type PublicModel
} from '../../lib/publicModels';
import { isModelLibraryPath } from '../../lib/modelLibraryPath';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import { usePageTitle } from '../../hooks/usePageTitle';
import { BrandMark } from '../BrandMark';
import {
  hasLibraryConsent,
  setLibraryConsent,
  trackLibraryView
} from '../../lib/analytics';
import { libraryGroup } from '../../lib/libraryMetrics';
import { isDesktopApp } from '../../lib/desktopBridge';
import { isIosShell } from '../../lib/nativeShell';
import './models.css';

const loadCustomizer = () => import('./ModelCustomizer');
const Customizer = lazyWithStaleChunkNotice(loadCustomizer);
const categories = [
  'All models',
  ...new Set(publicModels.map((m) => m.category))
];

interface Route {
  path: string;
  search: string;
}
interface Browsing {
  query: string;
  category: string;
}

function currentRoute(): Route {
  return {
    path: location.pathname.replace(/\/+$/, ''),
    search: location.search
  };
}

export interface LibraryHost {
  geometry: Pick<
    GeometryWorkerApi,
    'syncOnce' | 'previewGeometry' | 'prepareKernel' | 'exportModel'
  >;
  owner: UserId;
  ready: boolean;
  /**
   * Whether the copy was opened. Nothing opens once `left` aborts: the
   * visitor is on another page.
   */
  onOpen: (seed: DemoSeed, left: AbortSignal) => Promise<boolean>;
}

/**
 * The public library. Its own links change the page without loading a new
 * document, so the geometry kernel a visitor already has (several megabytes,
 * and a second or so to start) builds the next model too.
 */
export default function ModelLibrary({
  onBackToProjects,
  ...host
}: LibraryHost & { onBackToProjects: () => void }) {
  const [route, setRoute] = useState(currentRoute);
  const [landing] = useState(route);
  const [browsing, setBrowsing] = useState<Browsing>({
    query: '',
    category: categories[0]!
  });
  const scroller = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const catalogScroll = useRef(0);
  const { path, search } = route;
  const model = modelAtPath(path);
  const catalog = path === '/models';
  usePageTitle(
    (model?.name ?? (catalog ? 'Model library' : 'Model not found')) +
      ' · OpenZCAD'
  );

  const showCurrent = useRef(() => {});
  showCurrent.current = () => {
    if (catalog) catalogScroll.current = scroller.current?.scrollTop ?? 0;
    setRoute(currentRoute());
  };
  useEffect(() => {
    const move = () => showCurrent.current();
    window.addEventListener('popstate', move);
    return () => window.removeEventListener('popstate', move);
  }, []);
  // Before paint, so the new page never shows at the old one's scroll.
  useLayoutEffect(() => {
    if (route === landing) return;
    scroller.current?.scrollTo(0, catalog ? catalogScroll.current : 0);
    main.current?.focus({ preventScroll: true });
  }, [route, landing, catalog]);

  const { prepareKernel } = host.geometry;
  const prepare = useRef(prepareKernel);
  prepare.current = prepareKernel;
  useEffect(() => {
    if (model) prepare.current?.();
  }, [model]);

  function followLink(e: MouseEvent) {
    const link = (e.target as Element).closest('a');
    if (
      !link ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      link.target ||
      link.origin !== location.origin ||
      !isModelLibraryPath(link.pathname)
    )
      return;
    e.preventDefault();
    history.pushState(null, '', link.pathname + link.search);
    showCurrent.current();
  }

  const consent = !isDesktopApp() && !isIosShell() && (
    <LibraryConsent
      // Not the path alone, which is the key of the page beside it.
      key={'counts ' + path}
      group={libraryGroup(model)}
      landing={route === landing}
    />
  );
  return (
    <div className="model-library" ref={scroller} onClick={followLink}>
      <header>
        <div className="model-wrap">
          <a href="/" className="model-brand">
            <BrandMark />
            OpenZCAD
          </a>
          {catalog ? (
            <button
              type="button"
              className="model-link"
              onClick={onBackToProjects}
            >
              <ArrowLeft size={16} />
              Back to projects
            </button>
          ) : (
            <a href="/models" className="model-link">
              <ArrowLeft size={16} />
              Model library
            </a>
          )}
        </div>
      </header>
      <main className="model-wrap" ref={main} tabIndex={-1}>
        {catalog ? (
          <>
            <Catalog
              browsing={browsing}
              onBrowse={setBrowsing}
              // Pointing at a model is notice enough to get its page ready.
              onIntent={() => {
                prepareKernel?.();
                void loadCustomizer().catch(() => undefined);
              }}
            />
            {consent}
          </>
        ) : model ? (
          <Suspense fallback={<Arriving model={model} search={search} />}>
            <Customizer key={path + search} model={model} {...host} />
            {/* With the settings, which would push it down the page. */}
            {consent}
          </Suspense>
        ) : (
          <div className="model-missing">
            <h1>Model not found</h1>
            <p>The link may be old or mistyped.</p>
            <a href="/models" className="model-link">
              See all models
            </a>
          </div>
        )}
      </main>
    </div>
  );
}

/** The page's frame, in place while the customizer itself loads. */
function Arriving({ model, search }: { model: PublicModel; search: string }) {
  const print = model.category === 'Printables';
  const pictured =
    print || isDefault(model, dimensionsFromSearch(model, search));
  return (
    <>
      <div className="model-heading">
        <h1>{model.name}</h1>
        <p>{model.description}</p>
      </div>
      <div className={print ? 'model-detail print-detail' : 'model-detail'}>
        <div
          className={
            'model-stage live-stage' +
            // The same room below the picture as with an assembly's buttons.
            (model.category === 'Assemblies' ? ' has-views' : '')
          }
          aria-busy="true"
        >
          {pictured && (
            <img
              src={'/models/' + model.slug + '.webp'}
              alt=""
              decoding="sync"
            />
          )}
          <span className="stage-note is-late" role="status">
            Loading 3D view…
          </span>
        </div>
      </div>
    </>
  );
}

function LibraryConsent({
  group,
  landing
}: {
  group: string;
  landing: boolean;
}) {
  const [enabled, setEnabled] = useState(hasLibraryConsent);
  const [failed, setFailed] = useState(false);
  const counted = useRef(false);
  useEffect(() => {
    const update = () => {
      setEnabled(hasLibraryConsent());
      if (!counted.current && document.visibilityState === 'visible')
        counted.current = trackLibraryView(group, landing);
    };
    update();
    window.addEventListener('glimpse-consent-changed', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('glimpse-consent-changed', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [group, landing]);
  return (
    <footer className="library-consent">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setFailed(!setLibraryConsent(e.target.checked))}
        />
        Share anonymous library counts
      </label>
      <p>
        Optional. No dimensions or identifiers are sent.{' '}
        <a href="/privacy#analytics">Privacy</a>
      </p>
      {failed && (
        <p role="status">
          Choice not saved. Counts are off on this page. Clear site data to
          remove an earlier choice.
        </p>
      )}
    </footer>
  );
}

function Catalog({
  browsing: { query, category },
  onBrowse,
  onIntent
}: {
  /** Kept by the library, so coming back from a model finds the same list. */
  browsing: Browsing;
  onBrowse: (browsing: Browsing) => void;
  onIntent: () => void;
}) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = publicModels.filter((model) => {
    if (category !== categories[0] && model.category !== category) return false;
    const text = [
      model.name,
      model.description,
      model.category,
      model.category === 'Assemblies' ? 'assembly' : '',
      model.category === 'Printables' ? 'Esau Labs ' + model.printing : ''
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  return (
    <>
      <div className="model-intro">
        <div>
          <h1>Model library</h1>
          <p>
            Customize parts and assemblies. Download STL or STEP files without
            an account.
          </p>
        </div>
        <label className="model-search">
          <Search size={15} />
          <input
            type="search"
            value={query}
            aria-label="Search models"
            placeholder="Search models"
            onChange={(e) => onBrowse({ query: e.target.value, category })}
          />
        </label>
      </div>
      <div role="group" aria-label="Model categories" className="model-filters">
        {categories.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={category === name}
            onClick={() => onBrowse({ query, category: name })}
          >
            {name}
            {name === categories[0] && ' (' + publicModels.length + ')'}
          </button>
        ))}
      </div>
      <div
        className="model-grid"
        onPointerOver={(e) => {
          if ((e.target as Element).closest('a')) onIntent();
        }}
        onFocus={onIntent}
      >
        {matches.map((model, index) => (
          <a key={model.slug} href={modelPath(model)}>
            <div
              className={
                model.category === 'Printables'
                  ? 'model-stage print-card'
                  : 'model-stage'
              }
            >
              <img
                src={'/models/' + model.slug + '.webp'}
                loading={index < 6 ? 'eager' : 'lazy'}
                alt=""
              />
              {model.category === 'Assemblies' && <small>Assembly</small>}
            </div>
            <h2>{model.name}</h2>
            <p>{model.description}</p>
          </a>
        ))}
      </div>
      {matches.length === 0 && (
        <div className="start-empty" role="status">
          <strong>No matching models</strong>
          <button
            className="model-link"
            type="button"
            onClick={() => onBrowse({ query: '', category: categories[0]! })}
          >
            Show all models
          </button>
        </div>
      )}
    </>
  );
}
