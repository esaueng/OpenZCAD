import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  Image,
  ShoppingBag
} from 'lucide-react';
import {
  customHammerSettings,
  printablesModels,
  type PrintablesModel
} from '../../lib/printablesModels';
import { trackLibrary } from '../../lib/analytics';
import { libraryGroup } from '../../lib/libraryMetrics';
import {
  modelAtPath,
  modelPath,
  type ModelValues
} from '../../lib/publicModels';
import ModelStage from './ModelStage';

function orderLink(model: PrintablesModel, mm: number | null) {
  const url = new URL('https://esaulabs.com/print/' + model.slug);
  if (mm !== null) url.searchParams.set('size', String(mm));
  // Fixed labels only on these two public print links. Shared model links
  // and orders for custom parts stay independent of the campaign.
  if (model.slug === 'hammer-holder-wall-mount')
    url.searchParams.set('utm_source', 'openzcad-hammer');
  if (model.slug === 'apple-tv-4k-wall-mount')
    url.searchParams.set('utm_source', 'openzcad-apple-tv');
  return url.href;
}

export default function PrintablesPage({
  model,
  stage,
  values,
  pending,
  edit,
  copyButton,
  actions
}: {
  model: PrintablesModel;
  stage: Pick<
    ComponentProps<typeof ModelStage>,
    'view' | 'busy' | 'status' | 'unmatched'
  >;
  values: ModelValues;
  pending: boolean;
  edit: (values: ModelValues) => void;
  copyButton: ReactNode;
  actions: ReactNode;
}) {
  const [photo, setPhoto] = useState(false);
  const field = model.fields[0];
  const selected = model.files.find(
    (file) => file.mm === null || String(file.mm) === values.size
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
          <ModelStage
            {...stage}
            fitKey={model.slug}
            reverse={model.slug === 'hammer-holder-wall-mount'}
            still={{ src: '/models/' + model.slug + '.webp', alt: model.photo }}
            showStill={photo}
          >
            <div
              className="model-views oz-segmented"
              role="group"
              aria-label="Model view"
            >
              <button
                type="button"
                className="oz-segment"
                aria-pressed={!photo}
                onClick={() => setPhoto(false)}
              >
                <Box size={16} />
                3D view
              </button>
              <button
                type="button"
                className="oz-segment"
                aria-pressed={photo}
                onClick={() => setPhoto(true)}
              >
                <Image size={16} />
                Photo
              </button>
            </div>
          </ModelStage>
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
                className="print-sizes oz-segmented"
                role="group"
                aria-label={field.label}
              >
                {field.choices?.map((mm) => (
                  <button
                    key={mm}
                    type="button"
                    className="oz-segment"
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
          {model.slug === 'hammer-holder-wall-mount' && selected?.mm && (
            <a
              className="model-link generator-link"
              href={modelPath(
                modelAtPath('/models/hammer-holder')!,
                customHammerSettings(selected.mm)
              )}
            >
              Customize the fit or add hammers <ArrowRight size={16} />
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
              href={orderLink(model, selected.mm)}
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
            </a>
          ))}
        </div>
      </section>
    </>
  );
}
