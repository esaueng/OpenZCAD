import {
  ArrowRight,
  Copy,
  Download,
  RotateCcw,
  ShoppingBag
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createLiveModelBuild,
  type LiveBuild,
  type LiveFrame
} from '../../lib/liveModelBuild';
import {
  defaultsFor,
  dimensionsFromSearch,
  fieldUnit,
  isDefault,
  modelPath,
  validDimension,
  type ModelValues,
  type PublicModel
} from '../../lib/publicModels';
import { libraryGroup } from '../../lib/libraryMetrics';
import { trackLibrary, trackUsage } from '../../lib/analytics';
import { saveCadTextFile } from '../../lib/desktopBridge';
import { buildAssemblyView } from '../../lib/assembly/assemblyView';
import { assemblyRecipes } from '../../lib/assemblyRecipes';
import PrintablesPage from './PrintablesPage';
import ModelFieldRow from './ModelFieldRow';
import ModelStage from './ModelStage';
import type { ModelView } from './modelScene';
import { printFile } from '../../lib/printablesModels';
import {
  assertCloudFunctionsEnabledOnDevice,
  combineAbortSignals
} from '../../lib/cloudMode';
import { printOrdersOpen, sendPrintOrder } from '../../lib/printOrder';
import type { LibraryHost } from './ModelLibrary';

/** How long the order page may take before the part can be changed or sent again. */
const ORDER_PAGE_WAIT_MS = 15_000;

/** The solids to draw: all of them, or one component of an assembly. */
function viewOf(
  model: PublicModel,
  { document, bodies }: LiveFrame,
  selectedId: string,
  exploded: boolean
): ModelView {
  // Explode offsets are only drawn, never applied to the saved document or
  // sent to the exporter.
  const solve = (overrides: Map<string, number[]>) =>
    buildAssemblyView(document, {
      overrides,
      placementOverrides: new Map(),
      selectedJointId: null,
      jointTool: null,
      exploded
    });
  const assembly = solve(new Map());
  if (!assembly || model.category !== 'Assemblies') return { bodies };
  const travel = model.fields.find((f) => f.motion)?.max ?? 0;
  const marks = new Map(
    assemblyRecipes[model.slug]().flatMap(({ id, mark }) => {
      const part = document.assembly?.components.find((c) => c.id === id);
      return part && mark ? [[part.bodyId, mark]] : [];
    })
  );
  const driver = document.assembly?.joints.find(({ kind }) => kind !== 'rigid');
  return {
    bodies: bodies.filter(
      ({ bodyId }) =>
        !selectedId || assembly.componentByBody.get(bodyId) === selectedId
    ),
    matrices: assembly.matrices,
    marks,
    motion: () =>
      [0, 1 / 3, 2 / 3, 1].map(
        (part) =>
          solve(new Map(driver && [[driver.id, [part * travel]]]))!.matrices
      )
  };
}

