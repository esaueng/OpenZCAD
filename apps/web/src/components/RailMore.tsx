import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import { Check, Ellipsis } from 'lucide-react';
import {
  focusRailMore,
  isFlatRail,
  isViewSetting,
  useRailMore,
  type RailRow
} from '../hooks/useRailMore';
import { platformShortcutLabel } from '../lib/platformShortcut';
import { isWorkspaceShortcutKey } from './DisplayModeMenu';
import { Tooltip } from './Tooltip';

/**
 * What Build's instrument rail and the View, Tweak and Assemble bar put
 * behind "More view tools" when the window is too short for all of them, the
 * least used first. Undo and Redo always stay, and a tool that is on goes only
 * where nothing else makes the room (useRailMore).
 */
export const VIEW_TOOL_ORDER = [
  'orbit',
  'projection',
  'free-values',
  'panel-layout',
  'views',
  'grid',
  'display',
  'section',
  'measure',
  'multi-select',
  'diagnostics',
  'fit',
  'revisions',
  'parameters',
  'history',
  'bodies'
] as const;

/** The sketch tools a short rail puts away, the least used first. */
export const SKETCH_TOOL_ORDER = [
  'diagnostics',
  'text',
  'project',
  'solve',
  'curve',
  'chamfer',
  'extrude',
  'construction',
  'fillet',
  'palette',
  'arc',
  'circle',
  'shape',
  'line',
  'select'
] as const;

/** The relations a short sketch rail puts away, the least used first. */
export const RELATION_ORDER = [
  'point-relations',
  'angle',
  'radius',
  'concentric',
  'midpoint',
  'tangent',
  'parallel',
  'equal',
  'perpendicular',
  'vertical',
  'horizontal',
  'distance',
  'coincident'
] as const;

/**
 * The annotation tools Draw's rail puts away, the least used first. Select
 * always stays: it is the way out of every other tool.
 */
export const DRAW_TOOL_ORDER = [
  'image',
  'three-point-angle',
  'arc-angle',
  'intersection-mark',
  'circle-centerline',
  'auxiliary-view',
  'feature-control-frame',
  'datum-feature',
  'chamfer',
  'parts-list',
  'detail-view',
  'balloon',
  'centerline',
  'distance',
  'angle',
  'aligned',
  'section-view',
  'center-mark',
  'radius',
  'note',
  'diameter',
  'vertical',
  'horizontal'
] as const;

/** What Tweak's rail puts away: its lists' two buttons always stay. */
export const TWEAK_TOOL_ORDER = ['copy', 'export-mesh', 'export-step'] as const;

/** A copy of the icon the rail's own button draws. */
function RowIcon({ button }: { button: HTMLButtonElement }) {
  const host = useCallback(
    (element: HTMLSpanElement | null) => {
      const icon = button.querySelector('svg')?.cloneNode(true);
      element?.replaceChildren(...(icon ? [icon] : []));
    },
    [button]
  );
  return <span className="rail-more-icon" ref={host} aria-hidden="true" />;
}

/**
 * The buttons a rail has put away, by name. Each row answers to the button's
 * own accessible name and presses that button, so a tool is called the same
 * and does the same whether it stands on the rail or here.
 */
export function RailOverflowRows({
  rows,
  onChoose
}: {
  rows: readonly RailRow[];
  onChoose(row: RailRow): void;
}) {
  return rows.map((row) => (
    <button
      key={row.tool}
      type="button"
      className="rail-more-row"
      data-rail-row={row.tool}
      aria-label={row.name}
      aria-pressed={row.pressed ?? undefined}
      aria-disabled={row.disabled || undefined}
      // Why it is off, where the rail's button says so.
      title={(row.disabled && row.button.title) || undefined}
      onClick={() => {
        if (!row.disabled) onChoose(row);
      }}
    >
      <RowIcon button={row.button} />
      <span className="rail-more-label">{row.label}</span>
      {row.now && <span className="rail-more-now">{row.now}</span>}
      {row.shortcut && (
        <kbd aria-hidden="true">{platformShortcutLabel(row.shortcut)}</kbd>
      )}
      {row.pressed && <Check size={14} aria-hidden="true" />}
    </button>
  ));
}

/**
 * Presses a row's button. What it opened stands beside that button, which is
 * back on the rail for as long as it is on or open; the keyboard goes there,
 * or to `more` when the press left the button put away.
 */
export function pressRailRow(row: RailRow, more: HTMLButtonElement | null) {
  row.press();
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (row.button.checkVisibility?.() ? row.button : more)?.focus({
      preventScroll: true
    });
  });
}

