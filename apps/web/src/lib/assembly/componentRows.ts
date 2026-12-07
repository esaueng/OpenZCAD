import {
  assemblyRowDraw,
  assemblyRowDrawnParts,
  type AssemblyBomRowPart,
  type AssemblyRowDraw
} from '@openzcad/document-core';
import type {
  DerivedBodyRepresentation,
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
 * F06: what Assemble draws for parts that show another configuration.
 * `swaps` maps the live body a part stands for to that row's body, drawn at
 * the part's place, or to null when the row does not build it (suppressed,
 * hidden or consumed there, or the row failed). `added` holds a part's row
 * body when the active row builds no body for it at all. `draw` says which
 * live bodies the viewport leaves out (`rowDrawnHiddenBodyIds`).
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
  draw: AssemblyRowDraw;
  unavailable: Map<string, AssemblyUnavailablePart>;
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
  draw: NO_ROW_DRAW,
  unavailable: new Map(),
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
  return {
    swaps: new Map(
      parts.flatMap((part) =>
        part.liveBodyId === null ? [] : [[part.liveBodyId, null] as const]
      )
    ),
    added: [],
    draw: assemblyRowDraw(parts),
    unavailable: new Map(),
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
