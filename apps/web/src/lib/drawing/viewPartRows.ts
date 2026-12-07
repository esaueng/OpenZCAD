import { bodySourceMap } from '@openzcad/document-core';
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
 * #2840: a view that may draw an assembly part in a configuration other
 * than the one the part shows in the assembly. A view draws every body from
 * one row (its own Configuration, or the active row), while the assembly,
 * its parts list and its balloons show a part pinned to another row as that
 * row builds it: the sheet would draw one part and list another.
 */
export interface ViewPartRowMismatch {
  view: DrawingView;
  /** What the sheet says, naming the view, the parts and both rows. */
  reason: string;
  /**
   * Drawing the view in this row draws every pinned part it shows in the
   * row the assembly shows it in: set on `baseViewId`, the base view whose
   * Configuration the view draws. Null unless that is certain: the pinned
   * parts its base view's views draw name one row, and each is drawn as the
   * body it was made from.
   */
  offer: { baseViewId: DrawingViewId; rowId: string; rowName: string } | null;
}

/** A part pinned to a row of the table. */
export interface PinnedPart {
  id: string;
  name: string;
  /** The body it was made from. */
  bodyId: BodyId;
  /** The row it is pinned to. */
  rowId: string;
}

/**
 * Whether a view is guarded: an exploded view draws the assembly, and a
 * parts list or a balloon on its sheet numbers its parts. A plain view on a
 * sheet with neither draws its configuration and says nothing.
 */
function inScope(
  sheet: Pick<DrawingSheet, 'annotations'>,
  view: DrawingView,
  base: DrawingView
): boolean {
  return (
    view.exploded === true || base.exploded === true || sheetListsParts(sheet)
  );
}

/** The view a view is made from, and so draws the row of; itself for a base. */
function baseViewOf(
  sheet: Pick<DrawingSheet, 'views'>
): (view: DrawingView) => DrawingView {
  const byId = new Map(sheet.views.map((view) => [view.viewId, view]));
  return (view) => {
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
}

/**
 * #2840: each part pinned to a row of the table, with every body it may be
 * drawn as: the body it was made from and every body made from that one in
 * the model's lineage. Deliberately broad: which of them a row shows the
 * part as is not read, so a view that draws any of them counts as drawing
 * the part.
 */
export function pinnedPartBodies(
  document: ProjectDocument
): Map<string, { part: PinnedPart; bodies: Set<BodyId> }> {
  const out = new Map<string, { part: PinnedPart; bodies: Set<BodyId> }>();
  const table = document.configurations;
  if (!table) return out;
  const rows = new Set(table.rows.map((row) => row.id));
  const pinned = (document.assembly?.components ?? []).filter(
    (component) =>
      component.configurationId !== undefined &&
      rows.has(component.configurationId)
  );
  if (pinned.length === 0) return out;
  const children = new Map<BodyId, BodyId[]>();
  for (const [bodyId, source] of bodySourceMap(document))
    if (source) children.set(source, [...(children.get(source) ?? []), bodyId]);
  for (const component of pinned) {
    const bodies = new Set<BodyId>([component.bodyId]);
    const queue = [...(children.get(component.bodyId) ?? [])];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (bodies.has(next)) continue;
      bodies.add(next);
      queue.push(...(children.get(next) ?? []));
    }
    out.set(component.id, {
      part: {
        id: component.id,
        name: component.name,
        bodyId: component.bodyId,
        rowId: component.configurationId!
      },
      bodies
    });
  }
  return out;
}

/** Every body any pinned part may be drawn as (`pinnedPartBodies`). */
export function allPinnedPartBodies(document: ProjectDocument): Set<BodyId> {
  const all = new Set<BodyId>();
  for (const { bodies } of pinnedPartBodies(document).values())
    for (const bodyId of bodies) all.add(bodyId);
  return all;
}

/**
 * #2840: whether a guarded view of `sheet` draws any of `bodies`. A kept
 * drawing, shown while the sheet is out of date, that does may draw a
 * pinned part in another configuration than its parts list numbers, and is
 * held until the sheet is Updated.
 */
