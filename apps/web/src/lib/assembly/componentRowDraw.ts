import {
  assemblyRowDraw,
  assemblyRowDrawnParts,
  type AssemblyBomRowPart
} from '@openzcad/document-core';
import type {
  DerivedBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import type { ConfigurationRowGeometry } from '../configurationRowGeometry';
import type { ConfigurationRowHealth } from '../configurationRowHealth';
import { rowFailureReader } from '../modelExportScope';
import {
  NO_COMPONENT_ROWS,
  ownRowBodies,
  type AssemblyComponentRows,
  type AssemblyRowFailedPart,
  type AssemblyUnavailablePart
} from './componentRows';

export {
  NO_COMPONENT_ROWS,
  type AssemblyComponentRows,
  type AssemblyRowFailedPart,
  type AssemblyUnavailablePart
} from './componentRows';

/**
 * F06: what Assemble draws for each part pinned to another configuration
 * (`AssemblyComponentRows`). A part whose row is known to have failed,
 * from Assemble's own build or from the background check of the model as
 * it stands (`health`), is `unavailable`; one whose row has no build yet
 * is `checking`; both are left out, never drawn from the active row.
 * Membership is read from the current assembly, never from the cached row,
 * which only lends its geometry. Runs in the configuration rows' own chunk
 * (`ConfigurationRowsHost`).
 */
export function assemblyComponentRows(
  document: ProjectDocument,
  geometry: Pick<
    ConfigurationRowGeometry,
    'builds' | 'failures' | 'contentKey'
  >,
  /** Each row's health for the model as it stands (the table's answer). */
  health?: ReadonlyMap<string, ConfigurationRowHealth>
): AssemblyComponentRows {
  const swaps = new Map<string, DerivedBodyRepresentation | null>();
  const added: DerivedBodyRepresentation[] = [];
  const unavailable = new Map<string, AssemblyUnavailablePart>();
  const rowFailed = new Map<string, AssemblyRowFailedPart>();
  const checking = new Set<string>();
  // Only a build of the model as it stands is drawn: one kept from before
  // an edit is not this model's row, and a row the check found failing for
  // this model is not drawn from any build.
  const current = (rowId: string) => {
    const build = geometry.builds.get(rowId);
    if (
      !build ||
      geometry.contentKey === '' ||
      build.contentKey !== geometry.contentKey ||
      health?.get(rowId)?.kind === 'failed'
    )
      return undefined;
    return build.document;
  };
  // `assemblyRowDrawnParts` decides what each part draws; an export reads
  // the same answer (`exportDraw`), so a file cannot differ from this.
  // #3196: a built row that shows nothing for a part because a feature
  // failed there says so from that row's own record, as an export does.
  const parts = assemblyRowDrawnParts(
    document,
    current,
    undefined,
    rowFailureReader()
  ).map((part) => {
    if (!part.pending) {
      if (part.rowFailure)
        rowFailed.set(part.componentId, {
          rowId: part.rowId,
          rowName: part.rowName,
          ...part.rowFailure
        });
      return part;
    }
    // `failures` holds only rows whose build failed for the model as it
    // stands; a row the worker could not take is still being built.
    const answer = health?.get(part.rowId);
    const failure =
      geometry.failures?.get(part.rowId) ??
      (answer?.kind === 'failed' ? answer.failure : undefined);
    if (failure)
      unavailable.set(part.componentId, {
        rowId: part.rowId,
        rowName: part.rowName,
        failure
      });
    else checking.add(part.componentId);
    // Drawn as the row shows nothing for it: left out, never the model's.
    return { ...part, pending: false, rowBodyId: null };
  });
  if (parts.length === 0) return NO_COMPONENT_ROWS;
  const bom = new Map<string, AssemblyBomRowPart>();
  for (const part of parts) {
    const built =
      part.rowBodyId !== null ? (current(part.rowId) ?? null) : null;
    // #2856: a clean build that waits on nothing shows what the row builds.
    const build = built ? geometry.builds.get(part.rowId) : undefined;
    bom.set(part.componentId, {
      rowId: part.rowId,
      rowName: part.rowName,
      bodyId: built ? part.rowBodyId : null,
      document: built,
      ...(build && !build.standIn && !build.waiting
        ? { settledContentKey: build.contentKey }
        : {})
    });
  }
  const shownFor = (part: (typeof parts)[number]) =>
    (part.rowBodyId !== null
      ? current(part.rowId)?.derived.bodyRepresentations[part.rowBodyId]
      : undefined) ?? null;
  const draw = assemblyRowDraw(parts);
  for (const part of parts) {
    // #2808: drawn as its own body, the live one left to the parts sharing it.
    if (draw.shared.has(part.componentId)) continue;
    const shown = shownFor(part);
    if (part.liveBodyId !== null)
      swaps.set(
        part.liveBodyId,
        shown ? { ...shown, bodyId: part.liveBodyId } : null
      );
    else if (shown) added.push(shown);
  }
  const byId = new Map(parts.map((part) => [part.componentId, part]));
  return {
    swaps,
    added,
    ...ownRowBodies(draw, (componentId) => shownFor(byId.get(componentId)!)),
    draw,
    unavailable,
    rowFailed,
    checking,
    bom
  };
}