/**
 * The "…" of a rail too short for its tools, and the menu that names the
 * rest. It is not drawn while everything fits. The menu stands beside the
 * rail, level with its button and inside the stage; where one column of
 * names is taller than that, it takes two.
 */
export function RailMore({
  rail,
  order,
  label,
  className
}: {
  /** The rail this stands in. */
  rail: string;
  /** What to put away first (see {@link VIEW_TOOL_ORDER}). */
  order: readonly string[];
  /** The button's name, and the menu's. */
  label: string;
  /** The rail's own button class, where it has one. */
  className?: string;
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const roomRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [asked, setAsked] = useState(false);
  const rows = useRailMore(moreRef, roomRef, { rail, order });
  const open = asked && rows.length > 0;
  // A rail that came to fit forgets that its menu was open.
  if (asked && rows.length === 0) setAsked(false);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const more = moreRef.current;
    if (!open || !menu || !more) return;
    const place = () => {
      placeMenu(menu, more);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, rows]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (
        menuRef.current?.contains(target) ||
        moreRef.current?.contains(target)
      )
        return;
      setAsked(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setAsked(false);
        if (moreRef.current) focusRailMore(moreRef.current);
        return;
      }
      // A shortcut goes on to its tool; the menu steps aside (I54), and the
      // keyboard does not go with it.
      if (isWorkspaceShortcutKey(event)) {
        setAsked(false);
        if (
          moreRef.current &&
          menuRef.current?.contains(document.activeElement)
        )
          focusRailMore(moreRef.current);
      }
    }
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <>
      <span className="rail-room" ref={roomRef} aria-hidden="true" />
      <Tooltip
        label={label}
        description={rows.map((row) => row.label).join(', ')}
        multiline
      >
        <button
          type="button"
          ref={moreRef}
          className={`rail-more-toggle${className ? ` ${className}` : ''}${open ? ' open' : ''}`}
          hidden={rows.length === 0}
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          // A tool in use that no rail this short has room to show.
          data-has-on={
            rows.some((row) => row.pressed && !isViewSetting(row.tool)) ||
            undefined
          }
          onClick={() => setAsked(!open)}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      </Tooltip>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="rail-more-menu oz-popover"
          role="group"
          aria-label={label}
          data-rail-flyout=""
        >
          <RailOverflowRows
            rows={rows}
            onChoose={(row) => {
              setAsked(false);
              pressRailRow(row, moreRef.current);
            }}
          />
        </div>
      )}
    </>
  );
}

/**
 * Beside the rail, level with its button, and inside the stage; over a rail
 * that lies flat, or under it where that leaves more room. The menu is
 * `position: fixed`, which a rail's transform makes relative to the rail, so
 * it is measured where the stylesheet puts it and moved by the difference.
 */
function placeMenu(menu: HTMLElement, more: HTMLElement) {
  const gap = 8;
  const top =
    (document.querySelector('.app-shell > .topbar')?.getBoundingClientRect()
      .bottom ?? 0) + gap;
  const anchor = more.getBoundingClientRect();
  const rail = more.closest('[data-rail-fitted]');
  const flat = rail !== null && isFlatRail(rail);
  const above = anchor.top - gap - top;
  const under = window.innerHeight - gap - (anchor.bottom + gap);
  const room = flat ? Math.max(above, under) : window.innerHeight - gap - top;
  menu.style.left = '0';
  menu.style.top = '0';
  menu.style.maxHeight = `${room}px`;
  delete menu.dataset.wide;
  const onLeft = anchor.left + anchor.width / 2 < window.innerWidth / 2;
  menu.style.maxWidth = `${
    flat
      ? window.innerWidth - 2 * gap
      : (onLeft ? window.innerWidth - anchor.right : anchor.left) - 2 * gap
  }px`;
  if (menu.scrollHeight > menu.clientHeight + 1) menu.dataset.wide = '';
  const box = menu.getBoundingClientRect();
  const x = flat
    ? anchor.right - box.width
    : onLeft
      ? anchor.right + gap
      : anchor.left - gap - box.width;
  const y = !flat
    ? Math.min(anchor.top, window.innerHeight - gap - box.height)
    : above >= under
      ? anchor.top - gap - box.height
      : anchor.bottom + gap;
  const inside = Math.min(
    Math.max(x, gap),
    window.innerWidth - gap - box.width
  );
  menu.style.left = `${Math.round(inside - box.left)}px`;
  menu.style.top = `${Math.round(Math.max(y, top) - box.top)}px`;
}
