import {
  assemblyComponentBodies,
  assemblyRowDraw,
  assemblyRowDrawnParts,
  documentForConfigurationExport,
  type AssemblyRowDraw,
  type AssemblyRowFailure
} from '@openzcad/document-core';
import {
  ownEntry,
  type AssemblyComponent,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  omittedFailedHistoryBodies,
  type OmittedExportBody
} from './exportOmissions';
import type { ExportScopeBody } from './exportScope';

/** No part shows another configuration. */
export const NO_ROW_DRAW: AssemblyRowDraw = {
  fromRow: new Map(),
  removed: new Set(),
  failed: new Map(),
  shared: new Map(),
  leftOut: new Set()
};

/**
 * For `assemblyRowDrawnParts`: the feature whose failure in a part's own
 * row left the part without a body, read from that row build's warning
 * record (`omittedFailedHistoryBodies`: a body the row records, on a failed
 * feature's branch, that nothing was built for). The part follows its body
 * as `assemblyComponentBodies` does, so a failure of a later step that
 * remakes the body counts too. Null when the row left the part out on
 * purpose, or carries no record.
 */
export function rowFailureReader(): (
  built: ProjectDocument,
  component: AssemblyComponent
) => AssemblyRowFailure | null {
  const omittedIn = new WeakMap<
    ProjectDocument,
    Map<BodyId, OmittedExportBody>
  >();
  return (built, component) => {
    let omitted = omittedIn.get(built);
    if (!omitted) {
      omitted = new Map(
        omittedFailedHistoryBodies(built).map((entry) => [entry.bodyId, entry])
      );
      omittedIn.set(built, omitted);
    }
    if (omitted.size === 0 || !built.assembly) return null;
    const bodyId = assemblyComponentBodies(
      { ...built, assembly: { ...built.assembly, components: [component] } },
      (candidate) => omitted.has(candidate)
    ).get(component.id);
    const entry = bodyId ? omitted.get(bodyId) : undefined;
    return entry
      ? { featureId: entry.featureId, featureName: entry.featureName }
      : null;
  };
}

/**
 * F06: what Assemble draws from other configuration rows, as an export of
 * the model reads it. `rowDocument` gives a row built from the document as
 * it now stands; a part whose row is not built (outside Assemble, or while
 * it rebuilds) counts as drawn from it, and the exact export decides. A
 * part whose built row failed to make its body is in `failed`, with the
 * failed feature, when the row's document carries its warning record.
 */
export function exportRowDraw(
  document: ProjectDocument,
  rowDocument: (rowId: string) => ProjectDocument | null | undefined
): AssemblyRowDraw {
  const parts = assemblyRowDrawnParts(
    document,
    rowDocument,
    undefined,
    rowFailureReader()
  );
  return parts.length === 0 ? NO_ROW_DRAW : assemblyRowDraw(parts);
}

/**
 * The bodies Assemble leaves out while parts show other rows. `base` is the
 * model's hidden set (the active row's and this browser's). A body its
 * part's row draws is hidden only by a hide in this browser (`local`): the
 * part's row decides, not the active one. A body its part's row removes is
 * hidden. The viewport and the export scope both read this.
 */
export function rowDrawnHiddenBodyIds(
  base: ReadonlySet<string>,
  local: ReadonlySet<string>,
  draw: AssemblyRowDraw
): ReadonlySet<string> {
  if (draw.fromRow.size === 0 && draw.removed.size === 0) return base;
  const hidden = new Set(base);
  for (const bodyId of draw.removed) hidden.add(bodyId);
  for (const bodyId of draw.fromRow.keys())
    if (!local.has(bodyId)) hidden.delete(bodyId);
  return hidden;
}

/**
 * The bodies an export counts as hidden: `rowDrawnHiddenBodyIds`, without
 * a body Assemble leaves undrawn only because its part's own row failed to
 * build it (`draw.failed`). That body is missing from the file, not hidden,
 * and `exportScopeBodies` holds it out as a failed one; a hide in this
 * browser (`local`) still hides it like any body.
 */
export function exportHiddenBodyIds(
  base: ReadonlySet<string>,
  local: ReadonlySet<string>,
  draw: AssemblyRowDraw
): ReadonlySet<string> {
  const hidden = rowDrawnHiddenBodyIds(base, local, draw);
  // #2808: a part drawn from its row as its own body, while the body it
  // stands for is shared, is on screen even where the model hides that
  // body: the body stays in scope, so the export names the part (it cannot
  // write it) rather than leave it out unsaid.
  const shown = [...draw.shared.values()].flatMap((part) =>
    part.liveBodyId !== null && (part.pending || part.rowBodyId !== null)
      ? [part.liveBodyId]
      : []
  );
  if (draw.failed.size === 0 && shown.length === 0) return hidden;
  const counted = new Set(hidden);
  for (const bodyId of [...draw.failed.keys(), ...shown])
    if (!local.has(bodyId)) counted.delete(bodyId);
  return counted;
}

