import type { ConfigurationRowBuild } from '@openzcad/document-core';
import type { GeometryReadyState, ProjectDocument } from '@openzcad/shared';
import type { BuildRowGeometry } from '../configurationRowGeometry';
import { failedFeaturesOf } from '../configurationRowHealth';
import {
  failedHistoryExportBodies,
  failedHistoryFeatures
} from '../failedHistoryExport';
import type { SolveSketch } from '../sketch/parameterResolve';
import { evaluateConfigurationRow } from '../useConfigurationRowGeometry';
import type { DrawingRowBuild } from './rowBuild';
import type { RowBodies } from './rowBodies';

/**
 * F06 (#2463, PR 3): a configuration row as Draw reads it, built by the very
 * function Assemble's viewport and the row health check build it with
 * (`evaluateConfigurationRow`, the one row build): the same steps, the same
 * worker build, the same result. Draw's views on the row project and cut
 * the document it returns, and measure its bodies. Loaded on Draw's
 * request, never in the entry chunk.
 */
export async function evaluateDrawingRow(
  document: ProjectDocument,
  rowId: string,
  build: BuildRowGeometry,
  solve: SolveSketch | undefined,
  signal: AbortSignal
): Promise<DrawingRowBuild> {
  return drawingRowBuildOf(
    await evaluateConfigurationRow(document, rowId, build, signal, solve)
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
