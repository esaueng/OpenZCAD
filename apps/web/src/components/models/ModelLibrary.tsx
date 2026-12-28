import { ArrowLeft, ArrowRight, ArrowUpRight, Search } from 'lucide-react';
import { Suspense, useState } from 'react';
import type { UserId } from '@openzcad/shared';
import type { DemoSeed } from '../../lib/demos';
import type { GeometryWorkerApi } from '../../hooks/useGeometryWorker';
import { modelAtPath, modelPath, publicModels } from '../../lib/publicModels';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import { usePageTitle } from '../../hooks/usePageTitle';
import { BrandMark } from '../BrandMark';
import './models.css';

const Customizer = lazyWithStaleChunkNotice(() => import('./ModelCustomizer'));
const categories = [
  'All models',
  ...new Set(publicModels.map((m) => m.category))
];

export interface LibraryHost {
  geometry: Pick<GeometryWorkerApi, 'syncOnce' | 'exportModel'>;
  owner: UserId;
  ready: boolean;
  onOpen: (seed: DemoSeed) => Promise<void>;
}

export default function ModelLibrary({
  path,
  onBackToProjects,
  ...host
}: LibraryHost & { path: string; onBackToProjects: () => void }) {
  const model = modelAtPath(path);
  const catalog = path === '/models';
  usePageTitle(
    (model?.name ?? (catalog ? 'Model library' : 'Model not found')) +
      ' · OpenZCAD'
  );
  return (
    <div className="model-library">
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
              Back to projects <ArrowRight size={17} />
            </button>
          ) : (
            <a href="/models" className="model-link">
              <ArrowLeft size={16} />
              Model library
            </a>
          )}
        </div>
      </header>
      <main className="model-wrap">
        {catalog ? (
          <Catalog />
        ) : model ? (
          <Suspense fallback={<p role="status">Loading {model.name}…</p>}>
            <Customizer model={model} {...host} />
          </Suspense>
        ) : (
          <>
            <h1>Model not found</h1>
            <p>Choose a model from the library.</p>
          </>
        )}
      </main>
    </div>
  );
}

function Catalog() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(categories[0]);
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
          <Search size={18} />
          <input
            type="search"
            value={query}
            aria-label="Search models"
            placeholder="Search models"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div role="group" aria-label="Model categories" className="model-filters">
        {categories.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={category === name}
            onClick={() => setCategory(name)}
          >
            {name}
            {name === categories[0] && ' (' + publicModels.length + ')'}
          </button>
        ))}
      </div>
      <div className="model-grid">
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
                width={model.category === 'Printables' ? 1248 : 720}
                height={model.category === 'Printables' ? 832 : 400}
              />
              {model.category === 'Assemblies' && <small>Assembly</small>}
            </div>
            <h2>
              {model.name}
              <ArrowUpRight size={19} />
            </h2>
            <p>{model.description}</p>
          </a>
        ))}
      </div>
      {matches.length === 0 && (
        <div role="status">
          <p>No matching models.</p>
          <button
            className="model-link"
            type="button"
            onClick={() => {
              setQuery('');
              setCategory(categories[0]);
            }}
          >
            Show all models
          </button>
        </div>
      )}
    </>
  );
}
