import {
  assemblyComponentBodies,
  bodySourceMap,
  getParameterHiddenBodyIds,
  isLiveAssemblyBody,
  type AssemblyBomRowPart
} from '@openzcad/document-core';
import type {
  AssemblyComponent,
  BodyId,
  DrawingSheet,
  DrawingView,
  DrawingViewId,
  ProjectDocument
} from '@openzcad/shared';
import { geometryContentKey } from '../../worker/exactRebuildCache';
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
  /**
   * What the sheet says, naming the view, the parts and both rows, and that
   * the view's Configuration can be set by hand.
   */
  reason: string;
  /**
   * #2856: the row to draw the view in, set as the Configuration of its
   * base view. Null unless that row is known to build every body the base
   * view's views draw (`PartRowBuilds`), and every pinned part they may
   * draw shows that row: taking it then clears the notice, never moves it
   * to a view made from the same base, and never leaves a view Not built.
   */
  offer: PartRowOffer | null;
}

/** #2856: draw a base view, and the views made from it, in `rowId`. */
export interface PartRowOffer {
  baseViewId: DrawingViewId;
  rowId: string;
  rowName: string;
}

/**
 * #2856: which bodies a row's build is known to show, by row id: null where
 * that is not known (not built, a stand-in, failed, or built from another
 * state of the model). Read, never asked for: a row is never built for it.
 */
export type PartRowBuilds = (
  rowId: string
) => ((bodyId: BodyId) => boolean) | null;

/**
 * #2856: the row builds Draw already has, as `PartRowBuilds`: the rows the
 * pinned parts show, built for the sheet's parts list (`parts`, the BOM's
 * row reading), each only once settled (`settledContentKey`) and built
 * from the model as it stands; and the active row as `active` says, null
 * where its build is not known. A row shows a body as the swapper reads it
 * (`partRowShows`): built there, not consumed and not hidden by a
 * parameter or the row (review: a hidden body is never drawn).
 */
