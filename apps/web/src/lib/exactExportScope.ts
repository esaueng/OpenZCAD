import {
  getParameterHiddenBodyIds,
  type AssemblyRowDraw
} from '@openzcad/document-core';
import { ownEntry, type BodyId, type ProjectDocument } from '@openzcad/shared';
import { exportScope, type ExportScope } from './exportScope';
import {
  NO_ROW_DRAW,
  exportScopeBodies,
  exportScopeBodyName
} from './modelExportScope';

/**
 * #2097, #2102: what STEP and IGES write of an export scope. A mesh
 * reference has no exact B-rep, so the exact writers leave it out and name
 * it, and write every exact solid beside it. A scope of mesh references
 * alone gives STEP and IGES nothing to write: they are unavailable, with
 * the reason and the mesh export that does write them. Mesh exports keep
 * the whole scope (`exportScope`).
 */
export interface ExactExportScope {
  /** The bodies STEP and IGES write: the scope without its mesh references. */
  bodyIds: BodyId[];
  /** The scope's mesh references, in scope order, left out of the file. */
  meshReferenceIds: BodyId[];
  /** Their names, as the note and the export's outcome say them. */
  meshReferenceNames: string[];
  /** Names each mesh reference left out while exact solids still export. */
  note: string | null;
  /** Why STEP and IGES write nothing: every body in scope is a mesh reference. */
  unavailableReason: string | null;
  /**
   * What the STEP control names in place of the scope label while mesh
   * references are left out of an all-bodies scope, or null.
   */
  scopeLabel: string | null;
}

/** As the File menu, palette and compact controls show STEP and IGES. */
export interface ExactExportControls {
  /** Why STEP and IGES are disabled although the mesh export is not. */
  unavailableReason: string | null;
  /** The mesh references left out, said beside the STEP and IGES titles. */
  note: string | null;
  /** The STEP scope label while mesh references are left out. */
  scopeLabel: string | null;
}

const MESH_ROUTE = 'as STL from Export mesh… instead';

function quotedList(names: readonly string[]): string {
  return names.map((name) => `“${name}”`).join(', ');
}

/**
 * The note an exact export owes for the mesh references it leaves out, or
 * null for none. Said before the export (beside STEP and IGES) and after it
 * (in the status line).
 */
export function meshReferenceOmissionMessage(
  names: readonly string[]
): string | null {
  if (names.length === 0) return null;
  return names.length === 1
    ? `Mesh reference ${quotedList(names)} is left out of STEP and IGES: it has no exact solid. Export it ${MESH_ROUTE}.`
    : `${names.length} mesh references (${quotedList(names)}) are left out of STEP and IGES: they have no exact solid. Export them ${MESH_ROUTE}.`;
}

/** Why STEP and IGES have nothing to write: every named body is a mesh reference. */
export function meshReferenceOnlyMessage(names: readonly string[]): string {
  return names.length === 1
    ? `STEP and IGES need an exact solid, and ${quotedList(names)} is a mesh reference. Export it ${MESH_ROUTE}.`
    : `STEP and IGES need an exact solid, and every body in scope is a mesh reference (${quotedList(names)}). Export them ${MESH_ROUTE}.`;
}

/**
 * "exact bodies (2, 1 mesh reference left out)" / "visible exact bodies (2,
 * 1 hidden, 1 mesh reference left out)", in the way `exportScopeLabel`
 * counts an all-bodies scope.
 */
function exactScopeLabel(
  scope: ExportScope,
  exact: number,
  meshes: number
): string {
  const left = [
    ...(scope.hiddenExcluded > 0 ? [`${scope.hiddenExcluded} hidden`] : []),
    `${meshes} mesh ${meshes === 1 ? 'reference' : 'references'}`
  ].join(', ');
  return `${scope.hiddenExcluded > 0 ? 'visible ' : ''}exact bodies (${exact}, ${left} left out)`;
}

/**
 * What STEP and IGES write of `scope`. `isMeshReference` reads the model's
 * representation: a body it does not know (one Assemble draws from a part's
 * own row) is the exact writer's to decide, as before.
 */
