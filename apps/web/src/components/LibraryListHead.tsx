import { ArrowDown, ArrowUp } from 'lucide-react';

export type LibraryListSort = 'custom' | 'edited' | 'name' | 'size';

/**
 * The list view's column headings. Name, Edited and Size also set the
 * shelf's order, which the toolbar's select offers too: they are a pointer's
 * shortcut to it, so the row stays out of the tab order and unspoken.
 */
export function LibraryListHead({
  sort,
  onSort,
  trashed = false,
  disabled = false
}: {
  sort: LibraryListSort;
  onSort?(sort: LibraryListSort): void;
  /** Trash dates its projects by when they were deleted. */
  trashed?: boolean;
  disabled?: boolean;
}) {
  const heading = (key: LibraryListSort, label: string, className?: string) => {
    const active = Boolean(onSort) && sort === key;
    const Arrow = key === 'name' ? ArrowUp : ArrowDown;
    return (
      <span className={className}>
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || !onSort}
          className={`start-list-head-sort${active ? ' is-active' : ''}`}
          title={`Sort by ${label.toLowerCase()}`}
          // Hidden from assistive technology, so it takes no focus either.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSort?.(key)}
        >
          {label}
          {active && <Arrow size={12} aria-hidden="true" />}
        </button>
      </span>
    );
  };
  return (
    <div className="start-list-head" aria-hidden="true">
      {heading('name', 'Name')}
      <span className="start-list-head-status">Status</span>
      {heading('edited', trashed ? 'Deleted' : 'Edited')}
      {heading('size', 'Size', 'start-list-head-size')}
      <span>Saves</span>
    </div>
  );
}
