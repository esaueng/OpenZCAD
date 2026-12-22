import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { placeTileMenu } from '../lib/tileMenuPlacement';

/** One thing a library tile's menu does. */
export interface LibraryMenuItem {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Starts a group: a hairline above it. */
  section?: boolean;
  run(): void;
}

/**
 * A library tile's actions, for a project or a folder: what its ⋯ opens, and
 * a right-click on the tile. The compact library shows the same items as an
 * action sheet (CompactLibrary).
 */
export function LibraryTileMenu({
  label,
  items,
  point,
  onPlaced,
  onClose
}: {
  label: string;
  items: readonly LibraryMenuItem[];
  /** Where a right-click opened it; from the ⋯ button otherwise. */
  point?: { x: number; y: number } | null;
  /** Standing where it stays: the moment for focus to enter it. */
  onPlaced?(): void;
  /** Puts it away with focus back on the tile's ⋯. */
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const placed = useRef(onPlaced);
  placed.current = onPlaced;

  // Clear of its opener and inside what the shelf shows, including after a
  // resize or a scroll, before focus moves into an item.
  useLayoutEffect(() => {
    const menu = ref.current;
    const tile = menu?.closest<HTMLElement>('.start-tile');
    const opener = tile?.querySelector('.start-tile-menu-button');
    const screen = menu?.closest<HTMLElement>('.start-screen');
    if (!menu || !tile || !opener || !screen) return;
    const body = menu.closest<HTMLElement>('.start-body');
    const place = () => {
      // In one column the page scrolls rather than the shelf, which then
      // clips nothing.
      const clip =
        body && getComputedStyle(body).overflowY !== 'visible' ? body : screen;
      const box = clip.getBoundingClientRect();
      const bounds = {
        left: Math.max(8, box.left + 4),
        top: Math.max(8, box.top + 4),
        right: Math.min(window.innerWidth - 8, box.right - 4),
        bottom: Math.min(window.innerHeight - 8, box.bottom - 4)
      };
      menu.style.maxHeight = `${Math.max(0, bounds.bottom - bounds.top)}px`;
      const at = placeTileMenu({
        width: menu.offsetWidth,
        height: menu.offsetHeight,
        opener: opener.getBoundingClientRect(),
        bounds,
        point: point ?? null
      });
      const origin = tile.getBoundingClientRect();
      menu.style.left = `${at.left - origin.left - tile.clientLeft}px`;
      menu.style.top = `${at.top - origin.top - tile.clientTop}px`;
    };
    place();
    placed.current?.();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(menu);
    if (body) observer?.observe(body);
    window.addEventListener('resize', place);
    screen.addEventListener('scroll', place, { capture: true, passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      screen.removeEventListener('scroll', place, { capture: true });
    };
  }, [point]);

  return (
    <div
      ref={ref}
      className="start-tile-menu oz-popover oz-menu"
      role="menu"
      aria-label={label}
      // The second press of a double-click on ⋯ is not a choice, wherever
      // the menu came to stand.
      onClickCapture={(event) => {
        if (event.detail > 1) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          // The items are not tab stops: Tab leaves the menu from its
          // opener, onward to the next control or back to the opener.
          onClose();
          if (event.shiftKey) event.preventDefault();
          return;
        }
        const choices = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not(:disabled)'
          )
        );
        const at = choices.indexOf(
          globalThis.document.activeElement as HTMLElement
        );
        const next =
          event.key === 'ArrowDown'
            ? (at + 1) % choices.length
            : event.key === 'ArrowUp'
              ? (at <= 0 ? choices.length : at) - 1
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? choices.length - 1
                  : -1;
        if (next < 0) return;
        event.preventDefault();
        choices[next]?.focus();
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={
            [
              item.danger ? 'is-destructive' : '',
              item.section ? 'is-section' : ''
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
          disabled={item.disabled}
          onClick={item.run}
        >
          {item.icon}
          <span className="start-tile-menu-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}
