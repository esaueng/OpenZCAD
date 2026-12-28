import { Copy, Download, RotateCcw, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DemoSeed } from '../../lib/demos';
import { buildPublicModel } from '../../lib/buildPublicModel';
import {
  defaultsFor,
  dimensionsFromSearch,
  modelPath,
  validDimension,
  type ModelValues,
  type PublicModel
} from '../../lib/publicModels';
import { trackUsage } from '../../lib/analytics';
import { saveCadTextFile } from '../../lib/desktopBridge';
import { renderPartThumbnail } from '../../lib/partThumbnail';
import type { LibraryHost } from './ModelLibrary';

type Build = { values: ModelValues; owner: string } & (
  { seed: DemoSeed; image: string } | { error: string }
);

export default function ModelCustomizer({
  model,
  geometry,
  owner,
  ready,
  onOpen
}: LibraryHost & { model: PublicModel }) {
  const [values, setValues] = useState(() =>
    dimensionsFromSearch(model, location.search)
  );
  const [built, setBuilt] = useState<Build>();
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState('');
  const [retry, setRetry] = useState(0);
  const worker = useRef(geometry);
  worker.current = geometry;
  const invalid = model.fields.find(
    (f) => !validDimension(f, values[f.key] ?? '')
  );
  // A change invalidates the previous export synchronously, even during debounce.
  const current =
    built?.values === values && built.owner === owner ? built : null;
  const seed = current && 'seed' in current ? current.seed : null;
  const error = current && 'error' in current ? current.error : '';
  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const build = async () => {
      try {
        const seed = await buildPublicModel(model, values, owner, (candidate) =>
          worker.current.syncOnce(candidate, undefined, undefined, { signal })
        );
        if (signal.aborted) return;
        const bodies = Object.values(
          seed.document.derived.bodyRepresentations
        ).filter((b) => !b.consumed);
        if (bodies.length !== 1)
          throw new Error('This part needs one complete solid.');
        const image = await renderPartThumbnail(bodies);
        if (!image) throw new Error('The preview could not be drawn.');
        if (!signal.aborted) setBuilt({ values, owner, seed, image });
      } catch (e) {
        if (!signal.aborted)
          setBuilt({
            values,
            owner,
            error: e instanceof Error ? e.message : 'Could not build this part.'
          });
      }
    };
    const timer = setTimeout(() => void build(), 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [model, values, owner, invalid, retry]);

  function edit(next: ModelValues) {
    setValues(next);
    setMessage('');
  }

  async function act(action: 'stl' | 'step' | 'open' | 'copy') {
    if (!seed || pending) return;
    setPending(action);
    setMessage('');
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(
          new URL(modelPath(model, values), location.origin).href
        );
        setMessage('Link copied with these dimensions.');
      } else if (action === 'open') {
        await onOpen(seed);
      } else {
        const name = model.slug + '.' + action;
        const result = await geometry.exportModel(action, seed.document, [], {
          allShownBodies: true,
          units: 'mm',
          fileName: name
        });
        if (
          !('text' in result) ||
          !result.text ||
          result.warnings.length ||
          result.shellWarnings?.length ||
          result.omittedMeshReferences?.length ||
          (result.bodyCount !== undefined && result.bodyCount !== 1)
        )
          throw new Error('Check the part in the editor before exporting.');
        if (await saveCadTextFile(name, action, result.text)) {
          setMessage('Exported ' + name);
          trackUsage('export_completed');
        }
      }
    } catch (e) {
      if (action === 'stl' || action === 'step') trackUsage('export_failed');
      setMessage(
        e instanceof Error
          ? e.message
          : 'This action could not finish. Try again.'
      );
    } finally {
      setPending('');
    }
  }
  const disabled = !seed || Boolean(pending);
  return (
    <>
      <div className="model-heading">
        <h1>{model.name}</h1>
        <button
          type="button"
          className="model-link"
          onClick={() => void act('copy')}
          disabled={disabled}
        >
          <Copy size={16} />
          Copy link
        </button>
        <p>{model.description}</p>
      </div>
      <div className="model-detail">
        <div className="model-stage" aria-busy={!current && !invalid}>
          {built && 'image' in built && (
            <img
              src={built.image}
              alt={model.name + ' preview'}
              width="720"
              height="400"
            />
          )}
          {!seed && (
            <span>
              {invalid || error ? 'Check dimensions' : 'Building model…'}
            </span>
          )}
        </div>
        <div className="model-settings">
          <h2>
            Dimensions{' '}
            <button
              className="model-link"
              type="button"
              disabled={!!pending}
              onClick={() => edit(defaultsFor(model))}
            >
              <RotateCcw size={14} /> Reset
            </button>
          </h2>
          {model.fields.map((f) => (
            <label key={f.key}>
              <span>
                {f.label}
                <small>
                  {f.min}–{f.max}
                  {f.integer ? '' : ' mm'}
                </small>
              </span>
              <input
                type="number"
                min={f.min}
                max={f.max}
                step={f.integer ? 1 : 'any'}
                inputMode={f.integer ? 'numeric' : 'decimal'}
                required
                value={values[f.key] ?? ''}
                aria-label={f.label}
                aria-invalid={!validDimension(f, values[f.key] ?? '')}
                disabled={!!pending}
                onChange={(e) => edit({ ...values, [f.key]: e.target.value })}
              />
            </label>
          ))}
          <div className="model-actions">
            {(['stl', 'step'] as const).map((format) => (
              <button
                type="button"
                disabled={disabled}
                key={format}
                onClick={() => void act(format)}
              >
                <Download size={16} />
                {format.toUpperCase()}
              </button>
            ))}
            <button
              type="button"
              disabled={disabled || !ready}
              onClick={() => void act('open')}
            >
              Open in editor <ArrowRight size={16} />
            </button>
          </div>
          <p role="status">
            {invalid
              ? 'Check ' +
                invalid.label.toLowerCase() +
                ' against the range above.'
              : error ||
                (pending
                  ? pending === 'open'
                    ? 'Opening a copy…'
                    : pending === 'copy'
                      ? 'Copying…'
                      : 'Exporting…'
                  : message ||
                    'Opening the editor saves a new copy on this device.')}
          </p>
          {error && (
            <button
              type="button"
              className="model-link"
              onClick={() => {
                setBuilt(undefined);
                setRetry((n) => n + 1);
              }}
            >
              Try again
            </button>
          )}
        </div>
      </div>
    </>
  );
}
