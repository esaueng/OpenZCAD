import {
  findBodyNode,
  findFeature,
  getParameterHiddenBodyIds,
  type AssemblyRowDraw
} from '@openzcad/document-core';
import { ownEntry, type BodyId, type ProjectDocument } from '@openzcad/shared';
import {
  emptyExportMessage,
  exportScope,
  type ExportScope
} from './exportScope';
import {
  NO_ROW_DRAW,
  exportRowDraw,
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

/**
 * Whether a scoped body is a mesh reference, or the configuration row
 * whose build has to say: an imported mesh no build has read yet may have
 * closed into an exact solid or stayed a reference.
 */
export type MeshReferenceRead = boolean | { buildingRow: string };

/** Why STEP and IGES wait: a row whose build says what they write. */
export function exactExportBuildingMessage(rowName: string): string {
  return `Building configuration “${rowName}” — try again in a moment.`;
}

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
 * representation (`scopedMeshReference`). While it names a row still to
 * build, STEP and IGES wait for it, saying so, rather than guess a body
 * exact and have the kernel refuse the whole file.
 */
export function exactExportScope(
  scope: ExportScope,
  isMeshReference: (bodyId: BodyId) => MeshReferenceRead,
  bodyName: (bodyId: BodyId) => string
): ExactExportScope {
  const bodyIds: BodyId[] = [];
  const meshReferenceIds: BodyId[] = [];
  let building: string | null = null;
  for (const bodyId of scope.bodyIds as BodyId[]) {
    const read = isMeshReference(bodyId);
    if (typeof read === 'object') building ??= read.buildingRow;
    else (read ? meshReferenceIds : bodyIds).push(bodyId);
  }
  if (building !== null)
    return {
      bodyIds,
      meshReferenceIds,
      meshReferenceNames: meshReferenceIds.map(bodyName),
      note: null,
      unavailableReason: exactExportBuildingMessage(building),
      scopeLabel: null
    };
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
 * own row is that row's built body. While that row is not built, any build
 * of the body the part was made from says, since an imported mesh closes
 * into a solid, or does not, alike in every row. Without one (the active
 * row suppresses it and no row is built), its source decides: a body no
 * mesh import made is exact, and a mesh import waits for the row. A pinned
 * exact body stays exact, so the kernel still refuses its export.
 */
export function scopedMeshReference(
  document: ProjectDocument,
  draw: AssemblyRowDraw,
  rowDocument: (rowId: string) => ProjectDocument | null | undefined
): (bodyId: BodyId) => MeshReferenceRead {
  const own = (source: ProjectDocument, bodyId: BodyId) =>
    ownEntry(source.derived.bodyRepresentations, bodyId);
  return (bodyId) => {
    const part = draw.fromRow.get(bodyId);
    if (!part) return own(document, bodyId)?.meshReference === true;
    const row =
      part.pending || part.rowBodyId === null ? null : rowDocument(part.rowId);
    const shown = row && part.rowBodyId ? own(row, part.rowBodyId) : undefined;
    if (shown) return shown.meshReference === true;
    const built = [
      document,
      ...(document.configurations?.rows ?? []).map((entry) =>
        rowDocument(entry.id)
      )
    ]
      .map((source) => (source ? own(source, part.componentBodyId) : undefined))
      .find((representation) => representation !== undefined);
    if (built) return built.meshReference === true;
    const node = findBodyNode(document, part.componentBodyId);
    const source = node ? findFeature(document, node.featureId) : undefined;
    return source?.featureKind === 'imported-mesh'
      ? { buildingRow: part.rowName }
      : false;
  };
}

/**
 * F06: the rows whose build STEP and IGES of `document` would wait on
 * (`scopedMeshReference`'s `buildingRow`) while no row is built: a part
 * pinned to another row whose body comes from a mesh import the active row
 * does not build. Nothing else asks for those rows outside Assemble, so
 * App builds them for the export (`useConfigurationRowGeometry`), and the
 * wait ends in the row's answer rather than lasting.
 */
export function exactExportRowsToBuild(document: ProjectDocument): string[] {
  const draw = exportRowDraw(document, () => null);
  if (draw.fromRow.size === 0) return [];
  const read = scopedMeshReference(document, draw, () => null);
  const rows = new Set<string>();
  for (const [bodyId, part] of draw.fromRow)
    if (typeof read(bodyId) === 'object') rows.add(part.rowId);
  return [...rows].sort();
}

/**
 * F06: what STEP and IGES of a built configuration row write, before the
 * export: every body the row shows (`documentExportBodies` in the kernel),
 * split as the worker splits it (`exactRowExportBodies`). A row that shows
 * no body has nothing to export, said as every other export says it.
 */
export function exactRowExportScope(row: ProjectDocument): ExactExportScope {
  const hidden = getParameterHiddenBodyIds(row);
  const scope = exportScope(
    exportScopeBodies(
      row,
      NO_ROW_DRAW,
      (bodyId) => hidden.has(bodyId),
      () => false
    ),
    null
  );
  const exact = exactExportScope(
    scope,
    (bodyId) =>
      ownEntry(row.derived.bodyRepresentations, bodyId)?.meshReference === true,
    (bodyId) => exportScopeBodyName(row, NO_ROW_DRAW, bodyId)
  );
  return scope.bodyIds.length === 0
    ? { ...exact, unavailableReason: emptyExportMessage(scope) }
    : exact;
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