export function partRowBuilds(
  document: ProjectDocument,
  parts: ReadonlyMap<string, AssemblyBomRowPart> | undefined,
  active: ((bodyId: BodyId) => boolean) | null
): PartRowBuilds {
  const activeRowId = document.configurations?.activeRowId;
  let contentKey: string | undefined;
  const shows = new Map<string, ((bodyId: BodyId) => boolean) | null>();
  const visible = (
    row: ProjectDocument,
    built: (bodyId: BodyId) => boolean
  ) => {
    let hidden: ReadonlySet<BodyId> | undefined;
    return (bodyId: BodyId) =>
      built(bodyId) && !(hidden ??= getParameterHiddenBodyIds(row)).has(bodyId);
  };
  let activeShows: ((bodyId: BodyId) => boolean) | null | undefined;
  return (rowId) => {
    if (rowId === activeRowId)
      return (activeShows ??= active && visible(document, active));
    if (!shows.has(rowId)) {
      let found: ((bodyId: BodyId) => boolean) | null = null;
      for (const part of parts?.values() ?? []) {
        const row = part.document;
        if (part.rowId !== rowId || !row || !part.settledContentKey) continue;
        // Paid for only where a row is offered.
        contentKey ??= geometryContentKey(document);
        if (part.settledContentKey !== contentKey) continue;
        found = visible(row, (bodyId) => isLiveAssemblyBody(row, bodyId));
        break;
      }
      shows.set(rowId, found);
    }
    return shows.get(rowId)!;
  };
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
 * #2840 (PR 3): whether a kept drawing, shown in place of an out-of-date
 * sheet, is held: a guarded view of it draws a body in `pinned` (any body
 * a part pinned then or now may be drawn as) that it did not draw from the
 * part's own row, or did but with something on it not read from there for
 * certain (`drawn`: how each view drew such bodies, as `PartRowState`).
 * What a kept drawing drew from a part's row it measured, called out and
 * listed from that same build, kept with it.
 */
export function keptPartRowsHeld(
  sheet: Pick<DrawingSheet, 'views' | 'annotations'>,
  pinned: ReadonlySet<BodyId>,
  drawn: ReadonlyMap<DrawingViewId, ReadonlyMap<BodyId, PartRowState>>
): boolean {
  if (pinned.size === 0) return false;
  const baseOf = baseViewOf(sheet);
  return sheet.views.some(
    (view) =>
      inScope(sheet, view, baseOf(view)) &&
      view.bodyIds.some(
        (bodyId) =>
          pinned.has(bodyId) && drawn.get(view.viewId)?.get(bodyId) !== 'right'
      )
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
  {
    substituted,
    drawn,
    builds,
    swaps
  }: {
    substituted?: ReadonlySet<string>;
    /**
     * Each view's bodies drawn from a pinned part's own row
     * (`partRowSwapper`), with how they stand (`PartRowState`).
     */
    drawn?: ReadonlyMap<DrawingViewId, ReadonlyMap<BodyId, PartRowState>>;
    /** #2856: what each row's build is known to show; absent, no offer. */
    builds?: PartRowBuilds;
    /**
     * #2856: the sheet's views' bodies drawn from pinned parts' own rows
     * (`partRowSwapper`), which the sheet is fenced to. Absent, a family
     * with any view in `drawn` is offered nothing.
     */
    swaps?: SheetPartRowSwaps;
  } = {}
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
    const states = drawn?.get(view.viewId);
    // A part is drawn from its own row only when every body of the view it
    // may be drawn as is.
    const stateOf = (bodies: ReadonlySet<BodyId>): PartRowState | null => {
      const mine = view.bodyIds.filter((body) => bodies.has(body));
      if (!states || !mine.every((body) => states.has(body))) return null;
      return mine.some((body) => states.get(body) === 'unread')
        ? 'unread'
        : 'right';
    };
    const shown: PinnedPart[] = [];
    const unread: PinnedPart[] = [];
    for (const { part, bodies } of parts) {
      if (!view.bodyIds.some((body) => bodies.has(body))) continue;
      const state = stateOf(bodies);
      if (state === null) shown.push(part);
      else if (state === 'unread') unread.push(part);
    }
    return [
      {
        view,
        base,
        exploded: view.exploded === true || base.exploded === true,
        shown,
        unread
      }
    ];
  });
  // The rows a base view's views show together: they draw one row.
  const families = new Map<DrawingViewId, Set<string>>();
  for (const { base, shown } of scoped) {
    const rows = families.get(base.viewId) ?? new Set<string>();
    for (const part of shown) rows.add(part.rowId);
    families.set(base.viewId, rows);
  }
  /**
   * #2856: `rowId` offered for `base` only when the row is known to build
   * every body its views draw, and every pinned part they may draw (drawn
   * from its own row now or not) shows that row. Not for a family with an
   * exploded view, which draws the active row only, or a section, whose
   * cut in that row is not known until it is made; nor for one with a view
   * that draws a part from its own row now (`swaps`) that no other base
   * view's views draw from that row too: the move would drop it from the
   * parts the sheet is fenced to, so it could not be saved with the sheet
   * current, and the sheet would wait on an Update (review).
   */
  /** Whether every part `view` draws from its row stays in the fence. */
  const fenceKept = (view: DrawingView, base: DrawingView): boolean => {
    if (!swaps) return !drawn?.has(view.viewId);
    return [...(swaps.get(view.viewId) ?? [])].every(([bodyId, swap]) =>
      sheet.views.some(
        (other) =>
          baseOf(other) !== base &&
          swaps.get(other.viewId)?.get(bodyId)?.rowId === swap.rowId
      )
    );
  };
  const offers = new Map<DrawingViewId, PartRowOffer | null>();
  const offerFor = (base: DrawingView, rowId: string): PartRowOffer | null => {
    if (!offers.has(base.viewId)) {
      const views = sheet.views.filter((view) => baseOf(view) === base);
      const shows = substituted?.has(rowId) ? null : (builds?.(rowId) ?? null);
      const sure =
        shows !== null &&
        rowName.has(rowId) &&
        views.every(
          (view) =>
            view.exploded !== true &&
            !view.section &&
            fenceKept(view, base) &&
            view.bodyIds.every((bodyId) => shows(bodyId)) &&
            parts.every(
              ({ part, bodies }) =>
                part.rowId === rowId ||
                !view.bodyIds.some((bodyId) => bodies.has(bodyId))
            )
        );
      offers.set(
        base.viewId,
        sure
          ? { baseViewId: base.viewId, rowId, rowName: rowName.get(rowId)! }
          : null
      );
    }
    return offers.get(base.viewId)!;
  };
  const mismatches: ViewPartRowMismatch[] = [];
  for (const { view, base, exploded, shown, unread } of scoped) {
    const viewRow = drawnRow(view);
    const off = shown.filter((part) => part.rowId !== viewRow);
    if (off.length === 0) {
      if (unread.length > 0)
        mismatches.push({
          view,
          reason: unreadReason(view, unread),
          offer: null
        });
      continue;
    }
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
    const advice = exploded
      ? ' An exploded view draws the active configuration only.'
      : rows.length > 1
        ? ' One view draws one configuration: split it into a view for each.'
        : family.size > 1
          ? ` The views made from ${label(base)} draw one configuration together: draw these parts in a view of their own.`
          : base === view
            ? ' The view’s Configuration can be set by hand.'
            : // A view made from another has no Configuration of its own.
              ` It takes its configuration from ${label(base)}, whose Configuration can be set by hand.`;
    mismatches.push({
      view,
      reason: `${label(view)}: ${listed(said)} in the assembly; this view draws ${draws}.${advice}`,
      offer:
        !exploded && rows.length === 1 && family.size === 1
          ? offerFor(base, rows[0]!)
          : null
    });
  }
  return mismatches;

  /** Parts drawn from their own row with something on them read elsewhere. */
  function unreadReason(view: DrawingView, unread: PinnedPart[]): string {
    const rows = [...new Set(unread.map((part) => part.rowId))];
    const said = rows.map((rowId) => {
      const names = [
        ...new Set(
          unread.filter((part) => part.rowId === rowId).map((part) => part.name)
        )
      ];
      return `${listed(names)} as ${rowName.get(rowId)} builds ${names.length === 1 ? 'it' : 'them'}`;
    });
    const them = unread.length === 1 ? 'it' : 'them';
    return `${label(view)} draws ${listed(said)}, as the assembly shows ${them}, but a note on the paper, a hole callout or an exploded cosmetic thread on ${them} cannot be read from that configuration for certain, so the sheet does not export.`;
  }
}

