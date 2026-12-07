import { assemblyComponentBodies } from '@openzcad/document-core';
import type {
  BodyId,
  DrawingSheet,
  DrawingView,
  DrawingViewId,
  ProjectDocument
} from '@openzcad/shared';
import { sheetListsParts } from './sheetParts';
import { viewNamedRows } from './viewConfigurations';

/**
 * #2840: a view that draws an assembly part in a configuration other than
 * the one the part shows in the assembly. A view draws every body from one
 * row (its own Configuration, or the active row), while the assembly, its
 * parts list and its balloons show a part pinned to another row as that row
 * builds it: the sheet would draw one part and list another.
 */
export interface ViewPartRowMismatch {
  view: DrawingView;
  /** What the sheet says, naming the view, the parts and both rows. */
  reason: string;
  /**
   * Drawing the view in this row draws every pinned part it shows as the
   * assembly shows it: set on `baseViewId`, the base view whose
   * Configuration the view draws. Null when its pinned parts name different
   * rows (the view needs splitting) or the view is drawn exploded, which
   * draws the active configuration only.
   */
  offer: { baseViewId: DrawingViewId; rowId: string; rowName: string } | null;
}

/**
 * #2840: the views of `sheet` that draw a body a pinned part stands for in
 * another row than the part's own, where that matters: an exploded view,
 * which draws the assembly, and any view on a sheet with a parts list or a
 * balloon, which number the parts. A plain view on a sheet with neither
 * draws its configuration and says nothing.
 *
 * A part pinned to a row the table no longer holds follows the model, as
 * Assemble draws it; a part that is not pinned follows the model too, and
 * is not counted. `label` names a view.
 */
export function viewPartRowMismatches(
  sheet: Pick<DrawingSheet, 'views' | 'annotations'>,
  document: ProjectDocument,
  label: (view: DrawingView) => string
): ViewPartRowMismatch[] {
  const table = document.configurations;
  const components = document.assembly?.components ?? [];
  if (!table || components.length === 0) return [];
  const rowName = new Map(table.rows.map((row) => [row.id, row.name]));
  const pinned = components.filter(
    (component) =>
      component.configurationId !== undefined &&
      rowName.has(component.configurationId)
  );
  if (pinned.length === 0) return [];
  const lists = sheetListsParts(sheet);
  const byId = new Map(sheet.views.map((view) => [view.viewId, view]));
  const root = (view: DrawingView): DrawingView => {
    let at = view;
    const seen = new Set<DrawingViewId>();
    for (;;) {
      const source =
        at.parentViewId ??
        at.section?.sourceViewId ??
        at.detail?.sourceViewId ??
        at.auxiliary?.sourceViewId;
      const next = source && !seen.has(at.viewId) ? byId.get(source) : null;
      if (!next) return at;
      seen.add(at.viewId);
      at = next;
    }
  };
  const named = viewNamedRows(sheet, document);
  const live = assemblyComponentBodies(document);
  const mismatches: ViewPartRowMismatch[] = [];
  for (const view of sheet.views) {
    const base = root(view);
    const exploded = view.exploded === true || base.exploded === true;
    if (!exploded && !lists) continue;
    const viewRow = named.get(view.viewId) ?? table.activeRowId;
    const drawn = new Set<BodyId>(view.bodyIds);
    const shown = pinned.filter((component) => {
      const body = live.get(component.id);
      return drawn.has(component.bodyId) || (body ? drawn.has(body) : false);
    });
    const off = shown.filter(
      (component) => component.configurationId !== viewRow
    );
    if (off.length === 0) continue;
    const rows = [
      ...new Set(shown.map((component) => component.configurationId!))
    ];
    const byRow = rows.map((rowId) => ({
      rowId,
      names: [
        ...new Set(
          off
            .filter((component) => component.configurationId === rowId)
            .map((component) => component.name)
        )
      ]
    }));
    const said = byRow
      .filter((entry) => entry.names.length > 0)
      .map(
        (entry) =>
          `${listed(entry.names)} ${entry.names.length === 1 ? 'shows' : 'show'} ${rowName.get(entry.rowId)}`
      );
    const draws = rowName.get(viewRow) ?? 'the active configuration';
    const advice = exploded
      ? ' An exploded view draws the active configuration only.'
      : rows.length > 1
        ? ' One view draws one configuration: split it into a view for each.'
        : '';
    mismatches.push({
      view,
      reason: `${label(view)}: ${listed(said)} in the assembly; this view draws ${draws}.${advice}`,
      offer:
        !exploded && rows.length === 1
          ? {
              baseViewId: base.viewId,
              rowId: rows[0]!,
              rowName: rowName.get(rows[0]!)!
            }
          : null
    });
  }
  return mismatches;
}

/** "A", "A and B", "A, B and C". */
function listed(items: readonly string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
