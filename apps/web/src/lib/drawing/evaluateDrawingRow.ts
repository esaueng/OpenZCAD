import type { ConfigurationRowBuild } from '@openzcad/document-core';
import type { ConfigurationRowStatus } from '@openzcad/kernel-adapter/exact';
import type { GeometryReadyState, ProjectDocument } from '@openzcad/shared';
import { workerOutage } from '../backgroundWork';
import type { BuildRowGeometry } from '../configurationRowGeometry';
import { failedFeaturesOf } from '../configurationRowHealth';
import {
  failedHistoryExportBodies,
  failedHistoryFeatures
} from '../failedHistoryExport';
import type { DrawingRowBuild } from './rowBuild';
import type { RowBodies } from './rowBodies';

/**
 * Row `rowId` of `document` as the one row build lands it for an export
 * (`ExactKernelAdapter.configurationRowStatus`): its status, and the
 * document it applied and solved.
 */
export type RequestRowStatus = (
  document: ProjectDocument,
  rowId: string,
  signal: AbortSignal
) => Promise<ConfigurationRowStatus>;

/**
 * F06 (#2463): a configuration row as Draw reads it. Its status (built, a
 * stand-in, or failed with the step and the reason) is the export's own,
 * from the one row build an export and an interference check run
 * (`status`): Draw classifies nothing itself, so a row an export refuses
 * (a linked sheet that cannot follow the row's moved edge, say) draws and
 * weighs nothing. A row that builds is then drawn from the document that
 * build returned (`build`, the worker's display build), whose bodies its
 * dimensions measure. Loaded on Draw's request, never in the entry chunk.
 *
 * Only a cancelled build, one the worker could not take, or a solver that
 * failed this moment rejects: none of them is the row's answer.
 */
export async function evaluateDrawingRow(
  document: ProjectDocument,
  rowId: string,
  status: RequestRowStatus,
  build: BuildRowGeometry,
  signal: AbortSignal
): Promise<DrawingRowBuild> {
  const landed = await status(document, rowId, signal);
  signal.throwIfAborted();
  if (landed.kind === 'failed') {
    // The solver failed this moment: nothing is known of the row.
    if (landed.transient) throw workerOutage(landed.reason);
    return {
      kind: 'failed',
      rowId,
      stage: landed.stage,
      reason: landed.reason,
      error: Object.assign(
        new Error(landed.reason),
        landed.sketchId ? { sketchId: landed.sketchId } : {},
        landed.status ? { status: landed.status } : {}
      )
    };
  }
  const ready = await build(landed.row, { signal });
  signal.throwIfAborted();
  return drawingRowBuildOf(
    landed.kind === 'stand-in'
      ? {
          kind: 'stand-in',
          row: landed.row,
          built: ready,
          waiting: landed.waiting
        }
      : { kind: 'built', row: landed.row, built: ready }
  );
}

/**
 * What Draw reads of one row build: a failed row as it is (no geometry), a
 * built or stand-in row with its bodies and, #2382, the bodies and
 * features that failed in it, from the build's own record.
 */
export function drawingRowBuildOf(
  result: ConfigurationRowBuild<GeometryReadyState>
): DrawingRowBuild {
  if (result.kind === 'failed') return result;
  const ready = result.built;
  // Display geometry, as Assemble draws it: measured by dimensions, never
  // weighed (the mass readout measures the row's document on its own).
  const bodies = ready.bodyRepresentations as unknown as RowBodies;
  const failedBodies = new Map(
    [
      ...failedHistoryExportBodies(
        {
          ...result.row,
          derived: {
            ...result.row.derived,
            bodyRepresentations:
              bodies as ProjectDocument['derived']['bodyRepresentations']
          }
        },
        ready.featureWarnings
      )
    ].map(([bodyId, entry]) => [bodyId, { featureName: entry.featureName }])
  );
  const built = {
    bodies,
    failedBodies,
    failedFeatures: failedHistoryFeatures(ready.featureWarnings).map(
      (entry) => entry.featureName
    ),
    standInFeatures: failedFeaturesOf(ready.featureWarnings)
  };
  return result.kind === 'stand-in'
    ? { ...result, built }
    : { ...result, built };
}
