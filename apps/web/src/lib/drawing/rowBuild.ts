import {
  listFeaturesInOrder,
  type ConfigurationRowBuild,
  type FailedConfigurationRow
} from '@openzcad/document-core';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import {
  configurationRowFailureOf,
  type ConfigurationRowFailedFeature
} from '../configurationRowHealth';
import { describeRowHealth } from '../configurationRowHealthWords';
import type {
  DocumentMassRead,
  DrawRowRequest,
  DrawRowResult,
  DrawingBodyTessellation,
  DrawingSectionBody
} from '@openzcad/kernel-adapter/exact';
import type { RowBodies } from './rowBodies';

/**
 * F06 (#2463, PR 3): a drawing reads a configuration row other than the
 * active one from ONE build of it (`drawConfigurationRow`, in the worker),
 * by the one row build an export and an interference check run: applied,
 * its driven sketches solved, built and classified as built, a stand-in or
 * failed. Its views' outlines and cuts, the bodies their dimensions
 * measure and the bodies' mass all come from that build, in one answer. A
 * failed row draws nothing and says why, in the configuration table's words
 * (`describeRowHealth`). Nothing in Draw applies, solves or builds a row on
 * its own, or pieces a row together from separate builds.
 *
 * Loaded with Draw's own chunk, never the entry chunk.
 */

/** What a drawing reads of a row's build, beside the row's document. */
export interface DrawingRowGeometry {
  /** Every body the row builds, as `bodies` holds the active row's. */
  bodies: RowBodies;
  /**
   * #2382: the row's bodies that stand in for a feature that failed in this
   * build (`failedHistoryExportBodies`), each naming the feature.
   */
  failedBodies: ReadonlyMap<BodyId, { featureName: string }>;
  /** Every feature that failed in this build, by name, with a body or not. */
  failedFeatures: readonly string[];
  /** The same features as the row's health names them (`failedFeaturesOf`). */
  standInFeatures?: readonly ConfigurationRowFailedFeature[];
  /** Each drawn body's drawing tessellation, which plain views project. */
  tessellations: Readonly<Record<string, DrawingBodyTessellation>>;
  /** Why the tessellations could not be made, if so. */
  tessellationError?: string;
  /**
   * Each section view's cut, by its plane's key, or why it has none:
   * `missed` when the plane crosses none of its bodies (#2900). #2554:
   * `missing`, the bodies asked of it the build has no geometry for, with
   * why: left out of the cut, refusing only the views that draw one.
   */
  sections: Readonly<
    Record<
      string,
      | {
          bodies: Record<string, DrawingSectionBody>;
          missing?: Readonly<Record<string, string>>;
        }
      | {
          refusal: string;
          missed?: true;
          missing?: Readonly<Record<string, string>>;
        }
    >
  >;
  /** Each drawn body's mass properties and exact volume. */
  mass: Readonly<Record<string, DocumentMassRead>>;
}

/** A row as the one row build lands it, read for a drawing. */
export type DrawingRowBuild = ConfigurationRowBuild<DrawingRowGeometry>;

/**
 * Asks the worker for row `rowId` of `document`, built once, with what
 * `request` names of it (`drawConfigurationRow`). Only a cancelled build,
 * or one the worker could not take, rejects.
 */
export type RequestDrawRow = (
  document: ProjectDocument,
  rowId: string,
  request: DrawRowRequest,
  signal: AbortSignal
) => Promise<DrawRowResult>;

/** Said of a row view in a host that builds no other row. */
export const NO_ROW_BUILD =
  'This view shows another configuration, which cannot be built here.';

/** The row's name in the table, or its id once it is gone. */
export function rowNameOf(
  document: Pick<ProjectDocument, 'configurations'>,
  rowId: string
): string {
  return (
    document.configurations?.rows.find((row) => row.id === rowId)?.name ?? rowId
  );
}

/**
 * A failed row in the configuration table's words, led by "Failed": what
 * its views and its mass readout say in place of any geometry or number.
 */
export function failedRowMessage(
  document: ProjectDocument,
  failed: FailedConfigurationRow
): string {
  return `Failed — ${describeRowHealth(
    listFeaturesInOrder(document),
    rowNameOf(document, failed.rowId),
    { kind: 'failed', failure: configurationRowFailureOf(failed) }
  )}`;
}

/**
 * Why a row failed, in the same words less the row's name: for a sentence
 * that names the row itself (`sheetRowErrorMessage`).
 */
export function failedRowReason(
  document: ProjectDocument,
  failed: FailedConfigurationRow
): string {
  const lead = `Failed — ${rowNameOf(document, failed.rowId)}: `;
  const message = failedRowMessage(document, failed);
  return message.startsWith(lead) ? message.slice(lead.length) : message;
}

/**
 * A stand-in row in the table's words: drawn and measured as built, as
 * Assemble draws it and an export writes it, and said to be a stand-in.
 */
export function standInRowMessage(
  document: ProjectDocument,
  build: Extract<DrawingRowBuild, { kind: 'stand-in' }>
): string {
  return `Stand-in — ${describeRowHealth(
    listFeaturesInOrder(document),
    rowNameOf(document, build.row.configurations?.activeRowId ?? ''),
    {
      kind: 'stand-in',
      waiting: build.waiting,
      features: [...(build.built.standInFeatures ?? [])]
    }
  )}`;
}

/** A stand-in that waited on a font or a source: another try may differ. */
export function isWaiting(build: DrawingRowBuild): boolean {
  return build.kind === 'stand-in' && build.waiting;
}
