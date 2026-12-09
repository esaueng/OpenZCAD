import { documentForConfiguration } from '@openzcad/document-core';
import {
  buildRecordIsClean,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import type {
  BuildRowGeometry,
  ConfigurationRowAnswer
} from '../lib/configurationRowGeometry';

/** A test's build of an applied configuration row, standing in for the worker's. */
export type BuildAppliedRow = (
  row: ProjectDocument,
  options: { signal: AbortSignal; background?: boolean }
) => Promise<GeometryReadyState>;

/**
 * A row built to `ready`, answered as the worker's one row build answers it
 * (`drawConfigurationRow`): a stand-in when its record is not clean or it
 * waited on a font or a source, built otherwise.
 */
export function rowAnswerOf(
  row: ProjectDocument,
  ready: GeometryReadyState
): ConfigurationRowAnswer {
  const waiting = ready.waiting === true;
  return waiting || !buildRecordIsClean(ready.featureWarnings)
    ? { kind: 'stand-in', row, waiting, geometry: ready }
    : { kind: 'built', row, waiting: false, geometry: ready };
}

const wrapped = new WeakMap<BuildAppliedRow, BuildRowGeometry>();

/**
 * `build` as the worker's row request (`BuildRowGeometry`): the row applied,
 * then built by `build` and answered (`rowAnswerOf`). The same `build` gives
 * the same request each time, so a hook that depends on it is not restarted.
 */
export function rowBuild(build: BuildAppliedRow): BuildRowGeometry {
  let request = wrapped.get(build);
  if (!request) {
    request = async (document, rowId, options) => {
      const row = documentForConfiguration(document, rowId);
      return rowAnswerOf(row, await build(row, options));
    };
    wrapped.set(build, request);
  }
  return request;
}
