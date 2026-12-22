import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { useMenuKeyboard } from '../../lib/useMenuKeyboard';
import type { ContextMenuState } from '../ContextMenu';

interface CompactActionSheetProps {
  menu: ContextMenuState;
  /** Fading out after it closed: still drawn, but deaf to input. */
  closing?: boolean;
  /** The menu's name, where the heading alone does not say what it is. */
  label?: string;
  /** What the actions apply to, pictured beside the heading. */
  media?: ReactNode;
  /** A second line under the heading. */
  detail?: string;
  /**
   * Closes on the click outside rather than its press. A sheet that leaves
   * in the same frame as the press lets the finger's click fall through to
   * what is behind it (a library tile, which opens a project).
   */
  dismissOnClick?: boolean;
  /** `false` leaves the sheet standing: the item closed or turned it itself. */
  onSelect(itemId: string): unknown;
  onClose(): void;
}

/** The event that puts an open action sheet away (`dismissActionSheet`). */
const DISMISS_EVENT = 'openzcad:dismiss-action-sheet';

/**
 * Puts away the action sheet standing open, as Cancel would: a History
 * row's hold opens its menu, and the same finger moving on drags the row
 * instead, the menu giving way as an iOS context menu does.
 */
export function dismissActionSheet() {
  window.dispatchEvent(new Event(DISMISS_EVENT));
}

/**
 * A context menu as the compact workspace shows one (U12 slice 5): an
 * action sheet over the foot of the screen, opened by a long press on the
 * model or a panel row. The items are the very ones the regular workspace's
 * right-click menu lists (`viewportMenu.ts` and App's menu builders), each a
 * full-width row a finger can hit; the heading names what they act on, and
 * Cancel, a tap outside or Escape puts it away.
 *
 * On an iPad it is a popover at the row or the press it belongs to, as iPadOS
 * draws an action sheet: at the foot of the screen it stood a screen away
 * from the ⋯ that opened it (the settings review).
 */
export default function CompactActionSheet({
  menu,
  closing = false,
  label,
  media,
  detail,
  dismissOnClick = false,
  onSelect,
  onClose
}: CompactActionSheetProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const headingId = useId();
  useMenuKeyboard(ref);
  const hasIcons = menu.items.some((item) => Boolean(item.icon));
  const anchored = menu.x > 0 || menu.y > 0;
  // The frame it opened over holds until it closes.
  const [popover] = useState(
    () => anchored && document.querySelector('.app-shell[data-tablet]') !== null
  );
  const [at, setAt] = useState({ left: menu.x, top: menu.y });
  // Inside the window, as the pointer's menu keeps itself (ContextMenu).
  useLayoutEffect(() => {
    const element = ref.current;
    if (!popover || !element) return;
    const place = () => {
      const { width, height } = element.getBoundingClientRect();
      setAt({
        left: Math.max(8, Math.min(menu.x, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8))
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [menu, popover]);

  useEffect(() => {
    if (closing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener(DISMISS_EVENT, onClose);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener(DISMISS_EVENT, onClose);
    };
  }, [closing, onClose]);

  return (
    <div
      className={`compact-action-sheet-scrim${popover ? ' is-popover' : ''}${
        closing ? ' closing' : ''
      }`}
      inert={closing}
      onPointerDown={(event) => {
        if (!dismissOnClick && event.target === event.currentTarget) onClose();
      }}
      onClick={(event) => {
        if (dismissOnClick && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="compact-action-sheet"
        role="menu"
        aria-labelledby={!label && menu.heading ? headingId : undefined}
        aria-label={label ?? (menu.heading ? undefined : 'Actions')}
        tabIndex={-1}
        style={popover ? at : undefined}
      >
        {menu.heading ? (
          <div
            id={headingId}
            className={`compact-action-sheet-heading${media ? ' has-media' : ''}`}
          >
            {media ? (
              <span className="compact-action-sheet-media" aria-hidden="true">
                {media}
              </span>
            ) : null}
            <span className="compact-action-sheet-title">{menu.heading}</span>
            {detail ? (
              <span className="compact-action-sheet-detail">{detail}</span>
            ) : null}
          </div>
        ) : null}
        <div className="compact-action-sheet-items">
          {menu.items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={`compact-action-sheet-item${
                item.danger ? ' is-danger' : ''
              }${item.section ? ' is-section' : ''}`}
              disabled={item.disabled}
              aria-haspopup={item.submenu ? 'menu' : undefined}
              onClick={() => {
                if (onSelect(item.id) !== false) onClose();
              }}
            >
              {hasIcons ? (
                <span className="compact-action-sheet-icon" aria-hidden="true">
                  {item.icon}
                </span>
              ) : null}
              <span className="compact-action-sheet-label">
                <span>{item.label}</span>
                {item.detail ? (
                  <span className="compact-action-sheet-detail">
                    {item.detail}
                  </span>
                ) : null}
              </span>
            </button>
          ))}
        </div>
        {popover ? null : (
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
        )}
      </div>
    </div>
  );
}