/**
 * #2840: a body an in-scope view draws from the configuration row a pinned
 * part shows, in place of the active row's: the row, and the parts it is
 * drawn for.
 */
export interface PartRowSwap {
  rowId: string;
  componentIds: readonly string[];
}

/** Each view's bodies drawn from a pinned part's own row, by view. */
export type SheetPartRowSwaps = ReadonlyMap<
  DrawingViewId,
  ReadonlyMap<BodyId, PartRowSwap>
>;

/**
 * #2840: how a view drawing a pinned part's body from the part's own row
 * stands, for the guard: `right` when everything the view shows of it is
 * that row's, so it is not named; `unread` when the body is drawn from that
 * row but something on it cannot be read from that row for certain
 * (`partRowState`), so it is named and the export held. A body drawn as
 * today has no state.
 */
export type PartRowState = 'right' | 'unread';

/**
 * #2840: which bodies each in-scope view of a sheet draws from a pinned
 * part's own configuration row, for `document` as its active build has it
 * (`isLive`). Only where the body that stands for the part is certain
 * without reading any build:
 *
 * - the view is not a section (its cut is the active row's), draws the
 *   active row, and is guarded (`inScope`);
 * - the body is the part's own (`AssemblyComponent.bodyId`), and every part
 *   made from it, or shown as it in the active build, is pinned to the same
 *   row of the table, which is neither the active row nor one an export
 *   substitutes (`substituted`);
 * - no other pinned part may be drawn as it (`pinnedPartBodies`);
 * - in an exploded view, the active build places it (`explodedMatrices`)
 *   and no joint places a part that stands for it: Assemble solves joints
 *   with each part as its own row shows it, so a jointed part's pose here,
 *   solved from the active build, may not be the assembly's.
 *
 * Anything else is drawn as today, and the guard names it. Whether the
 * row's build then shows the body is read once it lands: where it does
 * not, the body is drawn as today too.
 */
