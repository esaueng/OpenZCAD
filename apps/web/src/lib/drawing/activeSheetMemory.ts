/**
 * #2104: the drawing sheet last shown for each project, kept on this device
 * so reopening the project (a reload, or coming back from another project)
 * shows the sheet that was being edited rather than the first one. It is
 * presentation, like the remembered camera, so it never enters the project
 * document: choosing a sheet must not mark the project changed. Only the
 * drawing workspace reads it, which keeps it out of the entry chunk.
 */
export const ACTIVE_SHEET_STORAGE_KEY = 'openzcad-drawing-active-sheet:v1';

/** Projects remembered; the least recently shown is forgotten first. */
export const MAX_REMEMBERED_SHEETS = 50;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** `[projectId, sheetId]`, most recently shown first. */
type Entries = [string, string][];

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readEntries(storage: StorageLike | null): Entries {
  try {
    const raw = storage?.getItem(ACTIVE_SHEET_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string'
    );
  } catch {
    return [];
  }
}

/** The sheet id last shown for `projectId` here, if any. */
export function loadActiveSheet(
  projectId: string,
  storage: StorageLike | null = defaultStorage()
): string | null {
  return readEntries(storage).find(([id]) => id === projectId)?.[1] ?? null;
}

/** Remember `sheetId` as the one shown for `projectId` on this device. */
export function rememberActiveSheet(
  projectId: string,
  sheetId: string,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  const entries = readEntries(storage);
  const [first] = entries;
  if (first && first[0] === projectId && first[1] === sheetId) return;
  const next: Entries = [
    [projectId, sheetId] as [string, string],
    ...entries.filter(([id]) => id !== projectId)
  ].slice(0, MAX_REMEMBERED_SHEETS);
  try {
    storage.setItem(ACTIVE_SHEET_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private windows and full storage keep the choice for this visit.
  }
}
