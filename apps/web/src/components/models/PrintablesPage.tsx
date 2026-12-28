import { Suspense, useState, type ReactNode } from 'react';
import { ArrowUpRight, Box, Image, ShoppingBag } from 'lucide-react';
import type { DemoSeed } from '../../lib/demos';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import {
  printablesModels,
  type PrintablesModel
} from '../../lib/printablesModels';
import { trackLibrary } from '../../lib/analytics';
import { libraryGroup } from '../../lib/libraryMetrics';
import { modelPath, type ModelValues } from '../../lib/publicModels';

export const PrintViewer = lazyWithStaleChunkNotice(
  () => import('./PrintViewer')
);

export default function PrintablesPage({
  model,
  seed,
  values,
  pending,
  loading,
  edit,
  copyButton,
  actions
}: {
  model: PrintablesModel;
  seed: DemoSeed | null;
  values: ModelValues;
  pending: boolean;
  loading: boolean;
  edit: (values: ModelValues) => void;
  copyButton: ReactNode;
  actions: ReactNode;
}) {
  const [inspect, setInspect] = useState(false);
  const field = model.fields[0];
  const selected = model.files.find(
    (file) => file.mm === null || String(file.mm) === values.size
  );
  const body =
    seed &&
    Object.values(seed.document.derived.bodyRepresentations).find(
      (b) => !b.consumed
    );
  const other = printablesModels.filter((m) => m.slug !== model.slug);
  return (
    <>
      <div className="model-heading">
        <h1>{model.name}</h1>
        {copyButton}
        <p>{model.description}</p>
      </div>
      <div className="model-detail print-detail">
        <div>
          <div className="model-stage print-stage">
            {inspect ? (
              body ? (
                <Suspense fallback={<span>Loading 3D view…</span>}>
                  <PrintViewer
                    body={body}
                    reverse={model.slug === 'hammer-holder-wall-mount'}
                  />
                </Suspense>
              ) : (
                <span>
                  {loading ? 'Loading 3D view…' : '3D view unavailable'}
                </span>
              )
            ) : (
              <img
                src={'/models/' + model.slug + '.webp'}
                alt={model.photo}
                width={1248}
                height={832}
              />
            )}
            <div className="model-views" role="group" aria-label="Model view">
              <button
                type="button"
                aria-pressed={!inspect}
                onClick={() => setInspect(false)}
              >
                <Image size={16} />
                Photo
              </button>
              <button
                type="button"
                aria-pressed={inspect}
                disabled={!body}
                onClick={() => setInspect(true)}
              >
                <Box size={16} />
                3D view
              </button>
            </div>
          </div>
          <div className="print-credit">
            <a
              className="model-link"
              href={model.listing}
              rel="noopener noreferrer"
              target="_blank"
            >
              Esau Labs on Printables <ArrowUpRight size={15} />
            </a>
            <a
              href="https://creativecommons.org/licenses/by-nc/4.0/"
              rel="noopener noreferrer"
              target="_blank"
            >
              CC BY-NC 4.0
            </a>
          </div>
        </div>
        <div className="model-settings">
          {field && (
            <>
              <h2>{field.label}</h2>
              <div
                className="print-sizes"
                role="group"
                aria-label={field.label}
              >
                {field.choices?.map((mm) => (
                  <button
                    key={mm}
                    type="button"
                    disabled={pending}
                    aria-pressed={values.size === String(mm)}
                    onClick={() => edit({ size: String(mm) })}
                  >
                    {mm} mm
                  </button>
                ))}
              </div>
            </>
          )}
          {model.slug === 'hammer-holder-wall-mount' && selected && (
            <a
              className="model-link generator-link"
              href={'/models/hammer-holder?opening=' + selected.mm}
            >
              Customize the fit or add hammers <ArrowUpRight size={16} />
            </a>
          )}
          <h2>Fit guide</h2>
          <p>{model.fit}</p>
          <div className="print-notes">
            <h2>Print settings</h2>
            <strong>{model.printing}</strong>
            <p>{model.notes}</p>
          </div>
          {actions}
          {selected && (
            <a
              className="print-order"
              onClick={() => trackLibrary('library_order', libraryGroup(model))}
              href={
                'https://esaulabs.com/print/' +
                model.slug +
                (selected.mm === null ? '' : '?size=' + selected.mm)
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              <ShoppingBag size={21} aria-hidden="true" />
              <span>
                Buy a print from Esau Labs
                <small>
                  {model.slug === 'easy-classic-clothes-pin' && '5-pack · '}
                  {selected.mm !== null && selected.mm + ' mm · '}
                  See price and choose when it ships
                </small>
              </span>
              <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
      <section className="print-more">
        <h2>More by Esau Labs</h2>
        <div>
          {other.map((m) => (
            <a key={m.slug} href={modelPath(m)}>
              <img
                src={'/models/' + m.slug + '.webp'}
                alt=""
                width={120}
                height={80}
              />
              {m.name}
              <ArrowUpRight size={18} />
            </a>
          ))}
        </div>
      </section>
    </>
  );
}
