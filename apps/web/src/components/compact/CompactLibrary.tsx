import {
  Check,
  FolderPlus,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Upload,
  X
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import { TOUCH_HOLD_MS } from '../../hooks/useTileReorder';
import { useMenuKeyboard } from '../../lib/useMenuKeyboard';
import { BrandMark } from '../BrandMark';
import type { LibraryMenuItem } from '../LibraryTileMenu';
import { ProjectImportInput } from '../ProjectImportButton';
import CompactActionSheet from './CompactActionSheet';
import { SwipeActionTaps } from './swipeActionTap';

/** The compact library's shelves: the three stores, and Shared beside them. */
export type CompactShelf = 'active' | 'archived' | 'deleted' | 'shared';

/** One action a swiped row offers; each is also in the tile's ⋯ sheet. */
export interface CompactSwipeAction {
  key: string;
  /** The button's one word. */
  text: string;
  /** Its full accessible name, which says which project. */
  label: string;
  tone?: 'danger';
  disabled?: boolean;
  run(): void;
}

/** A tile's actions, or the folders to move to, as an action sheet. */
export interface LibraryActionSheet {
  /** A new key is a new sheet (a tile's actions turning to its folders). */
  key: string;
  /** The menu's accessible name. */
  label: string;
  heading: string;
  detail?: string;
  media?: ReactNode;
  /** Each closes the sheet itself, or turns it to another. */
  items: readonly LibraryMenuItem[];
  onClose(): void;
}

/** The library's orders, as the regular toolbar's select offers them. */
export type CompactLibrarySort = 'custom' | 'edited' | 'name' | 'size';

const SORTS: readonly { sort: CompactLibrarySort; label: string }[] = [
  { sort: 'custom', label: 'Custom order' },
  { sort: 'edited', label: 'Last edited' },
  { sort: 'name', label: 'Name' },
  { sort: 'size', label: 'Size' }
];

export interface CompactLibraryProps {
  /** The start screen's root, where rows are swiped and held. */
  rootRef: RefObject<HTMLElement | null>;
  /**
   * A new project under the suggested name and the default units: a phone
   * asks for neither up front, and both are changed later in the project
   * sheet.
   */
  onCreate(): void;
  canCreate: boolean;
  /** New project is the page's primary; else it rests as a secondary. */
  createLeads: boolean;
  sort: CompactLibrarySort;
  /** False while there is nothing to order (one project or none). */
  sortable: boolean;
  onSort(sort: CompactLibrarySort): void;
  /** Import project in the ⋯ sheet; absent where the app cannot import. */
  onImport?(file: File): void;
  onImportFiles?(files: File[]): void;
  importDisabled?: boolean;
  shelf: CompactShelf;
  /** Each shelf's count; null while the library loads. */
  counts: Record<CompactShelf, number> | null;
  onShelf(shelf: CompactShelf): void;
  query: string;
  onQuery(query: string): void;
  /** "2 of 7", at the end of the field while something is searched for. */
  searchCount?: ReactNode;
  /** New folder in the ⋯ sheet; absent where a folder cannot be made. */
  onNewFolder?(): void;
  layout: 'grid' | 'list';
  onLayout(layout: 'grid' | 'list'): void;
  onOpenSettings(): void;
  /** What a project's row offers when swiped; empty offers nothing. */
  swipeActions(projectId: string): readonly CompactSwipeAction[];
  actionSheet?: LibraryActionSheet | null;
  /** A press held on a row: picks it, as the hover checkbox does. */
  onHold(projectId: string): void;
  /**
   * A card can be dragged onto Archive and Trash (the shelf can be
   * reordered), and the drag's target (`shelf:<status>` over one).
   */
  dropShelves?: boolean;
  dropTarget?: string | null;
}

/** `drop`: takes a card dragged onto it, as the regular shelf tab does. */
const SHELVES: readonly {
  shelf: CompactShelf;
  label: string;
  drop?: true;
}[] = [
  { shelf: 'active', label: 'Projects' },
  { shelf: 'shared', label: 'Shared' },
  { shelf: 'archived', label: 'Archive', drop: true },
  { shelf: 'deleted', label: 'Trash', drop: true }
];

/** How far a finger moves before a press becomes a swipe or a scroll. */
const SLOP_PX = 10;
/**
 * How long a still press is held before it picks the row: the time the same
 * hold lifts the card to drag (useTileReorder), so the two come together.
 */
const HOLD_MS = TOUCH_HOLD_MS;
/** Each revealed action's width, where the card has the room. */
const ACTION_PX = 84;
/** The narrowest an action gets: a finger's target. */
const ACTION_MIN_PX = 44;
/**
 * How much of a slid card stays in view beside its actions, inside its
 * border: what two full ones leave of a grid card on a 390px phone.
 */
const CARD_PEEK_PX = 9;

/**
 * Each action's width on a card this wide. Two full ones are wider than a
 * grid card on a 360px phone, and covered all of it.
 */
function actionWidth(cardPx: number, actions: number): number {
  const fit = Math.floor((cardPx - CARD_PEEK_PX) / actions);
  return Math.max(ACTION_MIN_PX, Math.min(ACTION_PX, fit));
}

/** What a row's own controls keep for themselves. */
const NOT_A_SWIPE =
  '.start-tile-actions, .start-tile-menu, .start-tile-select, .start-tile-footer, .start-tile-copies, input, textarea, select, .compact-swipe-actions';

interface Press {
  pointerId: number;
  tile: HTMLElement;
  projectId: string;
  startX: number;
  startY: number;
  /** The row's offset when the press began: open rows start revealed. */
  base: number;
  mode: 'pending' | 'swipe' | 'scroll';
  hold: number | null;
}

/**
 * Swipe and hold on the library's rows (U12 slice 10). A finger dragged
 * left across a project reveals its shelf actions (Archive and Trash on
 * Projects); a still press held on it picks it for the selection bar.
 * Where the shelf can be reordered, the same hold also lifts the card, and
 * a lifted card dragged off its spot takes the pick back (see heldPick in
 * StartScreen). Touch and pen only: a mouse keeps the regular drag.
 */
function SwipeLayer({
  rootRef,
  swipeActions,
  onHold
}: Pick<CompactLibraryProps, 'rootRef' | 'swipeActions' | 'onHold'>) {
  const [open, setOpen] = useState<{
    tile: HTMLElement;
    projectId: string;
    actionPx: number;
  } | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const actionsRef = useRef(swipeActions);
  actionsRef.current = swipeActions;
  const holdRef = useRef(onHold);
  holdRef.current = onHold;

  const setOffset = useCallback((tile: HTMLElement, px: number | null) => {
    if (px === null) {
      tile.style.removeProperty('--swipe-x');
      tile.classList.remove('is-swiping');
      return;
    }
    tile.style.setProperty('--swipe-x', `${Math.round(px)}px`);
  }, []);

  /** The row's actions on its card as wide as it is now. */
  const measure = useCallback((tile: HTMLElement, projectId: string) => {
    const count = actionsRef.current(projectId).length;
    const actionPx = actionWidth(tile.clientWidth, count);
    return { actionPx, room: count * actionPx };
  }, []);

  const close = useCallback(() => {
    const current = openRef.current;
    if (current) setOffset(current.tile, null);
    setOpen(null);
  }, [setOffset]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let press: Press | null = null;
    // A revealed action runs on its finger's lift, and the clicks a swipe,
    // a hold or such a run end with are not taps (see swipeActionTap).
    const taps = new SwipeActionTaps<{ projectId: string; key: string }>();

    const end = () => {
      if (press?.hold) window.clearTimeout(press.hold);
      press = null;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      taps.press();
      if (event.pointerType === 'mouse') return;
      const target = event.target instanceof Element ? event.target : null;
      const current = openRef.current;
      // A revealed action answers its finger when it lifts, not on the
      // click the browser may make of it: Chromium on Linux and ChromeOS
      // drops the tap that stops a fling, and the swipe's release flings.
      const action = target?.closest<HTMLElement>(
        '.compact-swipe-action[data-action]'
      );
      if (
        current &&
        action &&
        current.tile.contains(action) &&
        taps.pressAction(event, {
          projectId: current.projectId,
          key: action.dataset.action!
        })
      ) {
        return;
      }
      // A press anywhere but on the open row's actions puts it back, and
      // only that: its click opens nothing.
      if (current && !target?.closest('.compact-swipe-actions')) {
        close();
        taps.swallowRowClick();
        if (current.tile.contains(target)) return;
      }
      if (!target || target.closest(NOT_A_SWIPE)) return;
      const tile = target.closest<HTMLElement>(
        '.start-tile-project[data-tile-id]'
      );
      const projectId = tile?.dataset.tileId;
      if (!tile || !projectId) return;
      press = {
        pointerId: event.pointerId,
        tile,
        projectId,
        startX: event.clientX,
        startY: event.clientY,
        base: 0,
        mode: 'pending',
        hold: window.setTimeout(() => {
          if (!press || press.mode !== 'pending') return;
          press.hold = null;
          taps.swallowRowClick();
          holdRef.current(projectId);
          press.mode = 'scroll';
        }, HOLD_MS)
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) return;
      const dx = event.clientX - press.startX;
      const dy = event.clientY - press.startY;
      if (press.mode === 'pending') {
        if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return;
        if (press.hold) {
          window.clearTimeout(press.hold);
          press.hold = null;
        }
        const { room } = measure(press.tile, press.projectId);
        if (Math.abs(dx) > Math.abs(dy) && dx < 0 && room > 0) {
          press.mode = 'swipe';
          press.tile.classList.add('is-swiping');
        } else {
          press.mode = 'scroll';
          return;
        }
      }
      if (press.mode !== 'swipe') return;
      const { room } = measure(press.tile, press.projectId);
      setOffset(
        press.tile,
        Math.max(-room * 1.15, Math.min(0, press.base + dx))
      );
    };

    const onPointerUp = (event: PointerEvent) => {
      const tapped = taps.release(event);
      if (tapped) {
        const { projectId, key } = tapped;
        const action = actionsRef
          .current(projectId)
          .find((entry) => entry.key === key);
        if (openRef.current?.projectId !== projectId) return;
        if (!action || action.disabled) return;
        taps.ran(event);
        close();
        action.run();
        return;
      }
      if (!press || event.pointerId !== press.pointerId) return;
      const { tile, projectId, mode, startX } = press;
      end();
      if (mode !== 'swipe') return;
      taps.swallowRowClick();
      tile.classList.remove('is-swiping');
      const { actionPx, room } = measure(tile, projectId);
      if (event.clientX - startX < -room / 2) {
        setOffset(tile, -room);
        setOpen({ tile, projectId, actionPx });
      } else {
        setOffset(tile, null);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      taps.cancel(event);
      if (!press || event.pointerId !== press.pointerId) return;
      const { tile, mode } = press;
      end();
      if (mode === 'swipe') setOffset(tile, null);
    };

    const onClick = (event: MouseEvent) => {
      // A key's click (Enter on a control, `detail` 0) is no end of a swipe
      // or a hold: it passes, and leaves the swallow for the finger's.
      if (event.detail === 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const onActions = Boolean(target?.closest('.compact-swipe-actions'));
      if (!taps.takeClick(onActions)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    // A held press is this layer's, not the browser's text menu.
    const onContextMenu = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.start-tile-project')) event.preventDefault();
    };

    root.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    root.addEventListener('click', onClick, true);
    root.addEventListener('contextmenu', onContextMenu);
    return () => {
      end();
      taps.dispose();
      root.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      root.removeEventListener('click', onClick, true);
      root.removeEventListener('contextmenu', onContextMenu);
    };
  }, [close, measure, rootRef, setOffset]);

  // An open row whose card changes width (the phone turned on its side and
  // back) fits its actions to it again, and slides as far as they now reach.
  useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') return;
    const { tile, projectId } = open;
    const observer = new ResizeObserver(() => {
      const { actionPx, room } = measure(tile, projectId);
      if (actionPx === open.actionPx) return;
      setOffset(tile, -room);
      setOpen({ tile, projectId, actionPx });
    });
    observer.observe(tile);
    return () => observer.disconnect();
  }, [measure, open, setOffset]);

  // A row that left (archived, moved, filtered away) leaves nothing open;
  // the next press clears what is held.
  if (!open || !open.tile.isConnected) return null;
  const actions = swipeActions(open.projectId);
  return createPortal(
    <div
      className="compact-swipe-actions"
      role="group"
      aria-label="Row actions"
    >
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          className={`compact-swipe-action${
            action.tone === 'danger' ? ' is-danger' : ''
          }`}
          aria-label={action.label}
          data-action={action.key}
          style={{ width: open.actionPx }}
          disabled={action.disabled}
          // A mouse or the keyboard; a finger's lift has already run it.
          onClick={() => {
            close();
            action.run();
          }}
        >
          <span aria-hidden="true">{action.text}</span>
        </button>
      ))}
    </div>,
    open.tile
  );
}

