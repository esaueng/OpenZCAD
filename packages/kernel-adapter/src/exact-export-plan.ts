import type { BodyId } from '@openzcad/shared';
import type { ActiveRowOverride, RowSubstitution } from './row-substitution';

/**
 * #2097, #2102, F06: what a STEP or IGES export of a document writes, as
 * one plan. The exporters write a plan's `bodyIds` and refuse with its
 * `refusal` (`RemusKernelAdapter.exportExact`), and the app reads the same
 * plan before the export (`planExactExport`), so a control and the file it
 * makes cannot disagree. This module holds what both sides share and no
 * kernel code; the app reads its types alone, and every sentence it
 * shows comes in the plan.
 */

/** What to export: the open document's own row, or another one. */
export interface ExactExportTarget {
  /**
   * A configuration row other than the active one, as an opaque id: the
   * document with that row active and every assembly part following it,
   * as View draws it (`documentForConfigurationExport`), written whole.
   * Null (or the active row's id, or a row the table no longer has) is
   * the document as it stands, each assembly part's own pin included.
   */
  rowId: string | null;
  /**
   * The active row's scope, in order: the selection, or the bodies shown.
   * Omitted, every body the document shows. Ignored for another row.
   */
  bodyIds?: readonly BodyId[];
  /**
   * #2463: the parts the user chose, for this export only, to write using
   * the active configuration instead of a pinned row that cannot be built.
   * Only those that would otherwise refuse the export are substituted
   * (`ExactExportPlan.substitutions`). Ignored for another row, whose file
   * keeps no part's pin.
   */
  activeRowFor?: readonly ActiveRowOverride[];
}

/** What STEP and IGES of an {@link ExactExportTarget} write. */
export interface ExactExportPlan {
  /** The bodies the file holds, in scope order. */
  bodyIds: BodyId[];
  /**
   * The mesh references in scope, by name: they have no exact solid, so
   * the file leaves them out and the export says so. A refusal because the
   * scope holds nothing else names them too (#2460); every other refusal
   * names none.
   */
  meshReferences: string[];
  /**
   * What the export says of `meshReferences` before and after it runs
   * (`meshReferenceOmissionMessage`), or null for none.
   */
  note: string | null;
  /** Why there is no file to write, or null. */
  refusal: string | null;
  /** The exported row's name, for another row than the active one. */
  rowName: string | null;
  /**
   * #2254, #2255: what the failures of the build the file is written from
   * keep out of it or mark in it, read by the caller's
   * `ExactExportPlanOptions.failures`. Absent without a reader, and on a
   * refusal.
   */
  failures?: ExactExportFailures;
  /**
   * Set when a build behind the plan held a failure of this device's
   * moment rather than of the document: an import source that could not
   * be read yet (offline, a stalled download) or a text font still
   * loading. The plan holds for this read only; a cache must not keep it.
   */
  transient?: true;
  /**
   * #2463: on a refusal, the parts pinned to a row that cannot be built
   * which the user may choose to export using the active configuration
   * instead (`ExactExportTarget.activeRowFor`). Absent when none may.
   */
  substitutable?: readonly RowSubstitution[];
  /**
   * #2463: the parts this plan writes using the active configuration, as
   * the target chose; the file records each (`rowSubstitutionLines`).
   */
  substitutions?: readonly RowSubstitution[];
}

/**
 * #2254, #2255: what an export owes a note for beyond its bodies, counted
 * over the exact build the file is written from.
 */
export interface ExactExportFailures {
  /**
   * Bodies in scope a failed feature keeps out of the file: one standing in
   * for a failed step, one a failed feature built nothing for, and an
   * assembly part its own configuration row failed to build.
   */
  heldOut: number;
  /** Written bodies built from last-valid sketch geometry. */
  stale: number;
  /** What the export says of both, before and after it runs; null for none. */
  note: string | null;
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

/** Why STEP and IGES have nothing to write: every body is a mesh reference. */
export function meshReferenceOnlyMessage(names: readonly string[]): string {
  return names.length === 1
    ? `STEP and IGES need an exact solid, and ${quotedList(names)} is a mesh reference. Export it ${MESH_ROUTE}.`
    : `STEP and IGES need an exact solid, and every body in scope is a mesh reference (${quotedList(names)}). Export them ${MESH_ROUTE}.`;
}

/** Why STEP and IGES have nothing to write: no body in scope at all. */
export const EXACT_EXPORT_EMPTY_MESSAGE = 'Show a body before exporting.';

/**
 * Why another row's STEP and IGES cannot be written: the row could not be
 * applied to the model or built. A message that already names the row
 * (`Configuration "Wide": …`) is said as it is.
 */
export function exactExportRowRefusal(rowName: string, error: string): string {
  return error.startsWith(`Configuration "${rowName}"`)
    ? error
    : `Configuration “${rowName}” cannot be exported: ${error}`;
}
