import { Copy, Eye, EyeOff, Layers3, Scan, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject
} from 'react';
import type { DerivedBodyRepresentation } from '@openzcad/shared';
import { Tooltip } from './Tooltip';

interface PartsProps {
  /** Live bodies, hidden ones included — this is the list that unhides them. */
  bodies: DerivedBodyRepresentation[];
  hiddenBodyIds: ReadonlySet<string>;
  selectedBodyIds: string[];
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelectBody(bodyId: string, additive: boolean): void;
  onToggleVisibility(bodyId: string): void;
  /** Hides every other body; running it on the only visible body undoes it. */
  onIsolate(bodyId: string): void;
  onShowAll(): void;
  /**
   * F06: the configuration this view shows. Picking one draws that row
   * here without changing the model's active row.
   */
  configuration?: {
    rows: readonly { id: string; name: string }[];
    activeRowId: string;
    /** The row shown, or null for the active one. */
    shownRowId: string | null;
    /** Set while the chosen row is still being built. */
    building?: boolean;
    error?: string | null;
    onShow(rowId: string | null): void;
  } | null;
}

type PartsListMode = 'view' | 'tweak';

/**
 * Which mode's rail the parts list opens from. View and Tweak share the list
 * but not its promise: View locks everything, while Tweak still changes
 * parameter values, so "geometry is locked" was wrong there.
 */
const PartsListModeContext = createContext<{
  mode: PartsListMode;
  onClose?: () => void;
}>({ mode: 'view' });

/**
 * Tells a parts list below it which mode it serves (View by default), and
 * how its header closes it: beside a rail. In a tray's page, the page does.
 */
export function PartsListModeProvider({
  mode,
  onClose,
  children
}: {
  mode: PartsListMode;
  onClose?: () => void;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ mode, onClose }), [mode, onClose]);
  return (
    <PartsListModeContext.Provider value={value}>
      {children}
    </PartsListModeContext.Provider>
  );
}

/**
 * The id the parts list takes beside a rail, so the rail's Parts button can
 * name it in `aria-controls`: its tooltip stays hidden while that list is
 * open rather than covering its rows (Tooltip's ownFlyoutBoxes). With it,
 * that button, which takes focus back when the list's own Close closes it.
 */
const PartsListIdContext = createContext<{
  id: string;
  button: RefObject<HTMLButtonElement | null>;
} | null>(null);

