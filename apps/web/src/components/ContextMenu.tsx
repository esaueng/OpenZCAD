import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { useMenuKeyboard } from '../lib/useMenuKeyboard';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  /** A second line under the label, e.g. why a disabled action is unavailable. */
  detail?: string;
  danger?: boolean;
  /** Renders a separator line above this item. */
  section?: boolean;
  /** Opens another menu (Select other's list): marked ▸ and announced so. */
  submenu?: boolean;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
  /**
   * What the actions apply to, named above them. A right-click on the
   * model picks whatever is under the pointer, which may not be what the
   * eye had settled on, so the menu says which body and face it took
   * before offering to act on it.
   */
  heading?: string;
}

interface ContextMenuProps {
  menu: ContextMenuState;
  /** Fading out after it closed: still drawn, but deaf to input. */
  closing?: boolean;
  onSelect(itemId: string): void;
  onClose(): void;
}

/**
 * Positioned right-click menu; closes on outside pointer, Esc, or selection.
 * The sidebar's rows and the viewport share it, so an action is found the
 * same way wherever it was summoned from.
 */
export function ContextMenu({
  menu,
  closing = false,
  onSelect,
  onClose
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const headingId = useId();
  const [position, setPosition] = useState({ x: menu.x, y: menu.y });
  useMenuKeyboard(ref);
  const hasIcons = menu.items.some((item) => Boolean(item.icon));

  // Keep the menu inside the window, and inside it again when the window
  // changes: an open menu used to stay where it opened, wholly outside a
  // window narrowed under it, until it was dismissed and reopened.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const place = () => {
      const rect = element.getBoundingClientRect();
      setPosition({
        x: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
        y: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8))
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [menu]);

  useEffect(() => {
    if (closing) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onClose();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closing, onClose]);

  return (
    <div
      ref={ref}
      className={`context-menu oz-popover oz-menu${closing ? ' closing' : ''}`}
      role="menu"
      // The heading is the only statement of which body or face the generic
      // actions will touch, so it names the menu rather than being decoration.
      aria-labelledby={menu.heading ? headingId : undefined}
      // A menu with no heading still needs a name to be announced by.
      aria-label={menu.heading ? undefined : 'Actions'}
      tabIndex={-1}
      style={{ left: position.x, top: position.y }}
    >
      {menu.heading && (
        <div id={headingId} className="context-menu-heading">
          {menu.heading}
        </div>
      )}
      {menu.items.map((item) => (
        <div
          key={item.id}
          className={item.section ? 'context-menu-section' : undefined}
        >
          <button
            type="button"
            role="menuitem"
            className={`context-menu-item ${item.danger ? 'danger' : ''}`}
            disabled={item.disabled}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            onClick={() => {
              onSelect(item.id);
              onClose();
            }}
          >
            {/* An item without an icon keeps its place where others have
                one, so every label starts on the one line. */}
            {hasIcons && <span className="context-menu-icon">{item.icon}</span>}
            <span className="context-menu-label">
              {item.label}
              {item.detail && (
                <span className="context-menu-detail">{item.detail}</span>
              )}
            </span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
            {item.submenu && (
              <span className="context-menu-submenu" aria-hidden="true">
                ▸
              </span>
            )}
          </button>
        </div>
      ))}
    </div>
  );
}
