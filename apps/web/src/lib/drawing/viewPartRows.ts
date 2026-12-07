import {
  assemblyComponentBodies,
  bodySourceMap
} from '@openzcad/document-core';
import type { AssemblyBomRowPart } from '@openzcad/document-core';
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
 * is not counted. A part stands for the body Assemble draws for it: in the
 * active row, the body it resolves to there; in its own row, that row's body
 * (`rowParts`, as the parts list reads it). While its row is not built, a
 * view on a row (never an exploded one, which draws the active row) is
 * counted as drawing it if it draws any body made from the part's own.
 * `label` names a view; `substituted` holds the rows an export draws using
 * the active configuration in their place (#2463).
 *
 * Views made from one base view draw its row together, so a row is offered
 * only when every pinned part those views draw shows it.
 */
export function viewPartRowMismatches(
  sheet: Pick<DrawingSheet, 'views' | 'annotations'>,
  document: ProjectDocument,
  label: (view: DrawingView) => string,
  {
    substituted,
    rowParts,
    bodies: built
  }: {
    substituted?: ReadonlySet<string>;
    rowParts?: ReadonlyMap<string, AssemblyBomRowPart>;
    /** The active row's bodies, where not the document's (a kept drawing's). */
    bodies?: Readonly<Record<string, { consumed: boolean } | undefined>>;
  } = {}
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
  // As Assemble resolves each part: the newest live body made from its own
  // where that one was consumed or remade.
  const representations: Readonly<
    Record<string, { consumed: boolean } | undefined>
  > = built ?? document.derived.bodyRepresentations;
  const live = assemblyComponentBodies(document, (bodyId) => {
    const body = Object.hasOwn(representations, bodyId)
      ? representations[bodyId]
      : undefined;
    return Boolean(body && !body.consumed);
  });
  // The bodies each part's own row shows it as, or, while that row is not
  // built, every body made from its own: the row may consume or remake it.
  const children = new Map<BodyId, BodyId[]>();
  for (const [bodyId, source] of bodySourceMap(document))
    if (source) children.set(source, [...(children.get(source) ?? []), bodyId]);
  const activeBodies = new Map<string, Set<BodyId>>();
  const rowBodies = new Map<string, Set<BodyId>>();
  for (const component of pinned) {
    const own = new Set<BodyId>([component.bodyId]);
    const resolved = live.get(component.id);
    if (resolved) own.add(resolved);
    activeBodies.set(component.id, own);
    const part = rowParts?.get(component.id);
    const bodies = new Set<BodyId>(own);
    // Pinned to the active row, it is drawn as the model resolves it.
    if (component.configurationId === table.activeRowId) {
      // `own` alone.
    } else if (part?.document) {
      if (part.bodyId) bodies.add(part.bodyId);
    } else {
      const seen = new Set<BodyId>([component.bodyId]);
      const queue = [...(children.get(component.bodyId) ?? [])];
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (seen.has(next)) continue;
        seen.add(next);
        bodies.add(next);
        queue.push(...(children.get(next) ?? []));
      }
    }
    rowBodies.set(component.id, bodies);
  }
  const drawnRow = (view: DrawingView): string => {
    const rowId = named.get(view.viewId);
    // A row substituted for this export draws the active row.
    return rowId && !substituted?.has(rowId) ? rowId : table.activeRowId;
  };
  const scoped = sheet.views.flatMap((view) => {
    const base = root(view);
    const exploded = view.exploded === true || base.exploded === true;
    if (!exploded && !lists) return [];
    const drawn = new Set<BodyId>(view.bodyIds);
    // An exploded view draws the active row's bodies alone.
    const standsFor = exploded ? activeBodies : rowBodies;
    const shown = pinned.filter((component) =>
      [...standsFor.get(component.id)!].some((body) => drawn.has(body))
    );
    return [{ view, base, exploded, shown }];
  });
  // The rows each base view's family shows: they draw one row together, so
  // an offer that sets it must suit every view made from it.
  const familyRows = new Map<DrawingViewId, Set<string>>();
  for (const { base, shown } of scoped) {
    const rows = familyRows.get(base.viewId) ?? new Set<string>();
    for (const component of shown) rows.add(component.configurationId!);
    familyRows.set(base.viewId, rows);
  }
  const mismatches: ViewPartRowMismatch[] = [];
  for (const { view, base, exploded, shown } of scoped) {
    const viewRow = drawnRow(view);
    const off = shown.filter(
      (component) => component.configurationId !== viewRow
    );
    if (off.length === 0) continue;
    const rows = [
      ...new Set(shown.map((component) => component.configurationId!))
    ];
    const family = familyRows.get(base.viewId)!;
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
        : family.size > 1
          ? ` The views made from ${label(base)} draw one configuration together: draw these parts in a view of their own.`
          : '';
    mismatches.push({
      view,
      reason: `${label(view)}: ${listed(said)} in the assembly; this view draws ${draws}.${advice}`,
      offer:
        !exploded && family.size === 1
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