export function exactExportScope(
  scope: ExportScope,
  isMeshReference: (bodyId: BodyId) => boolean,
  bodyName: (bodyId: BodyId) => string
): ExactExportScope {
  const bodyIds: BodyId[] = [];
  const meshReferenceIds: BodyId[] = [];
  for (const bodyId of scope.bodyIds as BodyId[])
    (isMeshReference(bodyId) ? meshReferenceIds : bodyIds).push(bodyId);
  const names = meshReferenceIds.map(bodyName);
  const none = bodyIds.length === 0 && meshReferenceIds.length > 0;
  return {
    bodyIds,
    meshReferenceIds,
    meshReferenceNames: names,
    note: none ? null : meshReferenceOmissionMessage(names),
    unavailableReason: none ? meshReferenceOnlyMessage(names) : null,
    scopeLabel:
      !none && meshReferenceIds.length > 0 && !scope.selection
        ? exactScopeLabel(scope, bodyIds.length, meshReferenceIds.length)
        : null
  };
}

/** What the File menu, palette and compact controls show of `exact`. */
export function exactExportControls(
  exact: ExactExportScope | null
): ExactExportControls | null {
  return exact && (exact.unavailableReason || exact.note || exact.scopeLabel)
    ? {
        unavailableReason: exact.unavailableReason,
        note: exact.note,
        scopeLabel: exact.scopeLabel
      }
    : null;
}

/**
 * Whether a scoped body is a mesh reference, read from the representation
 * its file would be written from. F06: a body Assemble draws from a part's
 * own row is that row's built body; while the row is not built, the body
 * the part was made from, since a mesh reference is one in every row. A
 * pinned exact body stays exact, so the kernel still refuses its export.
 */
export function scopedMeshReference(
  document: ProjectDocument,
  draw: AssemblyRowDraw,
  rowDocument: (rowId: string) => ProjectDocument | null | undefined
): (bodyId: BodyId) => boolean {
  const own = (source: ProjectDocument, bodyId: BodyId) =>
    ownEntry(source.derived.bodyRepresentations, bodyId);
  return (bodyId) => {
    const part = draw.fromRow.get(bodyId);
    if (!part) return own(document, bodyId)?.meshReference === true;
    const row =
      part.pending || part.rowBodyId === null ? null : rowDocument(part.rowId);
    const shown = row && part.rowBodyId ? own(row, part.rowBodyId) : undefined;
    return (
      (shown ?? own(document, part.componentBodyId))?.meshReference === true
    );
  };
}

/**
 * F06: what STEP and IGES of a built configuration row write, before the
 * export: every body the row shows (`documentExportBodies` in the kernel),
 * split as the worker splits it (`exactRowExportBodies`).
 */
export function exactRowExportScope(row: ProjectDocument): ExactExportScope {
  const hidden = getParameterHiddenBodyIds(row);
  return exactExportScope(
    exportScope(
      exportScopeBodies(
        row,
        NO_ROW_DRAW,
        (bodyId) => hidden.has(bodyId),
        () => false
      ),
      null
    ),
    (bodyId) =>
      ownEntry(row.derived.bodyRepresentations, bodyId)?.meshReference === true,
    (bodyId) => exportScopeBodyName(row, NO_ROW_DRAW, bodyId)
  );
}

/**
 * F06: STEP and IGES of a configuration row the active scope does not
 * list. The kernel lists that row's bodies once built; its mesh references
 * are split off here, by the same rule, and named after the export.
 */
export function exactRowExportBodies(
  bodies: readonly { bodyId: BodyId; name: string; meshReference?: boolean }[]
): { bodyIds: BodyId[]; omittedMeshReferences: string[] } {
  const exact = bodies.filter((body) => body.meshReference !== true);
  const meshes = bodies.filter((body) => body.meshReference === true);
  if (exact.length === 0 && meshes.length > 0)
    throw new Error(meshReferenceOnlyMessage(meshes.map((body) => body.name)));
  return {
    bodyIds: exact.map((body) => body.bodyId),
    omittedMeshReferences: meshes.map((body) => body.name)
  };
}
