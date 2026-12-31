import { Copy, FileAxis3d, FileBox, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ParameterNode, UnitSystem } from '@openzcad/shared';
import { ParameterRow, parameterTable } from './ParameterRows';
import { RailMore, TWEAK_TOOL_ORDER } from './RailMore';
import { Tooltip } from './Tooltip';
import { PartsListIdProvider, PartsListModeProvider } from './ViewModeRail';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { SIDEBAR_OVER_MODEL_MEDIA } from '../lib/panelLayout';
import { parameterDisplayName } from '../lib/parameterDisplayName';
import type { ExactExportControls } from '../lib/exactExportScope';

/** Every format the Export mesh dialog offers; this said "3MF or STL". */
const MESH_FORMATS = '3MF, STL, OBJ, glTF or PLY';

interface TweakPanelProps {
  /**
   * The parameters or the parts list have just come up over the model, on
   * their own or with a mode change: as a phone's sheet, or as the card that
   * takes a third of an upright tablet or a phone on its side. Nothing else
   * here asks the camera to move: a wider stage keeps the view where it was.
   */
  onPhoneSheetShown?(): void;
  units?: UnitSystem;
  /** Untyped parameters only ever used as a length. */
  parametersInUnits?: ReadonlySet<string>;
  parameters: ParameterNode[];
  parameterValues: Record<string, number>;
  canExport: boolean;
  modelError?: string | null;
  /** Name of the body the export will target, or null for "all bodies". */
  exportScope: string | null;
  /** Recovery guidance when no bodies are available in the export scope. */
  exportUnavailableReason?: string | null;
  /** As TopBar's: why export is holding bodies back. */
  exportWithheld?: string | null;
  /**
   * #2097, #2102: what STEP and IGES say beside the shared scope. They
   * leave mesh references out (`note`, `scopeLabel`) and are unavailable
   * when the scope holds nothing else (`unavailableReason`).
   */
  exactExport?: ExactExportControls | null;
  onPreviewParameter?(name: string, expression: string | null): void;
  onSetParameter(
    name: string,
    expression: string
  ): void | Promise<string | null>;
  onViewActivityLog(): void;
  parameterMinimums?: Record<string, number>;
  onExportStep(): void;
  onOpenMeshExport(): void;
  /**
   * Present in a shared-link session: the visitor can fork the model into a
   * project of their own. Absent on an ordinary project, where the copy
   * affordances already live in the project shelf.
   */
  share: { onMakeCopy(): void } | null;
  /**
   * F06: the model's configurations, when it has a table. Picking one
   * rebuilds the model as that row, one undoable step like a parameter.
   */
  configuration?: {
    rows: { id: string; name: string }[];
    activeRowId: string;
    /**
     * Switches to the row. A switch can be asynchronous (it re-solves
     * sketches first); its promise settles once the switch commits, is
     * refused, or is overtaken by a later one.
     */
    onActivate(rowId: string): void | Promise<unknown>;
  } | null;
  /**
   * The parameter table's flyout: open to begin with — the knobs are what
   * Tweak is for — and remembered per device by the caller.
   */
  panelOpen: boolean;
  onTogglePanel(): void;
  /**
   * The parts list, shared with View mode: its rail button(s) go first on
   * this rail, and its list, when open, stands above the parameter table.
   */
  parts?: {
    buttons(open: boolean, onOpenChange: (open: boolean) => void): ReactNode;
    list: ReactNode;
    open?: boolean;
    onOpenChange?(open: boolean): void;
  };
}

/**
 * Tweak mode's whole left side: a thin icon rail, the verb rail's twin, that
 * holds the parameter table's button and the export actions — and, in a
 * shared-link session, the way out into a copy of your own — with the table
 * itself as a flyout beside it. It shows nothing else on purpose. A visitor
 * who followed a link is here to turn the model's published knobs and
 * download the result, and every extra panel is a question they should
 * never have to answer.
 */
