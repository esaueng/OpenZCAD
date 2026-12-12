import {
  assemblyRowDraw,
  assemblyRowDrawnParts,
  type AssemblyBomRowPart,
  type AssemblyRowDraw
} from '@openzcad/document-core';
import type {
  BodyId,
  DerivedBodyRepresentation,
  FeatureId,
  ProjectDocument
} from '@openzcad/shared';
import type { ConfigurationRowFailure } from '../configurationRowHealth';
import { NO_ROW_DRAW } from '../modelExportScope';

/** A part Assemble does not draw, because its own row failed to build. */
export interface AssemblyUnavailablePart {
  rowId: string;
  rowName: string;
  /** Why the row failed (`describeRowHealth` words it). */
  failure: ConfigurationRowFailure;
}

/**
 * #3196: a part whose own row built, but not the part: a feature that makes
 * its body failed to rebuild there (that row's own failure record), so it
 * needs repair in that row rather than having a stale source.
 */
export interface AssemblyRowFailedPart {
  rowId: string;
  rowName: string;
  featureId: FeatureId;
  featureName: string;
}

/**
 * #2808: the id Assemble draws a part's own row body under when other parts
 * stand for its live body (`AssemblyComponentRows.own`): never a body of the
 * model, so the viewport places it for that part alone (`assemblyViewParts`).
 */
export function assemblyRowRenderId(componentId: string): BodyId {
  return `assembly-row:${componentId}` as BodyId;
}

/** #2808: a part drawn as its own body (`AssemblyComponentRows.own`). */
export interface AssemblyOwnRowBody {
  /** The model's live body the part stands for, which others share. */
  liveBodyId: BodyId;
  /** Its row's body under `assemblyRowRenderId`, or null for none. */
  body: DerivedBodyRepresentation | null;
}

/**
 * F06: what Assemble draws for parts that show another configuration.
 * `swaps` maps the live body a part stands for to that row's body, drawn at
 * the part's place, or to null when the row does not build it (suppressed,
 * hidden or consumed there, or the row failed). `added` holds a part's row
 * body when the active row builds no body for it at all. `draw` says which
 * live bodies the viewport leaves out (`rowDrawnHiddenBodyIds`).
 *
 * #2808: a part whose live body other parts stand for and draw otherwise
 * (a body and its rigid copy joined, one copy pinned) cannot swap it: the
 * swap would draw them from its row too. It is in `own` instead, drawn
 * under its own id, and the live body stays drawn for them; one that every
 * part standing for it draws as its own is in `orphaned`, drawn for none.
 *
 * A part is drawn from its own row's build and from nothing else: the
 * active row's geometry is not that row's. Until the row has a build, the
 * part is left out of the view and listed in `checking`; once the row is
 * known to have failed, it is listed in `unavailable`, with the row's
 * failure, for the part's own status (`assemblyComponentRows`).
 */
export interface AssemblyComponentRows {
  swaps: Map<string, DerivedBodyRepresentation | null>;
  added: DerivedBodyRepresentation[];
  /** #2808: parts drawn as their own body, by part id. */
  own: Map<string, AssemblyOwnRowBody>;
  /** #2808: live bodies no part draws, each part drawing its own. */
  orphaned: Set<BodyId>;
  draw: AssemblyRowDraw;
  unavailable: Map<string, AssemblyUnavailablePart>;
  /**
   * #3196: parts whose own row built without them because a feature failed
   * there, by part id, with that feature (`AssemblyRowFailedPart`).
   */
  rowFailed: Map<string, AssemblyRowFailedPart>;
  /** Parts left out while their row is still being built, by part id. */
  checking: Set<string>;
  /**
   * #2390: every part pinned to another row, by part id, as the bill of
   * materials lists it: the body its row shows, as drawn here (none while
   * the row is checking or failed).
   */
  bom: Map<string, AssemblyBomRowPart>;
  /**
   * Why no row can be built for now (the configuration rows' own chunk
   * did not load, and is being tried again): the `checking` parts say it
   * rather than wait for ever.
   */
  stalled?: string;
}

