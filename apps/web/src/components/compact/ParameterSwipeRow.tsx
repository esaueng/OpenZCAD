import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { Check, Eye, EyeOff, Pencil, Ruler, Trash2 } from 'lucide-react';
import { isTouchLongPress } from '../../lib/touchLongPress';
import type { ContextMenuItem } from '../ContextMenu';
import type { ParameterMenuAt, ParameterRowFrameProps } from '../ParameterRows';
import CompactActionSheet from './CompactActionSheet';
import {
  isSwipe,
  restOffset,
  swipeOffset,
  swipeRest,
  type SwipeSide
} from './rowGestures';
import { SwipeActionTaps } from './swipeActionTap';

interface SwipeList {
  /** The parameter whose actions stand open: one row at a time. */
  open: string | null;
  setOpen: Dispatch<SetStateAction<string | null>>;
  taps: SwipeActionTaps<string>;
}

const SwipeListContext = createContext<SwipeList | null>(null);

/**
 * The compact Parameters list around its rows (`ParameterSwipeRow`): one
 * row's actions open at a time, and a press elsewhere in the list puts
 * them away, its click going no further, as History's rows do.
 */
export function ParameterSwipeList({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  const [taps] = useState(() => new SwipeActionTaps<string>());
  useEffect(() => () => taps.dispose(), [taps]);
  return (
    <SwipeListContext.Provider value={{ open, setOpen, taps }}>
      <div
        className="compact-panel-list is-parameters"
        onPointerDownCapture={(event) => {
          taps.press();
          const target = event.target instanceof Element ? event.target : null;
          if (open !== null && !target?.closest('.compact-row-actions')) {
            setOpen(null);
            if (target?.closest('.param-swipe')) taps.swallowRowClick();
          }
        }}
        onClickCapture={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          const onActions = Boolean(target?.closest('.compact-row-actions'));
          if (!taps.takeClick(onActions)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </div>
    </SwipeListContext.Provider>
  );
}

interface Gesture {
  pointerId: number;
  x: number;
  y: number;
  base: number;
  swiping: boolean;
}

/** Keeps the pointer's moves on the row while it swipes. */
function capture(event: ReactPointerEvent<HTMLElement>) {
  try {
    event.currentTarget.setPointerCapture(event.pointerId);
  } catch {
    // A pointer the browser no longer tracks: its moves still arrive here.
  }
}

/**
 * A parameter as a touch row (the compact sheet's `ParameterRow.frame`):
 * the name, its field and its type on one line, with Show in Tweak and
 * Delete under a swipe left rather than as two icons on every row. A long
 * press, or a tap on the name, opens the row's menu: Rename, the Tweak
 * toggle and Delete, so every swipe action is reachable without swiping.
 */
export function ParameterSwipeRow({
  actions,
  children
}: ParameterRowFrameProps) {
  const list = useContext(SwipeListContext);
  const gesture = useRef<Gesture | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const [menu, setMenu] = useState<ParameterMenuAt | null>(null);
  /** The second sheet, opened from Type in the first. */
  const [typeMenu, setTypeMenu] = useState<ParameterMenuAt | null>(null);
  const open: SwipeSide | null = list?.open === actions.name ? 'end' : null;
  const counts = {
    start: 0,
    end: (actions.tweak ? 1 : 0) + (actions.remove ? 1 : 0)
  };
  const shown = offset ?? restOffset(open, counts);
  const setOpen = (side: SwipeSide | null) =>
    list?.setOpen(side ? actions.name : null);
  // A row renamed or deleted while open puts its actions away.
  const setListOpen = list?.setOpen;
  const name = actions.name;
  useEffect(
    () => () => setListOpen?.((current) => (current === name ? null : current)),
    [setListOpen, name]
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || counts.end === 0) return;
    gesture.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      base: restOffset(open, counts),
      swiping: false
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = gesture.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.x;
    if (!press.swiping) {
      if (!isSwipe(dx, event.clientY - press.y)) return;
      press.swiping = true;
      // The click this press may end with is not a tap on the row.
      list?.taps.swallowRowClick();
      capture(event);
    }
    setOffset(swipeOffset(press.base, dx, counts));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = gesture.current;
    if (!press || press.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (!press.swiping) return;
    const rest =
      event.type === 'pointercancel'
        ? open
        : swipeRest(swipeOffset(press.base, event.clientX - press.x, counts));
    setOffset(null);
    // Only the end side has actions: a swipe right closes.
    setOpen(rest === 'end' ? 'end' : null);
  };

  const revealed = open === 'end' || (offset ?? 0) !== 0;
  /**
   * A revealed action's handlers: a finger or pen runs it on its lift, a
   * mouse, the keyboard and a screen reader on the click (as History's).
   */
  const tapAction = (key: string, run: () => void) => {
    const id = `${actions.name}:${key}`;
    const runClosed = () => {
      setOpen(null);
      run();
    };
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (open === 'end') list?.taps.pressAction(event, id);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (!list || list.taps.release(event) !== id || open !== 'end') return;
        list.taps.ran(event);
        runClosed();
      },
      // Moved past the slop, the press is a drag, even back where it began.
      onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) =>
        list?.taps.move(event),
      onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) =>
        list?.taps.cancel(event),
      onClick: runClosed
    };
  };

  const type = actions.type?.options.find(
    (option) => option.value === actions.type?.current
  );
  const items: ContextMenuItem[] = [
    ...(actions.rename
      ? [{ id: 'rename', label: 'Rename', icon: <Pencil size={20} /> }]
      : []),
    ...(actions.type
      ? [
          {
            id: 'type',
            label: 'Type',
            // An untyped one says what stands in for its type: "Automatic ·
            // used as a length", "Unitless · any use".
            detail: type
              ? [type.label, type.detail?.toLowerCase()]
                  .filter(Boolean)
                  .join(' · ')
              : actions.type.current,
            icon: <Ruler size={20} />,
            submenu: true
          }
        ]
      : []),
    ...(actions.tweak
      ? [
          {
            id: 'tweak',
            label: actions.tweak.shown ? 'Hide from Tweak' : 'Show in Tweak',
            icon: actions.tweak.shown ? <EyeOff size={20} /> : <Eye size={20} />
          }
        ]
      : []),
    ...(actions.remove
      ? [
          {
            id: 'delete',
            label: 'Delete',
            icon: <Trash2 size={20} />,
            danger: true,
            section: true
          }
        ]
      : [])
  ];
  const openMenu = (at: ParameterMenuAt) => {
    setOpen(null);
    if (items.length > 0) setMenu(at);
  };

  return (
    <div
      className="compact-row param-swipe"
      onContextMenu={(event) => {
        // A finger's hold, or a right click, opens the row's menu; a hold
        // in the field is the field's own (its caret and paste).
        if (event.target instanceof Element && event.target.closest('input'))
          return;
        event.preventDefault();
        gesture.current = null;
        if (isTouchLongPress(event.nativeEvent)) list?.taps.swallowRowClick();
        openMenu(event);
      }}
    >
      {counts.end > 0 ? (
        <div
          className="compact-row-actions is-end"
          aria-hidden={!revealed || undefined}
        >
          {actions.tweak ? (
            <button
              type="button"
              className={`compact-row-action is-tweak${
                actions.tweak.shown ? ' is-on' : ''
              }`}
              aria-label={`Show ${actions.name} in Tweak mode`}
              aria-pressed={actions.tweak.shown}
              tabIndex={open === 'end' ? 0 : -1}
              {...tapAction('tweak', () =>
                actions.tweak?.set(!actions.tweak.shown)
              )}
            >
              {actions.tweak.shown ? (
                <Eye size={20} aria-hidden="true" />
              ) : (
                <EyeOff size={20} aria-hidden="true" />
              )}
              <span className="compact-row-action-label">Tweak</span>
            </button>
          ) : null}
          {actions.remove ? (
            <button
              type="button"
              className="compact-row-action is-delete"
              aria-label={`Delete parameter ${actions.name}`}
              tabIndex={open === 'end' ? 0 : -1}
              {...tapAction('delete', () => actions.remove?.())}
            >
              <Trash2 size={20} aria-hidden="true" />
              <span className="compact-row-action-label">Delete</span>
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        className={`compact-row-face param-swipe-face${
          offset !== null ? ' is-swiping' : ''
        }`}
        style={
          shown !== 0 ? { transform: `translateX(${shown}px)` } : undefined
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        {children(openMenu)}
      </div>
      {menu
        ? // Over the page, not inside the sheet: the sheet moves, and a
          // fixed layer inside a moved one would move with it.
          createPortal(
            <CompactActionSheet
              menu={{
                x: menu.clientX,
                y: menu.clientY,
                heading: actions.label,
                items
              }}
              onSelect={(id) => {
                if (id === 'rename') actions.rename?.();
                if (id === 'type') setTypeMenu(menu);
                if (id === 'tweak') actions.tweak?.set(!actions.tweak.shown);
                if (id === 'delete') actions.remove?.();
              }}
              onClose={() => setMenu(null)}
            />,
            document.body
          )
        : null}
      {typeMenu && actions.type
        ? createPortal(
            <CompactActionSheet
              menu={{
                x: typeMenu.clientX,
                y: typeMenu.clientY,
                heading: `Type of ${actions.label}`,
                items: actions.type.options.map((option) => ({
                  id: option.value,
                  label: option.label,
                  ...(option.detail ? { detail: option.detail } : {}),
                  icon:
                    option.value === actions.type?.current ? (
                      <Check size={20} />
                    ) : (
                      <span />
                    )
                }))
              }}
              onSelect={(id) => {
                if (id !== actions.type?.current) actions.type?.set(id);
              }}
              onClose={() => setTypeMenu(null)}
            />,
            document.body
          )
        : null}
    </div>
  );
}