/** Pairs a rail's Parts button with the parts list it opens. */
export function PartsListIdProvider({ children }: { children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const pair = useMemo(() => ({ id, button }), [id]);
  return (
    <PartsListIdContext.Provider value={pair}>
      {children}
    </PartsListIdContext.Provider>
  );
}

const PARTS_LIST_FOOTNOTE: Record<PartsListMode, string> = {
  view: 'Visibility only — geometry is locked in View mode.',
  // The lane already says the design stays locked in Tweak; saying it here
  // and in the Parameters panel as well put it on screen three times.
  tweak: 'Show or hide parts here. Change dimensions in Parameters.'
};

/**
 * The rail's Parts button: opens the parts list beside the rail and wears
 * the part count. With parts hidden, a second button brings them all back
 * without opening the list.
 */
export function PartsRailButtons({
  bodies,
  hiddenBodyIds,
  open,
  onOpenChange,
  onShowAll
}: Pick<
  PartsProps,
  'bodies' | 'hiddenBodyIds' | 'open' | 'onOpenChange' | 'onShowAll'
>) {
  const hiddenCount = bodies.filter((body) =>
    hiddenBodyIds.has(body.bodyId)
  ).length;
  const list = useContext(PartsListIdContext);
  return (
    <>
      <Tooltip
        label="Parts"
        description={
          open
            ? 'Hide the parts list'
            : `Show the parts list — ${bodies.length} ${bodies.length === 1 ? 'part' : 'parts'}`
        }
      >
        <button
          ref={list?.button}
          type="button"
          className={open ? 'active' : undefined}
          aria-label={open ? 'Hide the parts list' : 'Show the parts list'}
          aria-expanded={open}
          aria-controls={open ? list?.id : undefined}
          onClick={() => onOpenChange(!open)}
        >
          <Layers3 size={16} aria-hidden="true" />
          <span className="rail-count" aria-hidden="true">
            {bodies.length}
          </span>
        </button>
      </Tooltip>
      {hiddenCount > 0 && (
        <Tooltip
          label="Show all"
          description={`${hiddenCount} ${hiddenCount === 1 ? 'part is' : 'parts are'} hidden`}
        >
          <button
            type="button"
            aria-label={`Show all (${hiddenCount} hidden)`}
            onClick={onShowAll}
          >
            <EyeOff size={16} aria-hidden="true" />
            <span className="rail-count" aria-hidden="true">
              {hiddenCount}
            </span>
          </button>
        </Tooltip>
      )}
    </>
  );
}

/**
 * The parts list itself: what the model is made of, and which parts are on
 * screen. Visibility is viewport state rather than a document edit, so this
 * is the one panel View mode can offer without contradicting its read-only
 * promise — there is no history, no parameters and no reordering here.
 */
export function PartsList({
  bodies,
  hiddenBodyIds,
  selectedBodyIds,
  onSelectBody,
  onToggleVisibility,
  onIsolate,
  onShowAll,
  configuration = null
}: Omit<PartsProps, 'open' | 'onOpenChange'>) {
  const { mode, onClose } = useContext(PartsListModeContext);
  const pair = useContext(PartsListIdContext);
  const hiddenCount = bodies.filter((body) =>
    hiddenBodyIds.has(body.bodyId)
  ).length;
  return (
    <aside
      id={pair?.id}
      className="view-mode-rail"
      aria-label="Parts"
      data-viewport-wheel-ignore=""
    >
      <header className="model-panel-header view-mode-rail-head">
        <Layers3 className="model-panel-icon" size={13} aria-hidden="true" />
        <h2 className="model-panel-title">
          <span className="model-panel-name">Parts</span>{' '}
          <span className="model-panel-count">{bodies.length}</span>
        </h2>
        {onClose && (
          <button
            type="button"
            className="model-panel-action"
            aria-label="Close parts"
            onClick={() => {
              onClose();
              requestAnimationFrame(() =>
                pair?.button.current?.focus({ preventScroll: true })
              );
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </header>
      {configuration && configuration.rows.length > 0 && (
        <label className="view-mode-rail-configuration">
          <span>Configuration</span>
          <select
            value={configuration.shownRowId ?? ''}
            onChange={(event) =>
              configuration.onShow(event.target.value || null)
            }
          >
            <option value="">{`Active (${
              configuration.rows.find(
                (row) => row.id === configuration.activeRowId
              )?.name ?? 'none'
            })`}</option>
            {configuration.rows
              .filter((row) => row.id !== configuration.activeRowId)
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
          </select>
          {configuration.error ? (
            <span role="alert">{configuration.error}</span>
          ) : configuration.building ? (
            <span role="status">Building…</span>
          ) : null}
        </label>
      )}
      <div className="view-mode-rail-list" role="list">
        {bodies.length === 0 && (
          <p className="view-mode-rail-empty">
            This project has no bodies yet.
          </p>
        )}
        {bodies.map((body) => {
          const hidden = hiddenBodyIds.has(body.bodyId);
          const selected = selectedBodyIds.includes(body.bodyId);
          return (
            <div
              key={body.bodyId}
              className={`view-mode-rail-row${selected ? ' selected' : ''}${
                hidden ? ' hidden-body' : ''
              }`}
              role="listitem"
            >
              <button
                type="button"
                className="view-mode-rail-name"
                aria-pressed={selected}
                title={`${body.name} — click to select, ⇧click to add`}
                onClick={(event) =>
                  onSelectBody(
                    body.bodyId,
                    event.shiftKey || event.metaKey || event.ctrlKey
                  )
                }
              >
                <span
                  className="view-mode-rail-swatch"
                  style={{ background: body.color }}
                  aria-hidden="true"
                />
                <span className="view-mode-rail-label">{body.name}</span>
              </button>
              <span className="view-mode-rail-actions">
                <button
                  type="button"
                  className="view-mode-rail-action"
                  title={`Show only ${body.name}`}
                  aria-label={`Show only ${body.name}`}
                  onClick={() => onIsolate(body.bodyId)}
                >
                  <Scan size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`view-mode-rail-action${hidden ? ' is-hidden' : ''}`}
                  title={hidden ? `Show ${body.name}` : `Hide ${body.name}`}
                  aria-label={
                    hidden ? `Show ${body.name}` : `Hide ${body.name}`
                  }
                  aria-pressed={hidden}
                  onClick={() => onToggleVisibility(body.bodyId)}
                >
                  {hidden ? (
                    <EyeOff size={12} aria-hidden="true" />
                  ) : (
                    <Eye size={12} aria-hidden="true" />
                  )}
                </button>
              </span>
            </div>
          );
        })}
      </div>
      <footer className="view-mode-rail-foot">
        {hiddenCount > 0 ? (
          <button type="button" onClick={onShowAll}>
            Show all ({hiddenCount} hidden)
          </button>
        ) : (
          <span>{PARTS_LIST_FOOTNOTE[mode]}</span>
        )}
      </footer>
    </aside>
  );
}

/**
 * View mode's left side: the same thin icon rail as Build, sketching and
 * Tweak, holding the Parts button (and Show all while parts are hidden),
 * with the parts list as a flyout beside it. Closing the list is what
 * leaves a single-body model with the bare viewport it deserves. Tweak
 * puts the same button on its own rail instead (TweakPanel's `parts`).
 */
export function ViewModeRail({
  onMakeCopy,
  ...props
}: PartsProps & {
  /**
   * An encrypted share link's visitor in View (slice 5-11), where Tweak's
   * rail and its Make a copy are not shown: a view-only link pins the
   * workspace here.
   */
  onMakeCopy?: () => void;
}) {
  const { open, onOpenChange } = props;
  return (
    <PartsListIdProvider>
      <div className="view-rail" role="toolbar" aria-label="Parts tools">
        <PartsRailButtons {...props} />
        {onMakeCopy && (
          <>
            <span className="tweak-rail-divider" aria-hidden="true" />
            <Tooltip
              label="Make a copy"
              description="Copy it into your own project to edit in Build"
            >
              <button
                type="button"
                aria-label="Make a copy"
                onClick={onMakeCopy}
              >
                <Copy size={16} aria-hidden="true" />
              </button>
            </Tooltip>
          </>
        )}
        <div className="view-flyouts" data-rail-flyouts="">
          {open && (
            <PartsListModeProvider
              mode="view"
              onClose={() => onOpenChange(false)}
            >
              <PartsList {...props} />
            </PartsListModeProvider>
          )}
        </div>
      </div>
    </PartsListIdProvider>
  );
}