export function sheetDrawsAnyOf(
  sheet: Pick<DrawingSheet, 'views' | 'annotations'>,
  bodies: ReadonlySet<BodyId>
): boolean {
  if (bodies.size === 0) return false;
  const baseOf = baseViewOf(sheet);
  return sheet.views.some(
    (view) =>
      inScope(sheet, view, baseOf(view)) &&
      view.bodyIds.some((bodyId) => bodies.has(bodyId))
  );
}

/**
 * #2840: the guarded views of `sheet` that may draw a pinned part in
 * another row than its own: a view that draws any body the part may be
 * drawn as (`pinnedPartBodies`), in a row other than the part's. A part
 * pinned to a row the table no longer holds, or not pinned at all, follows
 * the model and is not counted. This holds more sheets than reading which
 * body each row shows a part as would, by design: that reading cannot be
 * made sure of from the model alone.
 *
 * Views made from one base view draw its row together. `label` names a
 * view; `substituted` holds the rows an export draws using the active
 * configuration in their place (#2463).
 */
export function viewPartRowMismatches(
  sheet: Pick<DrawingSheet, 'views' | 'annotations'>,
  document: ProjectDocument,
  label: (view: DrawingView) => string,
  { substituted }: { substituted?: ReadonlySet<string> } = {}
): ViewPartRowMismatch[] {
  const table = document.configurations;
  if (!table) return [];
  const parts = [...pinnedPartBodies(document).values()];
  if (parts.length === 0) return [];
  const rowName = new Map(table.rows.map((row) => [row.id, row.name]));
  const baseOf = baseViewOf(sheet);
  const named = viewNamedRows(sheet, document);
  const drawnRow = (view: DrawingView): string => {
    const rowId = named.get(view.viewId);
    // A row substituted for this export draws the active row.
    return rowId && !substituted?.has(rowId) ? rowId : table.activeRowId;
  };
  const scoped = sheet.views.flatMap((view) => {
    const base = baseOf(view);
    if (!inScope(sheet, view, base)) return [];
    const drawn = new Set<BodyId>(view.bodyIds);
    const shown = parts.filter(({ bodies }) =>
      [...bodies].some((body) => drawn.has(body))
    );
    return [
      {
        view,
        base,
        exploded: view.exploded === true || base.exploded === true,
        shown: shown.map(({ part }) => part),
        // Each drawn as the body it was made from, not only as one made
        // from it, which may be another part's or a row's alone.
        direct: shown.every(({ part }) => drawn.has(part.bodyId))
      }
    ];
  });
  // What a base view's views show together: an offer that sets its row
  // must suit them all, and be sure of each part they draw.
  const families = new Map<
    DrawingViewId,
    { rows: Set<string>; sure: boolean }
  >();
  for (const { base, shown, direct } of scoped) {
    const family = families.get(base.viewId) ?? {
      rows: new Set<string>(),
      sure: true
    };
    for (const part of shown) family.rows.add(part.rowId);
    family.sure &&= direct;
    families.set(base.viewId, family);
  }
  const mismatches: ViewPartRowMismatch[] = [];
  for (const { view, base, exploded, shown } of scoped) {
    const viewRow = drawnRow(view);
    const off = shown.filter((part) => part.rowId !== viewRow);
    if (off.length === 0) continue;
    const rows = [...new Set(shown.map((part) => part.rowId))];
    const family = families.get(base.viewId)!;
    const said = rows.flatMap((rowId) => {
      const names = [
        ...new Set(
          off.filter((part) => part.rowId === rowId).map((part) => part.name)
        )
      ];
      return names.length > 0
        ? [
            `${listed(names)} ${names.length === 1 ? 'shows' : 'show'} ${rowName.get(rowId)}`
          ]
        : [];
    });
    const draws = rowName.get(viewRow) ?? 'the active configuration';
    const offered = !exploded && family.rows.size === 1 && family.sure;
    const advice = exploded
      ? ' An exploded view draws the active configuration only.'
      : rows.length > 1
        ? ' One view draws one configuration: split it into a view for each.'
        : family.rows.size > 1
          ? ` The views made from ${label(base)} draw one configuration together: draw these parts in a view of their own.`
          : offered
            ? ''
            : ' Set the view’s Configuration by hand to the one it should draw.';
    mismatches.push({
      view,
      reason: `${label(view)}: ${listed(said)} in the assembly; this view draws ${draws}.${advice}`,
      offer: offered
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