export function TweakPanel({
  onPhoneSheetShown,
  units,
  parametersInUnits,
  parameters,
  parameterValues,
  parameterMinimums,
  canExport,
  modelError,
  exportScope,
  exportWithheld = null,
  exportUnavailableReason = null,
  exactExport = null,
  onSetParameter,
  onViewActivityLog,
  onPreviewParameter,
  onExportStep,
  onOpenMeshExport,
  share,
  configuration = null,
  panelOpen,
  onTogglePanel,
  parts
}: TweakPanelProps) {
  const phone = useMediaQuery('(max-width: 479px)');
  // A phone on its side has the height for one of the two lists: with both
  // up, Parameters showed its hint and not one value.
  const short = useMediaQuery('(max-height: 540px)');
  const oneList = phone || short;
  const overModel = useMediaQuery(SIDEBAR_OVER_MODEL_MEDIA);
  // F06: the row last picked while its switch is still pending. The picker
  // shows it instead of the model's row, so picking the model's row again
  // (to cancel a slower switch) is a real change that reaches onActivate.
  const [requestedRowId, setRequestedRowId] = useState<string | null>(null);
  const latestRequestRef = useRef(0);
  const activeRowId = configuration?.activeRowId ?? null;
  useEffect(() => {
    if (activeRowId !== null && activeRowId === requestedRowId)
      setRequestedRowId(null);
  }, [activeRowId, requestedRowId]);
  function activateConfiguration(rowId: string) {
    if (!configuration) return;
    const request = ++latestRequestRef.current;
    const pending = configuration.onActivate(rowId);
    if (!pending) {
      setRequestedRowId(null);
      return;
    }
    setRequestedRowId(rowId);
    // Refused or overtaken: show the model's actual row again.
    const settle = () => {
      if (latestRequestRef.current === request) setRequestedRowId(null);
    };
    pending.then(settle, settle);
  }
  const [phonePanel, setPhonePanel] = useState<'parameters' | 'parts'>(
    'parameters'
  );
  const partsOpen = parts?.open ?? Boolean(parts?.list);
  const previousOpen = useRef({ parameters: panelOpen, parts: partsOpen });
  const parametersButtonRef = useRef<HTMLButtonElement>(null);
  // Named by the Parameters button's aria-controls, so its help stays hidden
  // while the table is open beside the rail (Tooltip's ownFlyoutBoxes).
  const parametersPanelId = useId();
  useEffect(() => {
    if (panelOpen && !previousOpen.current.parameters)
      setPhonePanel('parameters');
    else if (partsOpen && !previousOpen.current.parts) setPhonePanel('parts');
    previousOpen.current = { parameters: panelOpen, parts: partsOpen };
  }, [panelOpen, partsOpen]);
  const selectedPhonePanel =
    phonePanel === 'parameters'
      ? panelOpen
        ? 'parameters'
        : 'parts'
      : partsOpen
        ? 'parts'
        : 'parameters';
  const showParameters =
    panelOpen && (!oneList || selectedPhonePanel === 'parameters');
  const showParts = partsOpen && (!oneList || selectedPhonePanel === 'parts');
  const phoneSheetShown = overModel && (showParameters || showParts);
  const phoneSheetCallback = useRef(onPhoneSheetShown);
  phoneSheetCallback.current = onPhoneSheetShown;
  useEffect(() => {
    // This panel is lazy, so it can mount after its mode has rendered: the
    // sheet's own effect says when it is up, not the mode switch.
    if (phoneSheetShown) phoneSheetCallback.current?.();
  }, [phoneSheetShown]);
  const exportTitle = (format: string) =>
    canExport
      ? `Export ${exportScope ?? 'all bodies'} as ${format}${exportWithheld ? `. ${exportWithheld}` : ''}`
      : modelError
        ? 'Enter a valid parameter value before exporting'
        : (exportWithheld ??
          exportUnavailableReason ??
          'The model has no body to export');
  // As TopBar's: STEP leaves mesh references out (#2102), and is off when
  // the scope holds nothing else (#2097).
  const stepScope = exactExport?.scopeLabel ?? exportScope;
  const canExportStep = canExport && !exactExport?.unavailableReason;
  const stepTitle = canExportStep
    ? `Export ${stepScope ?? 'all bodies'} as STEP${exportWithheld ? `. ${exportWithheld}` : ''}${exactExport?.note ? `. ${exactExport.note}` : ''}`
    : canExport && exactExport?.unavailableReason
      ? exactExport.unavailableReason
      : exportTitle('STEP');
  const table = parameterTable(parameters);
  const names = parameters.map((parameter) => parameter.name);
  return (
    <PartsListIdProvider>
      <div className="tweak-rail" role="toolbar" aria-label="Tweak tools">
        {parts && (
          <>
            {parts.buttons(showParts, (open) => {
              if (oneList && open) setPhonePanel('parts');
              parts.onOpenChange?.(open);
            })}
            <span className="tweak-rail-divider" aria-hidden="true" />
          </>
        )}
        <Tooltip
          label="Parameters"
          description={
            panelOpen ? 'Hide the parameter table' : 'Show the parameter table'
          }
        >
          <button
            ref={parametersButtonRef}
            type="button"
            className={showParameters ? 'active' : undefined}
            aria-label="Parameters"
            aria-expanded={showParameters}
            aria-controls={showParameters ? parametersPanelId : undefined}
            onClick={() => {
              if (oneList && !showParameters) {
                setPhonePanel('parameters');
                if (!panelOpen) onTogglePanel();
              } else onTogglePanel();
            }}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        <span className="tweak-rail-divider" aria-hidden="true" />
        <Tooltip label="Export STEP" description={stepTitle}>
          <button
            type="button"
            data-rail-tool="export-step"
            aria-label={`Export STEP — ${stepScope ?? 'all bodies'}`}
            disabled={!canExportStep}
            onClick={onExportStep}
          >
            <FileBox size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip
          label="Export mesh…"
          description={`${exportTitle(MESH_FORMATS)}`}
        >
          <button
            type="button"
            data-rail-tool="export-mesh"
            aria-label={`Export mesh… — ${MESH_FORMATS}`}
            disabled={!canExport}
            onClick={onOpenMeshExport}
          >
            <FileAxis3d size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        {share && (
          <Tooltip
            label="Make a copy"
            description="Copy it into your own project to edit in Build"
          >
            <button
              type="button"
              data-rail-tool="copy"
              aria-label="Make a copy"
              onClick={share.onMakeCopy}
            >
              <Copy size={16} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <RailMore
          rail=".tweak-rail"
          order={TWEAK_TOOL_ORDER}
          label="More Tweak tools"
        />
      </div>
      <div
        className={`tweak-flyouts${panelOpen || partsOpen ? ' is-open' : ''}`}
        data-rail-flyouts=""
      >
        {phone && (panelOpen || partsOpen) && (
          <div
            className="tweak-sheet-tabs"
            role="group"
            aria-label="Tweak panels"
          >
            <button
              type="button"
              aria-pressed={selectedPhonePanel === 'parameters'}
              onClick={() => {
                setPhonePanel('parameters');
                if (!panelOpen) onTogglePanel();
              }}
            >
              Parameters
            </button>
            {parts && (
              <button
                type="button"
                aria-pressed={selectedPhonePanel === 'parts'}
                onClick={() => {
                  setPhonePanel('parts');
                  if (!partsOpen) parts.onOpenChange?.(true);
                }}
              >
                Parts
              </button>
            )}
            <button
              type="button"
              className="model-panel-action"
              aria-label="Close Tweak panel"
              onClick={() => {
                if (panelOpen) onTogglePanel();
                if (partsOpen) parts?.onOpenChange?.(false);
                requestAnimationFrame(() =>
                  parametersButtonRef.current?.focus({ preventScroll: true })
                );
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {showParts && parts?.list && (
          <PartsListModeProvider
            mode="tweak"
            onClose={() => parts.onOpenChange?.(false)}
          >
            {parts.list}
          </PartsListModeProvider>
        )}
        {showParameters && (
          <aside
            id={parametersPanelId}
            className="sidebar tweak-panel"
            aria-label="Parameters"
          >
            <header className="model-panel-header tweak-panel-heading">
              <SlidersHorizontal
                className="model-panel-icon"
                size={13}
                aria-hidden="true"
              />
              <h2 className="model-panel-title">
                <span className="model-panel-name">Parameters</span>
                {parameters.length > 0 && (
                  <>
                    {' '}
                    <span className="model-panel-count">
                      {parameters.length}
                    </span>
                  </>
                )}
              </h2>
              <button
                type="button"
                className="model-panel-action"
                aria-label="Close parameters"
                onClick={() => {
                  onTogglePanel();
                  requestAnimationFrame(() =>
                    parametersButtonRef.current?.focus({ preventScroll: true })
                  );
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </header>
            {/* How to change a value only where there is one to change. */}
            {parameters.length > 0 && (
              <p className="muted tweak-panel-intro">
                Change a value and press Enter, or use an on/off toggle.
              </p>
            )}
            {configuration && configuration.rows.length > 0 && (
              <label className="tweak-configuration">
                <span>Configuration</span>
                <select
                  value={requestedRowId ?? configuration.activeRowId}
                  onChange={(event) =>
                    activateConfiguration(event.target.value)
                  }
                >
                  {configuration.rows.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {modelError && (
              <p className="parameter-feedback error" role="alert">
                {modelError} Enter a valid parameter value to rebuild the model.
              </p>
            )}
            {parameters.length > 0 ? (
              <div className="param-list tweak-panel-params">
                {parameters.map((parameter) => (
                  <div className="param-entry" key={parameter.parameterId}>
                    <ParameterRow
                      readableName
                      parameter={parameter}
                      value={parameterValues[parameter.name]}
                      minimum={parameterMinimums?.[parameter.name]}
                      {...(units ? { units } : {})}
                      measuresLength={
                        parametersInUnits?.has(parameter.name) ?? false
                      }
                      onSet={onSetParameter}
                      onViewDetails={onViewActivityLog}
                      onPreview={onPreviewParameter}
                      table={table}
                      names={names}
                    />
                    {parameter.description &&
                      parameterDisplayName(
                        parameter.name,
                        parameter.description
                      ) !== parameter.description.trim() && (
                        <p className="param-description-text">
                          {parameter.description}
                        </p>
                      )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted sidebar-hint">
                This model offers no parameters to adjust.
              </p>
            )}
          </aside>
        )}
      </div>
    </PartsListIdProvider>
  );
}