/** Outside size of a single part, to 0.1 mm. */
function overallSize({ bodies }: LiveFrame): string | null {
  const box = bodies.length === 1 && bodies[0]?.bbox;
  if (!box) return null;
  return (
    (['x', 'y', 'z'] as const)
      .map((axis) => Number((box.max[axis] - box.min[axis]).toFixed(1)))
      .join(' × ') + ' mm'
  );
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
  const [frame, setFrame] = useState<LiveFrame>();
  const [built, setBuilt] = useState<LiveBuild>();
  const [selectedId, setSelectedId] = useState('');
  const [exploded, setExploded] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState('');
  const worker = useRef(geometry);
  worker.current = geometry;
  const live = useRef<ReturnType<typeof createLiveModelBuild> | null>(null);
  // Library pages share one document, so leaving this one has to stop an
  // export or an editor copy still under way: neither may land on the next.
  const page = useRef<AbortController | null>(null);
  const invalid = model.fields.find(
    (f) => !validDimension(f, values[f.key] ?? '')
  );
  // A change invalidates the previous export at once. The view follows as
  // each solid lands; only the settled one can be downloaded or opened.
  const current =
    built?.values === values && built.owner === owner ? built : null;
  const seed = current && 'seed' in current ? current.seed : null;
  const error = current && 'error' in current ? current.error : '';
  const print = model.category === 'Printables';
  const assembly = model.category === 'Assemblies';
  const components = seed?.document.assembly?.components;
  const selected = components?.find((part) => part.id === selectedId);
  // The list to choose from stays put while a solid is rebuilt.
  const parts = frame?.document.assembly?.components;
  const view = useMemo(
    () => (frame ? viewOf(model, frame, selectedId, exploded) : null),
    [model, frame, selectedId, exploded]
  );

  useEffect(() => {
    const builder = createLiveModelBuild({
      geometry: () => worker.current,
      onFrame: setFrame,
      onBuilt: setBuilt
    });
    const visit = new AbortController();
    live.current = builder;
    page.current = visit;
    return () => {
      builder.dispose();
      visit.abort();
    };
  }, []);
  useEffect(() => {
    if (invalid) live.current?.cancel();
    else live.current?.request({ model, values, owner });
  }, [model, values, owner, invalid]);
  useEffect(() => {
    if (seed && changed && !customized.current) {
      customized.current = trackLibrary('library_customize', group);
    }
  }, [seed, changed, group]);

  function edit(next: ModelValues) {
    setValues(next);
    setMessage('');
  }

  /** The settled solid as a file, or an error when it is not all there. */
  async function exportFile(
    format: 'stl' | 'step',
    { document }: NonNullable<typeof seed>,
    fileName: string,
    signal: AbortSignal
  ) {
    const expected = selected ? 1 : (components?.length ?? 1);
    const result = await geometry.exportModel(
      format,
      document,
      selected ? [selected.bodyId] : [],
      {
        allShownBodies: !selected,
        bodySelection: !!selected,
        units: 'mm',
        fileName,
        signal
      }
    );
    signal.throwIfAborted();
    if (
      !('text' in result) ||
      !result.text ||
      result.warnings.length ||
      result.shellWarnings?.length ||
      result.omittedMeshReferences?.length ||
      (result.bodyCount !== undefined && result.bodyCount !== expected)
    )
      throw new Error('Check the model in the editor before exporting.');
    return result.text;
  }

  /** Hands the part to Esau Labs and goes to the page to order it on. */
  async function buy(settled: NonNullable<typeof seed>, left: AbortSignal) {
    assertCloudFunctionsEnabledOnDevice();
    // The browser can keep a page someone has left and wake it on Back, where
    // an order still under way would carry them off to the shop.
    const gone = new AbortController();
    const leave = () => gone.abort();
    window.addEventListener('pagehide', leave);
    const { signal, release } = combineAbortSignals([left, gone.signal]);
    try {
      const step = await exportFile(
        'step',
        settled,
        model.slug + '.step',
        signal
      );
      const url = await sendPrintOrder(model, values, step, signal);
      signal.throwIfAborted();
      // So Back returns to these dimensions, not the ones the page opened at.
      history.replaceState(history.state, '', modelPath(model, values));
      location.assign(url);
      // This page stays up until the shop's arrives. Hold it as it was sent, so
      // nothing is sent twice or changed after it, unless the visit is stopped.
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        setTimeout(resolve, ORDER_PAGE_WAIT_MS);
      });
      signal.throwIfAborted();
      throw new Error('The Esau Labs page did not open. Try again.');
    } catch (e) {
      if (!gone.signal.aborted) throw e;
    } finally {
      window.removeEventListener('pagehide', leave);
      release();
    }
  }

  async function act(action: 'stl' | 'step' | 'open' | 'copy' | 'buy') {
    const left = page.current?.signal;
    if (!left || !seed || pending || (selectedId && !selected)) return;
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
        if (await onOpen(seed, left)) trackLibrary('library_editor', group);
      } else if (action === 'buy') {
        await buy(seed, left);
      } else {
        const name =
          (print
            ? printFile(model, values).file
            : model.slug + (selected ? '-' + selected.id : '')) +
          '.' +
          action;
        const text = await exportFile(action, seed, name, left);
        if (await saveCadTextFile(name, action, text, left)) {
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
      if (left.aborted) return;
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
  function statusText() {
    if (invalid) {
      if (print) return 'Choose an available size.';
      return (
        invalid.label +
        (invalid.integer
          ? ' must be a whole number from '
          : ' must be a number from ') +
        invalid.min +
        ' to ' +
        invalid.max +
        fieldUnit(invalid) +
        '.'
      );
    }
    if (error) return error;
    if (print && !seed) return 'Loading the STEP file…';
    if (pending === 'open') return 'Opening a copy…';
    if (pending === 'copy') return 'Copying…';
    if (pending === 'buy') return 'Sending your part to Esau Labs…';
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
            setBuilt(undefined);
            live.current?.reset();
            live.current?.request({ model, values, owner });
          }}
        >
          Try again
        </button>
      )}
      {printOrdersOpen && !print && !assembly && (
        <>
          <button
            type="button"
            className="print-order"
            disabled={disabled}
            onClick={() => void act('buy')}
          >
            <ShoppingBag size={21} aria-hidden="true" />
            <span>
              Buy this print from Esau Labs
              <small>At these dimensions. See the price first.</small>
            </span>
            <ArrowRight size={18} aria-hidden="true" />
          </button>
          <p className="print-order-note">
            This sends the part’s STEP file, name and dimensions to Esau Labs.{' '}
            <a href="/privacy#printed-parts" target="_blank" rel="noopener">
              Privacy
            </a>
          </p>
        </>
      )}
    </>
  );
  const busy = !invalid && !error && frame?.values !== values;
  const stage = {
    view,
    busy,
    unmatched: Boolean(invalid || error),
    status:
      invalid || error
        ? 'Check ' + (print ? 'the size' : 'dimensions')
        : frame
          ? null
          : 'Loading 3D view…'
  };
  if (print)
    return (
      <PrintablesPage
        model={model}
        values={values}
        stage={stage}
        pending={!!pending}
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
        <ModelStage
          {...stage}
          fitKey={selectedId + (exploded ? ' exploded' : '')}
          reverse={model.slug === 'hammer-holder'}
          // The picture shows the default sizes, so it stands in for no other.
          still={
            isDefault(model, values)
              ? {
                  src: '/models/' + model.slug + '.webp',
                  alt: model.name + ' preview'
                }
              : undefined
          }
          size={frame && overallSize(frame)}
        >
          {assembly && (
            <div
              className="model-views oz-segmented"
              role="group"
              aria-label="Assembly view"
            >
              {['Assembled', 'Exploded'].map((label) => (
                <button
                  key={label}
                  type="button"
                  className="oz-segment"
                  aria-pressed={
                    !selectedId && exploded === (label === 'Exploded')
                  }
                  disabled={!frame || !!pending}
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
        </ModelStage>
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
          {model.fields.map((f) =>
            f.key === 'magnets' ? (
              <div key={f.key} className="model-choice">
                <span>
                  {f.label}
                  <small>Four 6 × 2 mm per cell</small>
                </span>
                <div
                  className="oz-segmented"
                  role="radiogroup"
                  aria-label={f.label}
                >
                  {[
                    ['0', 'None'],
                    ['1', 'Include']
                  ].map(([value, label]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name={f.key}
                        value={value}
                        checked={values[f.key] === value}
                        disabled={!!pending}
                        onChange={() => edit({ ...values, magnets: value! })}
                      />
                      <span className="oz-segment">{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <ModelFieldRow
                key={f.key}
                field={f}
                value={values[f.key] ?? ''}
                disabled={!!pending}
                onChange={(value) => edit({ ...values, [f.key]: value })}
              />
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
              the head rests on both arms.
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
          {assembly && (
            <label>
              Download
              <select
                aria-label="Download scope"
                value={selectedId}
                disabled={!parts || !!pending}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setExploded(false);
                  setMessage('');
                }}
              >
                <option value="">
                  Whole assembly{parts && ' (' + parts.length + ')'}
                </option>
                {parts?.map((part) => (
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
