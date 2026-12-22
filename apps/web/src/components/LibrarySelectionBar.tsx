import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Folder,
  FolderMinus,
  FolderPlus,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import type { ProjectStatus } from '@openzcad/shared';
import type { LibraryFolder } from '../lib/libraryFolders';

const SELECTION_BAR_HEIGHT_PROPERTY = '--start-selection-bar-h';

/**
 * What can be done to every selected project at once, floating over the shelf
 * while anything is selected. The actions follow the shelf: projects can be
 * filed, pinned, archived or trashed; archived ones restored or trashed;
 * trashed ones restored or destroyed.
 */
export function LibrarySelectionBar({
  count,
  total,
  shelf,
  busy,
  folders,
  inFolderId,
  allPinned,
  moveMenuOpen,
  moveMenuInSheet = false,
  onMoveMenuOpenChange,
  onSelectAll,
  onClear,
  onMoveToFolder,
  onNewFolder,
  onRemoveFromFolder,
  onPin,
  onMoveToShelf,
  onDeleteForever
}: {
  count: number;
  /** Projects on screen, for "Select all". */
  total: number;
  shelf: ProjectStatus;
  busy: boolean;
  folders: readonly LibraryFolder[];
  /** The folder being shown, whose projects can be taken back out. */
  inFolderId: string | null;
  allPinned: boolean;
  moveMenuOpen: boolean;
  /** A phone lists the folders in its action sheet (CompactLibrary) instead. */
  moveMenuInSheet?: boolean;
  onMoveMenuOpenChange(open: boolean): void;
  onSelectAll(): void;
  onClear(): void;
  onMoveToFolder(folderId: string): void;
  onNewFolder(): void;
  onRemoveFromFolder(): void;
  onPin(pinned: boolean): void;
  onMoveToShelf(status: ProjectStatus): void;
  onDeleteForever(): void;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // The library's notices stand on the bar (start-screen.css). On the root,
  // since they are the page's siblings; measured, since the bar wraps.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const root = globalThis.document.documentElement;
    if (!bar) return;
    const measure = () =>
      root.style.setProperty(
        SELECTION_BAR_HEIGHT_PROPERTY,
        `${Math.ceil(bar.getBoundingClientRect().height)}px`
      );
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(SELECTION_BAR_HEIGHT_PROPERTY);
    };
  }, []);

  // The menu takes focus as it opens, however it was opened (its own button,
  // or a card's "Move to folder…"): its items are not tab stops.
  useEffect(() => {
    if (moveMenuOpen) {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [moveMenuOpen]);

  useEffect(() => {
    if (!moveMenuOpen || moveMenuInSheet) return;
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.start-selection-move')
      ) {
        return;
      }
      onMoveMenuOpenChange(false);
    };
    globalThis.document.addEventListener('pointerdown', dismiss, true);
    return () =>
      globalThis.document.removeEventListener('pointerdown', dismiss, true);
  }, [moveMenuOpen, moveMenuInSheet, onMoveMenuOpenChange]);

  const plural = count === 1 ? 'project' : 'projects';
  const targets = folders.filter((folder) => folder.id !== inFolderId);
  return (
    <div
      ref={barRef}
      className="start-selection-bar"
      role="toolbar"
      aria-label={`${count} ${plural} selected`}
    >
      <span className="start-selection-count" aria-live="polite">
        {count} selected
      </span>
      {count < total && (
        <button
          type="button"
          className="start-selection-link"
          onClick={onSelectAll}
        >
          Select all {total}
        </button>
      )}
      <span className="start-selection-divider" aria-hidden="true" />
      {shelf === 'active' && (
        <>
          <div className="start-selection-move">
            <button
              type="button"
              className="start-selection-action"
              aria-haspopup="menu"
              aria-expanded={moveMenuOpen}
              disabled={busy}
              onClick={(event) => {
                // Where the sheet hands focus back to: Safari focuses no
                // tapped button.
                if (moveMenuInSheet)
                  event.currentTarget.focus({ preventScroll: true });
                onMoveMenuOpenChange(!moveMenuOpen);
              }}
            >
              <Folder size={13} aria-hidden="true" />
              Move to
              <ChevronDown size={12} aria-hidden="true" />
            </button>
            {moveMenuOpen && !moveMenuInSheet && (
              <div
                ref={menuRef}
                className="start-tile-menu oz-popover oz-menu start-selection-menu"
                role="menu"
                aria-label="Move to folder"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    onMoveMenuOpenChange(false);
                    return;
                  }
                  const items = Array.from(
                    event.currentTarget.querySelectorAll<HTMLElement>(
                      '[role="menuitem"]'
                    )
                  );
                  const at = items.indexOf(
                    globalThis.document.activeElement as HTMLElement
                  );
                  const next =
                    event.key === 'ArrowDown'
                      ? (at + 1) % items.length
                      : event.key === 'ArrowUp'
                        ? (at <= 0 ? items.length : at) - 1
                        : -1;
                  if (next >= 0) {
                    event.preventDefault();
                    items[next]?.focus();
                  }
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={onNewFolder}
                >
                  <FolderPlus size={13} aria-hidden="true" />
                  {/* Unlike a folder that kept the name "New folder". */}
                  New folder…
                </button>
                {targets.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    title={folder.name}
                    onClick={() => onMoveToFolder(folder.id)}
                  >
                    <Folder size={13} aria-hidden="true" />
                    <span className="start-selection-menu-name">
                      {folder.name}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {inFolderId && (
            <button
              type="button"
              className="start-selection-action"
              disabled={busy}
              onClick={onRemoveFromFolder}
            >
              <FolderMinus size={13} aria-hidden="true" />
              Take out
            </button>
          )}
          <button
            type="button"
            className="start-selection-action"
            disabled={busy}
            onClick={() => onPin(!allPinned)}
          >
            {allPinned ? (
              <PinOff size={13} aria-hidden="true" />
            ) : (
              <Pin size={13} aria-hidden="true" />
            )}
            {allPinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            className="start-selection-action"
            disabled={busy}
            onClick={() => onMoveToShelf('archived')}
          >
            <Archive size={13} aria-hidden="true" />
            Archive
          </button>
        </>
      )}
      {shelf !== 'active' && (
        <button
          type="button"
          className="start-selection-action"
          disabled={busy}
          onClick={() => onMoveToShelf('active')}
        >
          {shelf === 'deleted' ? (
            <RotateCcw size={13} aria-hidden="true" />
          ) : (
            <ArchiveRestore size={13} aria-hidden="true" />
          )}
          {shelf === 'deleted' ? 'Restore' : 'Move to projects'}
        </button>
      )}
      {shelf === 'deleted' ? (
        <button
          type="button"
          className="start-selection-action is-destructive"
          disabled={busy}
          onClick={onDeleteForever}
        >
          <Trash2 size={13} aria-hidden="true" />
          Delete forever
        </button>
      ) : (
        <button
          type="button"
          className="start-selection-action is-destructive"
          disabled={busy}
          aria-label="Move to trash"
          onClick={() => onMoveToShelf('deleted')}
        >
          <Trash2 size={13} aria-hidden="true" />
          {/* A phone's equal columns have room for the one word. */}
          {moveMenuInSheet ? 'Trash' : 'Move to trash'}
        </button>
      )}
      <button
        type="button"
        className="start-selection-clear"
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={onClear}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