/**
 * The library's ⋯ sheet: how the shelf is drawn and ordered, and Import
 * project. The regular toolbar's layout buttons, order select and the
 * launch card's Import, folded off a phone's first screen into one action
 * sheet at its foot.
 */
function LibraryOptionsSheet({
  layout,
  onLayout,
  sort,
  sortable,
  onSort,
  onNewFolder,
  showImport,
  canImport,
  onImport,
  onClose
}: {
  layout: 'grid' | 'list';
  onLayout(layout: 'grid' | 'list'): void;
  sort: CompactLibrarySort;
  sortable: boolean;
  onSort(sort: CompactLibrarySort): void;
  onNewFolder?(): void;
  showImport: boolean;
  canImport: boolean;
  onImport(): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const viewId = useId();
  const sortId = useId();
  useMenuKeyboard(ref);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const choice = (
    key: string,
    label: string,
    checked: boolean,
    run: () => void,
    icon?: ReactNode
  ) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className="compact-action-sheet-item"
      onClick={() => {
        run();
        onClose();
      }}
    >
      <span className="compact-action-sheet-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="compact-action-sheet-label">
        <span>{label}</span>
      </span>
      {checked ? (
        <Check
          className="compact-library-option-check"
          size={20}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );

  return (
    <div
      className="compact-action-sheet-scrim"
      // On the click, not the press: closing on the press let the press
      // that followed put focus on the page under the scrim, after the
      // sheet had handed it back to ⋯.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="compact-action-sheet"
        role="menu"
        aria-label="Library options"
        tabIndex={-1}
        // Tab leaves the sheet, as it leaves a tile's menu: it closes, and
        // focus goes back to ⋯ rather than on behind the scrim.
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          event.preventDefault();
          onClose();
        }}
      >
        <div
          className="compact-action-sheet-items"
          // The arrows focus without scrolling; a short landscape sheet
          // scrolls its rows, so the focused one is brought into view.
          onFocus={(event) => {
            if (event.target instanceof HTMLElement)
              event.target.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <div role="group" aria-labelledby={viewId}>
            <div id={viewId} className="compact-library-option-caption">
              View
            </div>
            {choice(
              'grid',
              'Grid',
              layout === 'grid',
              () => onLayout('grid'),
              <LayoutGrid />
            )}
            {choice(
              'list',
              'List',
              layout === 'list',
              () => onLayout('list'),
              <List />
            )}
          </div>
          {sortable ? (
            <div role="group" aria-labelledby={sortId}>
              <div id={sortId} className="compact-library-option-caption">
                Sort by
              </div>
              {SORTS.map((entry) =>
                choice(entry.sort, entry.label, sort === entry.sort, () =>
                  onSort(entry.sort)
                )
              )}
            </div>
          ) : null}
          {onNewFolder ? (
            <button
              type="button"
              role="menuitem"
              className="compact-action-sheet-item is-section"
              onClick={() => {
                // Closed first: the new folder's name field takes the focus
                // the sheet hands back.
                onClose();
                onNewFolder();
              }}
            >
              <span className="compact-action-sheet-icon" aria-hidden="true">
                <FolderPlus />
              </span>
              <span className="compact-action-sheet-label">
                <span>New folder</span>
              </span>
            </button>
          ) : null}
          {showImport ? (
            <button
              type="button"
              role="menuitem"
              className={`compact-action-sheet-item${onNewFolder ? '' : ' is-section'}`}
              disabled={!canImport}
              onClick={() => {
                onImport();
                onClose();
              }}
            >
              <span className="compact-action-sheet-icon" aria-hidden="true">
                <Upload />
              </span>
              <span className="compact-action-sheet-label">
                <span>Import project</span>
              </span>
            </button>
          ) : null}
        </div>
        <button
          type="button"
          role="menuitem"
          className="compact-action-sheet-item is-cancel"
          onClick={onClose}
        >
          <span className="compact-action-sheet-label">
            <span>Cancel</span>
          </span>
        </button>
      </div>
    </div>
  );
}

/**
 * The compact library's head (U12 slice 10): the product, New project, the
 * ⋯ sheet (view, order, Import) and Settings, search under them, then the
 * shelves as a segmented control over the grid or list.
 * Loaded only where the compact layout is in force; the rest of the library
 * is the regular start screen's, drawn for a phone by `compact-library.css`.
 *
 * The name and search scroll away with the page; the shelves stay pinned
 * under the status bar, so the place shown can always be changed. A scrim
 * over the status bar keeps the cards from running under the clock.
 */
export default function CompactLibrary({
  rootRef,
  onCreate,
  canCreate,
  createLeads,
  sort,
  sortable,
  onSort,
  onImport,
  onImportFiles,
  importDisabled = false,
  shelf,
  counts,
  onShelf,
  query,
  onQuery,
  searchCount = null,
  onNewFolder,
  layout,
  onLayout,
  onOpenSettings,
  swipeActions,
  actionSheet = null,
  onHold,
  dropShelves = false,
  dropTarget = null
}: CompactLibraryProps) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <div className="compact-library-scrim" aria-hidden="true" />
      <div className="compact-library-head">
        <div className="compact-library-top">
          {/* The product, not the shelf: the segmented shelves under the
              search already say Projects, Shared, Archive or Trash. */}
          <h1 className="compact-library-title">
            <BrandMark compact />
            OpenZCAD
          </h1>
          {/* New project as a phone's nav bar offers it: the name is
              suggested and the units are the default, both changed later in
              the project sheet. */}
          <button
            type="button"
            className={`compact-icon-button compact-library-new${createLeads ? ' is-leading' : ''}`}
            aria-label="New project"
            title="New project"
            disabled={!canCreate}
            onClick={onCreate}
          >
            <Plus size={24} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="compact-icon-button"
            aria-label="Library options"
            aria-haspopup="menu"
            aria-expanded={optionsOpen}
            onClick={(event) => {
              // A tap does not focus a button in Safari, so the sheet would
              // hand focus back to whatever held it before (Search, or the
              // page): it is taken here, where the sheet returns it.
              event.currentTarget.focus({ preventScroll: true });
              setOptionsOpen(true);
            }}
          >
            <MoreHorizontal size={22} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="compact-icon-button"
            aria-label="Open settings"
            onClick={onOpenSettings}
          >
            <Settings size={22} aria-hidden="true" />
          </button>
        </div>
        <label className="compact-library-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={query}
            aria-label="Search projects"
            placeholder="Search"
            enterKeyHint="search"
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.stopPropagation();
                onQuery('');
              }
            }}
          />
          {searchCount ? (
            <span className="compact-library-search-count" role="status">
              {searchCount}
            </span>
          ) : null}
          {query ? (
            <button
              type="button"
              className="compact-library-clear"
              aria-label="Clear search"
              onClick={() => onQuery('')}
            >
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </label>
        {onImport ? (
          <ProjectImportInput
            ref={importInput}
            onImport={onImport}
            {...(onImportFiles && { onImportFiles })}
          />
        ) : null}
        {optionsOpen ? (
          <LibraryOptionsSheet
            layout={layout}
            onLayout={onLayout}
            sort={sort}
            sortable={sortable}
            onSort={onSort}
            {...(onNewFolder && { onNewFolder })}
            canImport={Boolean(onImport) && !importDisabled}
            showImport={Boolean(onImport)}
            // Opened in the row's own click, so the picker counts as the
            // user's gesture (WebKit drops a picker opened later).
            onImport={() => importInput.current?.click()}
            onClose={() => setOptionsOpen(false)}
          />
        ) : null}
        {actionSheet ? (
          <CompactActionSheet
            key={actionSheet.key}
            menu={{
              x: 0,
              y: 0,
              heading: actionSheet.heading,
              items: actionSheet.items.map(({ run: _run, ...item }) => item)
            }}
            label={actionSheet.label}
            {...(actionSheet.detail && { detail: actionSheet.detail })}
            media={actionSheet.media}
            dismissOnClick
            onSelect={(id) => {
              actionSheet.items.find((item) => item.id === id)?.run();
              return false;
            }}
            onClose={actionSheet.onClose}
          />
        ) : null}
        <SwipeLayer
          rootRef={rootRef}
          swipeActions={swipeActions}
          onHold={onHold}
        />
      </div>
      <div className="compact-library-shelves">
        <div
          className="compact-segmented oz-segmented"
          role="group"
          aria-label="Shelves"
        >
          {SHELVES.map((entry) => (
            <button
              key={entry.shelf}
              type="button"
              className={`compact-segment oz-segment${
                dropTarget === `shelf:${entry.shelf}` ? ' is-drop-target' : ''
              }`}
              data-drop-shelf={
                dropShelves && entry.drop ? entry.shelf : undefined
              }
              aria-pressed={shelf === entry.shelf}
              aria-label={entry.label}
              onClick={() => onShelf(entry.shelf)}
            >
              <span className="compact-segment-label" aria-hidden="true">
                {entry.label}
              </span>
              {counts && counts[entry.shelf] > 0 ? (
                <span
                  className="compact-segment-count oz-segment-detail"
                  aria-hidden="true"
                >
                  {counts[entry.shelf]}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
