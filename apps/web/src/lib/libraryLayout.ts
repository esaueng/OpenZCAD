/** Counts reserve the last library's shape; no names, IDs or documents. */
export interface LibraryLayout {
  all: number;
  pinned: number;
  attention: number;
  local: number;
  /** Shared either way; absent in a layout saved before the Shared tab. */
  shared?: number;
  /** Tile positions needing a recovery-copy footer, in grouped order. */
  footers: number[];
  /** Physical tiles after folder grouping and filtering, rather than project counts. */
  groups?: Array<{ label: 'Pinned' | 'Others' | null; count: number }>;
  /** Tiles the shelf holds before a filter or a search, which size its cards;
   * absent in a layout saved before Dec 2026. */
  tiles?: number;
  /** Projects on the Projects shelf, whichever shelf or folder was shown;
   * absent in a layout saved before 2027. */
  active?: number;
}

const STORAGE_KEY = 'openzcad.library.layout.v1';
/** Whether the library was empty when last read. Kept past the tab: it is
 * what a new tab's first frame is drawn from. */
export const LIBRARY_EMPTY_STORAGE_KEY = 'openzcad.library.empty.v1';
const isCount = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 5000;

function isGroup(value: unknown): value is {
  label: 'Pinned' | 'Others' | 'Projects' | null;
  count: number;
} {
  if (!value || typeof value !== 'object') return false;
  const group = value as Record<string, unknown>;
  return (
    (group.label === null ||
      group.label === 'Pinned' ||
      group.label === 'Others' ||
      // The unpinned group's label before Nov 2026, from a tab opened then.
      group.label === 'Projects') &&
    isCount(group.count)
  );
}

export function readLibraryLayout(): LibraryLayout | null {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(STORAGE_KEY) ?? 'null'
    );
    if (!value || typeof value !== 'object') return null;
    const {
      all,
      pinned,
      attention,
      local,
      shared,
      footers,
      groups,
      tiles,
      active
    } = value as Record<string, unknown>;
    const validGroups =
      Array.isArray(groups) && groups.length <= 2 && groups.every(isGroup);
    const tileCount = validGroups
      ? groups.reduce((count, group) => count + group.count, 0)
      : all;
    if (
      !isCount(all) ||
      !isCount(pinned) ||
      !isCount(attention) ||
      !isCount(local) ||
      pinned > all ||
      attention > all ||
      local > all ||
      !Array.isArray(footers) ||
      !isCount(tileCount) ||
      footers.length > tileCount ||
      !footers.every((index: unknown) => isCount(index) && index < tileCount)
    )
      return null;
    return {
      all,
      pinned,
      attention,
      local,
      ...(isCount(shared) && shared <= all ? { shared } : {}),
      footers: footers as number[],
      ...(isCount(tiles) ? { tiles } : {}),
      ...(isCount(active) ? { active } : {}),
      ...(validGroups
        ? {
            groups: groups.map((group) => ({
              label: group.label === 'Projects' ? 'Others' : group.label,
              count: group.count
            }))
          }
        : {})
    };
  } catch {
    return null;
  }
}

export function saveLibraryLayout(layout: LibraryLayout) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage is optional. First visits use the ordinary placeholder layout.
  }
}

export function saveLibraryEmpty(empty: boolean) {
  try {
    localStorage.setItem(LIBRARY_EMPTY_STORAGE_KEY, empty ? '1' : '0');
  } catch {
    // As above.
  }
}

/** What the last read found; null when nothing has been read here yet. */
export function readLibraryEmpty(): boolean | null {
  try {
    const value = localStorage.getItem(LIBRARY_EMPTY_STORAGE_KEY);
    return value === '1' ? true : value === '0' ? false : null;
  } catch {
    return null;
  }
}