/**
 * The bodies `exportScope` chooses from for File › Export, the palette and
 * the desktop menu: every body the model builds, and (F06) each body
 * Assemble draws from a part's own configuration row (`draw`), whether or
 * not the active row builds or shows one for it. Such a body is in the
 * scope like any shown body, so its export reaches the kernel's refusal
 * naming the part rather than leaving it out unsaid. A body its part's own
 * row failed to build (`draw.failed`) is in the scope too, held out like a
 * body a failed feature stands in for, so the scope counts it as left out
 * by a failure. `isHidden` is `exportHiddenBodyIds`: what Assemble does not
 * draw is not in a file.
 */
export function exportScopeBodies(
  document: ProjectDocument,
  draw: AssemblyRowDraw,
  isHidden: (bodyId: BodyId) => boolean,
  isWithheld: (bodyId: BodyId) => boolean
): ExportScopeBody[] {
  const bodies = new Map<string, ExportScopeBody>();
  for (const body of Object.values(document.derived.bodyRepresentations))
    bodies.set(body.bodyId, {
      bodyId: body.bodyId,
      exportable:
        ((body.exportableStep || body.meshReference === true) &&
          !body.consumed) ||
        draw.fromRow.has(body.bodyId) ||
        draw.failed.has(body.bodyId),
      hidden: isHidden(body.bodyId),
      withheld: isWithheld(body.bodyId) || draw.failed.has(body.bodyId)
    });
  for (const bodyId of [...draw.fromRow.keys(), ...draw.failed.keys()])
    if (!bodies.has(bodyId))
      bodies.set(bodyId, {
        bodyId,
        exportable: true,
        hidden: isHidden(bodyId),
        withheld: draw.failed.has(bodyId)
      });
  return [...bodies.values()];
}

/**
 * A scoped body's name: the model's, else the assembly part's that draws it
 * from its own row (`exportScopeBodies`), else its id.
 */
export function exportScopeBodyName(
  document: ProjectDocument,
  draw: AssemblyRowDraw,
  bodyId: BodyId
): string {
  return (
    ownEntry(document.derived.bodyRepresentations, bodyId)?.name ??
    draw.fromRow.get(bodyId)?.componentName ??
    draw.failed.get(bodyId)?.componentName ??
    bodyId
  );
}

/** F06: what an export of a configuration row writes (`exportTarget`). */
export interface ExportTarget {
  document: ProjectDocument;
  bodyIds: BodyId[];
  /** Every body the document shows, resolved by the kernel. */
  allShownBodies: boolean;
  /** The row's name, for another row than the active one. */
  rowName: string | null;
  /**
   * F06 (#2464): set when `document` is the model and the worker builds
   * this row from it (`rowExportTarget`), as a mesh export of a row does.
   */
  rowId?: string;
}

/**
 * Why a mesh export of a row not on screen cannot write one file per body:
 * only its build knows its bodies. Its check says the same (#2860).
 */
export const PER_BODY_ROW_MESSAGE =
  'Show this configuration to export one file per body.';

/**
 * F06 (#2464): `target` of row `rowId`, handed to the worker as the model
 * and the row's id, so the worker builds the row by the one row build and
 * refuses it as STEP does; the active row's target as it is.
 */
export function rowExportTarget(
  target: ExportTarget,
  source: ProjectDocument,
  rowId: string | null
): ExportTarget {
  return target.allShownBodies && rowId !== null
    ? { ...target, document: source, rowId }
    : target;
}

/**
 * #2825, F06, #2860: what a mesh export of `ready` (of row `rowId`) asks
 * the worker for, and what its check measures, so the two never differ.
 * One file per body splits the bodies on screen (`ready`'s); one file of
 * the active row asks for the scope STEP asks for (`requestBodyIds`), held
 * back bodies included; another row is built from `source` in the worker
 * (`rowExportTarget`).
 */
export function meshExportRequest(
  ready: ExportTarget,
  source: ProjectDocument,
  rowId: string | null,
  requestBodyIds: BodyId[],
  perBody?: boolean
): ExportTarget {
  return rowExportTarget(
    perBody || ready.allShownBodies
      ? ready
      : { ...ready, bodyIds: requestBodyIds },
    source,
    rowId
  );
}

/**
 * F06: what an export of `rowId` writes. The active row (or none) is the
 * model as Assemble shows it, with the export scope's bodies, each part's
 * own Configuration included. Another row is built for the file alone from
 * `documentForConfigurationExport`: that row, every assembly part in it.
 * Nothing in the open document changes, and it writes every body that row
 * shows.
 */
export function exportTargetFor(
  document: ProjectDocument,
  rowId: string | null,
  scopeBodyIds: BodyId[]
): ExportTarget {
  const set = document.configurations;
  const row =
    rowId && set && rowId !== set.activeRowId
      ? set.rows.find((entry) => entry.id === rowId)
      : undefined;
  if (!row)
    return {
      document,
      bodyIds: scopeBodyIds,
      allShownBodies: false,
      rowName: null
    };
  return {
    document: documentForConfigurationExport(document, row.id),
    bodyIds: [],
    allShownBodies: true,
    rowName: row.name
  };
}

/**
 * Whether an export of `target` has nothing to write that the app can
 * know of: no body in the model's scope. Another row's bodies are listed by
 * the kernel once it is built, so its target is never empty here, whatever
 * the active row's own scope holds.
 */
export function exportTargetEmpty(
  target: Pick<ExportTarget, 'bodyIds' | 'allShownBodies'>
): boolean {
  return !target.allShownBodies && target.bodyIds.length === 0;
}
