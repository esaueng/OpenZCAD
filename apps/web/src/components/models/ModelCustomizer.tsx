import { Copy, Download, RotateCcw, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DemoSeed } from '../../lib/demos';
import {
  buildPublicModel,
  movePublicAssembly
} from '../../lib/buildPublicModel';
import {
  defaultsFor,
  dimensionsFromSearch,
  modelPath,
  validDimension,
  type ModelValues,
  type PublicModel
} from '../../lib/publicModels';
import { libraryGroup } from '../../lib/libraryMetrics';
import { PrintViewer } from './PrintablesPage';
import { trackLibrary, trackUsage } from '../../lib/analytics';
import { saveCadTextFile } from '../../lib/desktopBridge';
import { panelAssemblyView } from '../../lib/assembly/assemblyView';
import { renderPartThumbnail } from '../../lib/partThumbnail';
import PrintablesPage from './PrintablesPage';
import { printFile } from '../../lib/printablesModels';
import type { LibraryHost } from './ModelLibrary';

type Build = { values: ModelValues; owner: string } & (
  { seed: DemoSeed } | { error: string }
);

async function drawPreview(
  seed: DemoSeed,
  selectedId: string,
  exploded: boolean
) {
  const doc = seed.document;
  const view = panelAssemblyView(doc, {
    overrides: new Map(),
    placementOverrides: new Map(),
    selectedJointId: null,
    jointTool: null,
    exploded
  });
  const bodies = Object.values(doc.derived.bodyRepresentations).filter(
    (body) =>
      !body.consumed &&
      (!selectedId || view?.componentByBody.get(body.bodyId) === selectedId)
  );
  const image = await renderPartThumbnail(bodies, undefined, view?.matrices);
  if (!image) throw new Error('The preview could not be drawn.');
  return image;
}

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
  const initial = useRef(values);
  const customized = useRef(false);
  const group = libraryGroup(model);
  const changed = model.fields.some(
    (f) => Number(values[f.key]) !== Number(initial.current[f.key])
  );
  const [inspect, setInspect] = useState(false);
  const generator =
    model.slug === 'gridfinity-bin' || model.slug === 'hammer-holder';
  const [built, setBuilt] = useState<Build>();
  const [selectedId, setSelectedId] = useState('');
  const [exploded, setExploded] = useState(false);
  const [preview, setPreview] = useState<{
    seed: DemoSeed;
    selectedId: string;
    exploded: boolean;
    image: string;
  }>();
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState('');
  const [retry, setRetry] = useState(0);
  const source = useRef<{
    model: PublicModel;
    seed: DemoSeed;
    values: ModelValues;
  } | null>(null);
  const worker = useRef(geometry);
  worker.current = geometry;
  const invalid = model.fields.find(
    (f) => !validDimension(f, values[f.key] ?? '')
  );
  // A change invalidates the previous export synchronously, even during debounce.
  const current =
    built?.values === values && built.owner === owner ? built : null;
  const seed = current && 'seed' in current ? current.seed : null;
  const print = model.category === 'Printables';
  const assembly = model.category === 'Assemblies';
  const components = seed?.document.assembly?.components;
  const selected = components?.find((part) => part.id === selectedId);
  const drawn =
    seed &&
    (print ||
      (preview?.seed === seed &&
        preview.selectedId === selectedId &&
        preview.exploded === exploded));
  useEffect(() => {
    if (drawn && changed && !customized.current) {
      customized.current = trackLibrary('library_customize', group);
    }
  }, [drawn, changed, group]);
  const body =
    inspect &&
    seed &&
    Object.values(seed.document.derived.bodyRepresentations).find(
      (b) => !b.consumed
    );
  const error = current && 'error' in current ? current.error : '';
  useEffect(() => {
    if (invalid) return;
    const base = source.current;
    if (
      assembly &&
      base?.model === model &&
      base.seed.document.ownerUserId === owner &&
      model.fields.every(
        (f) => f.motion || base.values[f.key] === values[f.key]
      )
    ) {
      try {
        const seed = movePublicAssembly(base.seed, Number(values.position));
        setBuilt({ values, owner, seed });
      } catch {
        setBuilt({ values, owner, error: 'Could not set this position.' });
      }
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const build = async () => {
      try {
        const seed = await buildPublicModel(
          model,
          values,
          owner,
          (candidate) =>
            worker.current.syncOnce(candidate, undefined, undefined, {
              signal
            }),
          (path) => fetch(path, { signal })
        );
        if (signal.aborted) return;
        const bodies = Object.values(
          seed.document.derived.bodyRepresentations
        ).filter((b) => !b.consumed);
        if (assembly) {
          const parts = seed.document.assembly?.components;
          const ids = new Set(parts?.map((part) => part.bodyId));
          if (
            !parts ||
            parts.length < 2 ||
            parts.length !== ids.size ||
            ids.size !== bodies.length ||
            bodies.some((body) => !ids.has(body.bodyId) || !body.exportableStep)
          )
            throw new Error('Every component needs a complete solid.');
        } else if (bodies.length !== 1)
          throw new Error('This part needs one complete solid.');
        if (assembly) source.current = { model, seed, values };
        setBuilt({ values, owner, seed });
      } catch (e) {
        if (!signal.aborted)
          setBuilt({
            values,
            owner,
            error:
              e instanceof Error ? e.message : 'Could not build this model.'
          });
      }
    };
    const timer = setTimeout(() => void build(), 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [model, values, owner, invalid, retry, assembly]);

  // Switching views reuses the exact solids. Explode offsets are only drawn,
  // never applied to the saved document or sent to the exporter.
  useEffect(() => {
    if (!seed || print) return;
    let cancelled = false;
    void drawPreview(seed, selectedId, exploded).then(
      (image) => {
        if (!cancelled) setPreview({ seed, selectedId, exploded, image });
      },
      (e: unknown) => {
        if (!cancelled)
          setBuilt({
            values,
            owner,
            error: e instanceof Error ? e.message : 'Could not draw this model.'
          });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [seed, selectedId, exploded, values, owner, print]);

  function edit(next: ModelValues) {
    setValues(next);
    setMessage('');
  }

  async function act(action: 'stl' | 'step' | 'open' | 'copy') {
    if (!seed || !drawn || pending || (selectedId && !selected)) return;
    setPending(action);
    setMessage('');
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(
          new URL(modelPath(model, values), location.origin).href
        );
        setMessage(
          print ? 'Model link copied.' : 'Link copied with these dimensions.'
        );
      } else if (action === 'open') {
        await onOpen(seed);
        trackLibrary('library_editor', group);
      } else {
        const name =
          (print
            ? printFile(model, values).file
            : model.slug + (selected ? '-' + selected.id : '')) +
          '.' +
          action;
        const expected = selected ? 1 : (components?.length ?? 1);
        const result = await geometry.exportModel(
          action,
          seed.document,
          selected ? [selected.bodyId] : [],
          {
            allShownBodies: !selected,
            bodySelection: !!selected,
            units: 'mm',
            fileName: name
          }
        );
        if (
          !('text' in result) ||
          !result.text ||
          result.warnings.length ||
          result.shellWarnings?.length ||
          result.omittedMeshReferences?.length ||
          (result.bodyCount !== undefined && result.bodyCount !== expected)
        )
          throw new Error('Check the model in the editor before exporting.');
        if (await saveCadTextFile(name, action, result.text)) {
          setMessage('Exported ' + name);
          trackLibrary(
            action === 'stl' ? 'library_stl' : 'library_step',
            group
          );
          if (changed) trackLibrary('library_custom_export', group);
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
  const disabled = !drawn || Boolean(pending);
  function statusText() {
    if (invalid) {
      return print
        ? 'Choose an available size.'
        : 'Check ' + invalid.label.toLowerCase() + ' against the range above.';
    }
    if (error) return error;
    if (print && !seed) return 'Loading the STEP file…';
    if (pending === 'open') return 'Opening a copy…';
    if (pending === 'copy') return 'Copying…';
    if (pending) return 'Exporting…';
    if (message) return message;
    if (print) return 'Open a local copy to edit the imported solid.';
    if (exploded) return 'Downloads use the assembled positions.';
    return assembly
      ? 'The editor opens a local copy of the whole assembly.'
      : 'Opening the editor saves a new copy on this device.';
  }
  const copyButton = (
    <button
      type="button"
      className="model-link"
      onClick={() => void act('copy')}
      disabled={disabled}
    >
      <Copy size={16} />
      Copy link
    </button>
  );
  const actions = (
    <>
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
      <p role="status">{statusText()}</p>
      {error && (
        <button
          type="button"
          className="model-link"
          onClick={() => {
            source.current = null;
            setBuilt(undefined);
            setRetry((n) => n + 1);
          }}
        >
          Try again
        </button>
      )}
    </>
  );
  if (print)
    return (
      <PrintablesPage
        model={model}
        values={values}
        seed={seed}
        pending={!!pending}
        loading={!invalid && !error && !seed}
        edit={edit}
        copyButton={copyButton}
        actions={actions}
      />
    );
  return (
    <>
      <div className="model-heading">
        <h1>{model.name}</h1>
        {copyButton}
        <p>{model.description}</p>
      </div>
      <div className="model-detail">
        <div
          className={inspect ? 'model-stage print-stage' : 'model-stage'}
          aria-busy={!drawn && !invalid && !error}
        >
          {body && <PrintViewer body={body} reverse={false} />}
          {!inspect && preview && (
            <img
              src={preview.image}
              alt={
                (selected?.name ?? model.name) +
                (exploded ? ' exploded view' : ' preview')
              }
              width="720"
              height="400"
            />
          )}
          {(!seed || !preview) && (
            <span>
              {invalid || error ? 'Check dimensions' : 'Building model…'}
            </span>
          )}
          {generator && (
            <div className="model-views">
              <button
                type="button"
                aria-pressed={inspect}
                onClick={() => setInspect(!inspect)}
                disabled={!drawn}
              >
                {inspect ? 'Show preview' : 'Rotate in 3D'}
              </button>
            </div>
          )}
          {assembly && (
            <div
              className="model-views"
              role="group"
              aria-label="Assembly view"
            >
              {['Assembled', 'Exploded'].map((label) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={
                    !selectedId && exploded === (label === 'Exploded')
                  }
                  disabled={!seed || !!pending}
                  onClick={() => {
                    setSelectedId('');
                    setExploded(label === 'Exploded');
                    setMessage('');
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="model-settings">
          <h2>
            {assembly ? 'Assembly settings' : 'Dimensions'}{' '}
            <button
              className="model-link"
              type="button"
              disabled={!!pending}
              onClick={() => edit(defaultsFor(model))}
            >
              <RotateCcw size={14} /> Reset
            </button>
          </h2>
          {model.slug === 'gridfinity-bin' && !invalid && (
            <p aria-live="polite">
              <strong>
                {42 * Number(values.wide) - 0.5} ×{' '}
                {42 * Number(values.deep) - 0.5} × {7 * Number(values.high)} mm
              </strong>
              {' · '}
              {Number(values.columns) * Number(values.rows)}{' '}
              {values.columns === '1' && values.rows === '1'
                ? 'compartment'
                : 'compartments'}
            </p>
          )}
          {model.fields.map((f) =>
            f.key === 'magnets' ? (
              <label key={f.key}>
                <span>
                  Magnet pockets
                  <small>Four per cell for 6 × 2 mm magnets</small>
                </span>
                <select
                  aria-label={f.label}
                  required
                  value={values[f.key] ?? ''}
                  disabled={!!pending}
                  onChange={(e) => edit({ ...values, magnets: e.target.value })}
                >
                  <option value="" disabled>
                    Choose
                  </option>
                  <option value="0">None</option>
                  <option value="1">Include</option>
                </select>
              </label>
            ) : (
              <label key={f.key}>
                <span>
                  {f.label}
                  <small>
                    {f.min}–{f.max}
                    {f.motion === 'deg' ? '°' : f.integer ? '' : ' mm'}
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
            )
          )}
          {model.slug === 'gridfinity-bin' && (
            <p>
              Walls are 1.6 mm thick. Set the layout here before opening the bin
              as a single STEP solid in the editor.
            </p>
          )}
          {model.slug === 'hammer-holder' && (
            <p>
              Allow clearance around the widest part of the handle. Check that
              the head spans both forks.
              {Number(values.hammers) > 1 && !invalid && (
                <>
                  {' '}
                  Hammer centers are{' '}
                  {Number(
                    (
                      Number(values.opening) +
                      2 * Number(values.arm) +
                      95
                    ).toFixed(2)
                  )}{' '}
                  mm apart.
                </>
              )}{' '}
              <a
                className="model-link generator-link"
                href="/models/hammer-holder-wall-mount"
              >
                Buy an original stock size
              </a>
            </p>
          )}
          {model.fields
            .filter((f) => f.motion)
            .map((f) => (
              <input
                key={f.key}
                type="range"
                aria-label={'Adjust ' + f.label.toLowerCase()}
                min={f.min}
                max={f.max}
                step="any"
                value={
                  validDimension(f, values[f.key] ?? '')
                    ? values[f.key]
                    : f.initial
                }
                disabled={!!pending}
                onChange={(e) =>
                  edit({
                    ...values,
                    [f.key]: String(
                      Math.round(Number(e.target.value) * 10) / 10
                    )
                  })
                }
              />
            ))}
          {assembly && (
            <label>
              Download
              <select
                aria-label="Download scope"
                value={selectedId}
                disabled={!components || !!pending}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setExploded(false);
                  setMessage('');
                }}
              >
                <option value="">
                  Whole assembly{components && ' (' + components.length + ')'}
                </option>
                {components?.map((part) => (
                  <option key={part.id} value={part.id}>
                    {part.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {actions}
        </div>
      </div>
    </>
  );
}