export function partRowSwapper(
  document: ProjectDocument,
  {
    isLive,
    explodedMatrices,
    substituted
  }: {
    isLive: (bodyId: BodyId) => boolean;
    explodedMatrices: ReadonlyMap<BodyId, readonly number[]> | null;
    substituted?: ReadonlySet<string>;
  }
): (sheet: Pick<DrawingSheet, 'views' | 'annotations'>) => SheetPartRowSwaps {
  const none = (): SheetPartRowSwaps => new Map();
  const table = document.configurations;
  const set = document.assembly;
  if (!table || !set) return none;
  const pinned = pinnedPartBodies(document);
  if (pinned.size === 0) return none;
  const rows = new Set(table.rows.map((row) => row.id));
  // The parts that claim each body: made from it, or shown as it now.
  const live = assemblyComponentBodies(document, isLive);
  const claims = new Map<BodyId, AssemblyComponent[]>();
  for (const component of set.components)
    for (const bodyId of new Set(
      [component.bodyId, live.get(component.id)].filter(
        (id): id is BodyId => !!id
      )
    ))
      claims.set(bodyId, [...(claims.get(bodyId) ?? []), component]);
  // The pinned parts that may be drawn as each body.
  const mayBe = new Map<BodyId, Set<string>>();
  for (const [componentId, { bodies }] of pinned)
    for (const bodyId of bodies)
      mayBe.set(bodyId, new Set([...(mayBe.get(bodyId) ?? []), componentId]));
  // The parts a joint places: their pose depends on what each row builds.
  const jointed = new Set(
    set.joints.flatMap((joint) => [
      joint.parent.componentId,
      joint.child.componentId
    ])
  );
  const certain = new Map<BodyId, PartRowSwap | null>();
  const swapOf = (bodyId: BodyId): PartRowSwap | null => {
    if (!certain.has(bodyId)) {
      const by = claims.get(bodyId) ?? [];
      const rowIds = new Set(
        by.map((component) =>
          component.configurationId && rows.has(component.configurationId)
            ? component.configurationId
            : ''
        )
      );
      const rowId = [...rowIds][0] ?? '';
      const ids = new Set(by.map((component) => component.id));
      const sure =
        by.length > 0 &&
        rowIds.size === 1 &&
        rowId !== '' &&
        rowId !== table.activeRowId &&
        !substituted?.has(rowId) &&
        by.every((component) => component.bodyId === bodyId) &&
        [...(mayBe.get(bodyId) ?? [])].every((id) => ids.has(id));
      certain.set(bodyId, sure ? { rowId, componentIds: [...ids] } : null);
    }
    return certain.get(bodyId)!;
  };
  return (sheet) => {
    const out = new Map<DrawingViewId, Map<BodyId, PartRowSwap>>();
    const baseOf = baseViewOf(sheet);
    const named = viewNamedRows(sheet, document);
    for (const view of sheet.views) {
      const base = baseOf(view);
      if (!inScope(sheet, view, base)) continue;
      // A section cuts each part from its own row's build (PR 3), but not
      // one of an exploded view, which places parts the cut does not.
      if (view.section && base.exploded) continue;
      const rowId = named.get(view.viewId);
      if (rowId && rowId !== table.activeRowId) continue;
      const swaps = new Map<BodyId, PartRowSwap>();
      for (const bodyId of view.bodyIds) {
        const swap = swapOf(bodyId);
        if (!swap) continue;
        if (
          view.exploded &&
          (!explodedMatrices?.has(bodyId) ||
            swap.componentIds.some((id) => jointed.has(id)))
        )
          continue;
        swaps.set(bodyId, swap);
      }
      if (swaps.size > 0) out.set(view.viewId, swaps);
    }
    return out;
  };
}

/**
 * #2840: whether a pinned part's body drawn from its own row is drawn
 * `right` or is `unread` (`PartRowState`). What a view's dimensions, notes,
 * balloons, marks, hole callouts and hole table read of the body, and the
 * cosmetic threads it draws on it, come from the build its outlines came
 * from. It is unread only where that cannot be said for certain:
 *
 * - an annotation on the paper (no view) names the body: which view's
 *   drawing of it it reads is not known;
 * - the row's hole callouts cannot be read (`holesUnread`);
 * - the view is exploded and draws a cosmetic thread (`threaded`: on this
 *   body, in its row, or on any other body in the view), since an exploded
 *   view draws threads where each body was modelled, not where it places
 *   the body.
 *
 * Read from the stored annotations as text, so any reference counts.
 */
export function partRowState(
  sheet: Pick<DrawingSheet, 'annotations'>,
  bodyId: BodyId,
  {
    exploded,
    threaded,
    holesUnread
  }: { exploded: boolean; threaded: boolean; holesUnread: boolean }
): PartRowState {
  if (holesUnread || (exploded && threaded)) return 'unread';
  const named = JSON.stringify(bodyId);
  for (const annotation of sheet.annotations ?? [])
    if (
      (annotation as { viewId?: DrawingViewId }).viewId === undefined &&
      JSON.stringify(annotation).includes(named)
    )
      return 'unread';
  return 'right';
}

/** "A", "A and B", "A, B and C". */
function listed(items: readonly string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
