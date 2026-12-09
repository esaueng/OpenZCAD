/**
 * #2097, #2102, F06, #2459: which STEP and IGES entry points are open, so
 * the app reads the kernel's plans those show and only those
 * (`useExactExportPlans`).
 */
export interface ExactExportHolds {
  /** Open entry points that show the row on screen. */
  shown: number;
  /**
   * #2459: every opening of an entry point so far, counted on opening only.
   * The desktop app's native menu keeps the row on screen shown, so an
   * entry point opening over it adds no request; this count is what tells
   * the plans it opened, and so reads a failed or transient plan again.
   */
  openings: number;
  /** Open export selectors of a configuration row, by row id. */
  rows: ReadonlyMap<string, number>;
}

export const NO_EXACT_EXPORT_HOLDS: ExactExportHolds = {
  shown: 0,
  openings: 0,
  rows: new Map()
};

/** An entry point showing the row on screen opens (1) or closes (-1). */
export function holdShown(
  holds: ExactExportHolds,
  by: 1 | -1
): ExactExportHolds {
  return {
    ...holds,
    shown: holds.shown + by,
    openings: holds.openings + (by > 0 ? 1 : 0)
  };
}

/** A configuration row's export selector opens (1) or closes (-1). */
export function holdRow(
  holds: ExactExportHolds,
  rowId: string,
  by: 1 | -1
): ExactExportHolds {
  const rows = new Map(holds.rows);
  const next = (rows.get(rowId) ?? 0) + by;
  if (next > 0) rows.set(rowId, next);
  else rows.delete(rowId);
  return {
    ...holds,
    rows,
    openings: holds.openings + (by > 0 ? 1 : 0)
  };
}

/** The palette, which shows the row on screen while open, opens. */
export function openedPalette(holds: ExactExportHolds): ExactExportHolds {
  return { ...holds, openings: holds.openings + 1 };
}