export const NO_COMPONENT_ROWS: AssemblyComponentRows = {
  swaps: new Map(),
  added: [],
  own: new Map(),
  orphaned: new Set(),
  draw: NO_ROW_DRAW,
  unavailable: new Map(),
  rowFailed: new Map(),
  checking: new Set(),
  bom: new Map()
};

/**
 * Assemble before any row is built for it (the configuration rows' chunk
 * still loading): every part pinned to another row is left out, as still
 * being built, never drawn from the active row.
 */
export function pendingComponentRows(
  document: ProjectDocument,
  stalled?: string
): AssemblyComponentRows {
  const parts = assemblyRowDrawnParts(document, () => undefined).map(
    (part) => ({ ...part, pending: false, rowBodyId: null })
  );
  if (parts.length === 0) return NO_COMPONENT_ROWS;
  const draw = assemblyRowDraw(parts);
  return {
    swaps: new Map(
      parts.flatMap((part) =>
        part.liveBodyId === null || draw.shared.has(part.componentId)
          ? []
          : [[part.liveBodyId, null] as const]
      )
    ),
    added: [],
    ...ownRowBodies(draw, () => null),
    draw,
    unavailable: new Map(),
    rowFailed: new Map(),
    checking: new Set(parts.map((part) => part.componentId)),
    bom: new Map(
      parts.map((part) => [
        part.componentId,
        {
          rowId: part.rowId,
          rowName: part.rowName,
          bodyId: null,
          document: null
        }
      ])
    ),
    ...(stalled ? { stalled } : {})
  };
}

/**
 * #2808: `own` and `orphaned` of `AssemblyComponentRows` from the parts
 * `draw` holds as shared, each with the body `shown` gives for it.
 */
export function ownRowBodies(
  draw: AssemblyRowDraw,
  shown: (componentId: string) => DerivedBodyRepresentation | null
): Pick<AssemblyComponentRows, 'own' | 'orphaned'> {
  if (draw.shared.size === 0) return { own: new Map(), orphaned: new Set() };
  const own = new Map<string, AssemblyOwnRowBody>();
  const orphaned = new Set<BodyId>();
  for (const [componentId, part] of draw.shared) {
    const body = shown(componentId);
    own.set(componentId, {
      liveBodyId: part.liveBodyId!,
      body: body ? { ...body, bodyId: assemblyRowRenderId(componentId) } : null
    });
  }
  for (const part of draw.shared.values())
    if ((part.sharesLiveBodyWith ?? []).every((id) => own.has(id)))
      orphaned.add(part.liveBodyId!);
  return { own, orphaned };
}

/**
 * What the viewport draws in Assemble from the model's `bodies` while parts
 * show other rows: each body not `hidden` (`rowDrawnHiddenBodyIds`), swapped
 * for its part's row body; the bodies only a part's row builds; and (#2808)
 * each part's own row body, hidden only by a hide in this browser (`local`)
 * of the live body it stands for, as a swapped body is.
 */
export function rowDrawnViewerBodies(
  bodies: readonly DerivedBodyRepresentation[],
  hidden: ReadonlySet<string>,
  local: ReadonlySet<string>,
  rows: AssemblyComponentRows
): DerivedBodyRepresentation[] {
  const out = bodies
    .filter(
      (body) => !hidden.has(body.bodyId) && !rows.orphaned.has(body.bodyId)
    )
    .map((body) => rows.swaps.get(body.bodyId) ?? body);
  // Parts whose body only their own row builds.
  for (const body of rows.added) if (!hidden.has(body.bodyId)) out.push(body);
  for (const { liveBodyId, body } of rows.own.values())
    if (body && !local.has(liveBodyId)) out.push(body);
  return out;
}
