import { useEffect, useId, useRef, type ReactNode } from 'react';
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
      className={`compact-action-sheet-scrim${closing ? ' closing' : ''}`}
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
              {item.icon ? (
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
