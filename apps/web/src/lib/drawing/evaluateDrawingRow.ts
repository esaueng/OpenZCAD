import type { ConfigurationRowBuild } from '@openzcad/document-core';
import type { DrawRowResult } from '@openzcad/kernel-adapter/exact';
import type { GeometryReadyState, ProjectDocument } from '@openzcad/shared';
import { workerOutage } from '../backgroundWork';
import { failedFeaturesOf } from '../configurationRowHealth';
import {
  failedHistoryExportBodies,
  failedHistoryFeatures
} from '../failedHistoryExport';
import type { DrawingRowBuild, DrawingRowGeometry } from './rowBuild';
import type { RowBodies } from './rowBodies';

/**
 * F06 (#2463): what Draw reads of row `rowId` from the worker's one build
 * of it (`drawConfigurationRow`): its status as an export classifies it,
 * and, when it builds, everything its views draw, all of that one build. A
 * failed row is read as it is, with nothing else. A solver that failed this
 * moment is no answer of the row: it throws as the worker being away does.
 */
export function readDrawRow(
  result: DrawRowResult,
  rowId: string
): DrawingRowBuild {
  if (result.kind === 'failed') {
    if (result.transient) throw workerOutage(result.reason);
    return {
      kind: 'failed',
      rowId,
      stage: result.stage,
      reason: result.reason,
      error: Object.assign(
        new Error(result.reason),
        result.sketchId ? { sketchId: result.sketchId } : {},
        result.status ? { status: result.status } : {}
      )
    };
  }
  const read = drawingRowBuildOf(
    result.kind === 'stand-in'
      ? {
          kind: 'stand-in',
          row: result.row,
          built: result.geometry,
          waiting: result.waiting
        }
      : { kind: 'built', row: result.row, built: result.geometry }
  );
  if (read.kind === 'failed') return read;
  return {
    ...read,
    built: {
      ...read.built,
      tessellations: result.tessellations,
      ...(result.tessellationError !== undefined
        ? { tessellationError: result.tessellationError }
        : {}),
      sections: result.sections,
      mass: result.mass
    }
  };
}

/**
 * The bodies, and #2382 the bodies and features that failed, of one row
 * build's display geometry, from the build's own record.
 */
export function drawingRowBuildOf(
  result: ConfigurationRowBuild<GeometryReadyState>
): ConfigurationRowBuild<DrawingRowGeometry> {
  if (result.kind === 'failed') return result;
  const ready = result.built;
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
  const built: DrawingRowGeometry = {
    bodies,
    failedBodies,
    failedFeatures: failedHistoryFeatures(ready.featureWarnings).map(
      (entry) => entry.featureName
    ),
    standInFeatures: failedFeaturesOf(ready.featureWarnings),
    tessellations: {},
    sections: {},
    mass: {}
  };
  return result.kind === 'stand-in'
    ? { ...result, built }
    : { ...result, built };
}
