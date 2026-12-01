import type { ConfigurationRowBuild } from '@openzcad/document-core';
import type { ConfigurationRowDisplay } from '@openzcad/kernel-adapter/exact';
import type { GeometryReadyState, ProjectDocument } from '@openzcad/shared';
import { workerOutage } from '../backgroundWork';
import { failedFeaturesOf } from '../configurationRowHealth';
import {
  failedHistoryExportBodies,
  failedHistoryFeatures
} from '../failedHistoryExport';
import type { DrawingRowBuild } from './rowBuild';
import type { RowBodies } from './rowBodies';

/**
 * Row `rowId` of `document` built once by the one row build, with its
 * status and display geometry from that build
 * (`ExactKernelAdapter.configurationRowBuild`).
 */
export type RequestRowDisplay = (
  document: ProjectDocument,
  rowId: string,
  signal: AbortSignal
) => Promise<ConfigurationRowDisplay>;

/** Numbers each row build this page reads (`DrawingRowGeometry.buildId`). */
let builds = 0;

/**
 * F06 (#2463): a configuration row as Draw reads it: built once by the one
 * row build an export and an interference check run (`withRowBuild`), its
 * status (built, a stand-in, or failed with the step and the reason) and
 * its display geometry both read from that one build. Draw classifies
 * nothing itself, so a row an export refuses (a linked sheet that cannot
 * follow the row's moved edge, say) draws and weighs nothing; and no font
 * can land between a row's status and its geometry. Each answer carries a
 * build identity of its own (`buildId`). Loaded on Draw's request, never in
 * the entry chunk.
 *
 * Only a cancelled build, one the worker could not take, or a solver that
 * failed this moment rejects: none of them is the row's answer.
 */
export async function evaluateDrawingRow(
  document: ProjectDocument,
  rowId: string,
  request: RequestRowDisplay,
  signal: AbortSignal
): Promise<DrawingRowBuild> {
  const landed = await request(document, rowId, signal);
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
  builds += 1;
  const read = drawingRowBuildOf(
    landed.kind === 'stand-in'
      ? {
          kind: 'stand-in',
          row: landed.row,
          built: landed.geometry,
          waiting: landed.waiting
        }
      : { kind: 'built', row: landed.row, built: landed.geometry }
  );
  if (read.kind === 'failed') return read;
  return { ...read, built: { ...read.built, buildId: `row-build-${builds}` } };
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
