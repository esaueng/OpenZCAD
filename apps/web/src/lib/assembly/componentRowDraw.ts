import {
  assemblyRowDraw,
  assemblyRowDrawnParts,
  type AssemblyRowDraw
} from '@openzcad/document-core';
import type { BodyRepresentation, ProjectDocument } from '@openzcad/shared';
import type { ConfigurationRowGeometry } from '../configurationRowGeometry';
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
 * F06: what Assemble draws for parts that show another configuration.
 * `swaps` maps the live body a part stands for to that row's body, drawn at
 * the part's place, or to null when the row does not build it (suppressed,
 * hidden or consumed there, or the row failed). `added` holds a part's row
 * body when the active row builds no body for it at all. `draw` says which
 * live bodies the viewport leaves out (`rowDrawnHiddenBodyIds`).
 *
 * A part pinned to a row whose build failed is never drawn from the model
 * as it is: the active row's geometry is not that row's. It is left out of
 * the view and listed in `unavailable`, with the row's failure, for the
 * part's own status. Membership is read from the current assembly, never
 * from the cached row, which only lends its geometry.
 */
export interface AssemblyComponentRows {
  swaps: Map<string, BodyRepresentation | null>;
  added: BodyRepresentation[];
  draw: AssemblyRowDraw;
  unavailable: Map<string, AssemblyUnavailablePart>;
}

export const NO_COMPONENT_ROWS: AssemblyComponentRows = {
  swaps: new Map(),
  added: [],
  draw: NO_ROW_DRAW,
  unavailable: new Map()
};

export function assemblyComponentRows(
  document: ProjectDocument,
  geometry: ConfigurationRowGeometry
): AssemblyComponentRows {
  if (geometry.builds.size === 0 && geometry.errors.size === 0)
    return NO_COMPONENT_ROWS;
  const swaps = new Map<string, BodyRepresentation | null>();
  const added: BodyRepresentation[] = [];
  const unavailable = new Map<string, AssemblyUnavailablePart>();
  // `assemblyRowDrawnParts` decides what each part draws; an export reads
  // the same answer (`exportDraw`), so a file cannot differ from this.
  const parts = assemblyRowDrawnParts(
    document,
    (rowId) => geometry.builds.get(rowId)?.document
  ).flatMap((part) => {
    if (!part.pending) return [part];
    // `errors` holds only rows refused for the model as it stands.
    const error = geometry.errors.get(part.rowId);
    if (error === undefined) return [];
    unavailable.set(part.componentId, {
      rowId: part.rowId,
      rowName: part.rowName,
      failure: geometry.failures?.get(part.rowId) ?? {
        stage: 'build',
        reason: error
      }
    });
    // Drawn as the row shows nothing for it: left out, never the model's.
    return [{ ...part, pending: false, rowBodyId: null }];
  });
  for (const part of parts) {
    const shown =
      part.rowBodyId !== null
        ? geometry.builds.get(part.rowId)?.document.derived.bodyRepresentations[
            part.rowBodyId
          ]
        : undefined;
    if (part.liveBodyId !== null)
      swaps.set(
        part.liveBodyId,
        shown ? { ...shown, bodyId: part.liveBodyId } : null
      );
    else if (shown) added.push(shown);
  }
  return { swaps, added, draw: assemblyRowDraw(parts), unavailable };
}
