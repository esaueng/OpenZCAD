import type {
  ConfigurationRowBuild,
  ConfigurationRowBuildStage
} from '@openzcad/document-core';
import type {
  FeatureId,
  FeatureWarning,
  GeometryReadyState,
  ProjectDocument
} from '@openzcad/shared';
import { workerOutage } from './backgroundWork';
import type {
  ConfigurationRowAnswer,
  ConfigurationRowGeometry
} from './configurationRowGeometry';

/**
 * F06 (#2463, PR 2): each configuration row's health, read at edit time
 * rather than at export. A row is built through the one row build
 * (`buildConfigurationRowWith`) and lands as one of three things: it
 * builds, it builds as a stand-in (a feature failed in it, or it waited on a
 * font or a source), or it fails to apply, solve or build, with a reason
 * and no geometry. The configuration table shows which, and Assemble names
 * it on a part pinned to the row.
 *
 * This module, the background check (`rowValidation`) and the hooks that
 * run them load with the configuration rows' own chunk
 * (`ConfigurationRowsHost`), and the wording
 * (`configurationRowHealthWords`) on its own, so none sits in the entry
 * chunk.
 */

/** Why a row failed: the step, its words, and the sketch it names, if any. */
export interface ConfigurationRowFailure {
  stage: ConfigurationRowBuildStage;
  reason: string;
  /** The sketch whose solve failed (`stage: 'solve'`). */
  sketchId?: string;
  /** That sketch's solve status, as the sketch panel words it. */
  status?: string;
}

/** A feature a stand-in row could not build. */
export interface ConfigurationRowFailedFeature {
  featureId: FeatureId;
  name: string;
  message: string;
}

export type ConfigurationRowHealth =
  | { kind: 'ok' }
  | {
      kind: 'stand-in';
      /** It waited on a font or a source: another try may settle it. */
      waiting: boolean;
      features: ConfigurationRowFailedFeature[];
    }
  | { kind: 'failed'; failure: ConfigurationRowFailure }
  /** Being checked for the model as it now stands. */
  | { kind: 'checking' }
  /**
   * Not built in the background. With a `reason`, it could not be: the
   * geometry worker went down while it was being built, so it is not built
   * again for the model as it stands (it may be what took the worker down).
   */
  | { kind: 'unchecked'; reason?: string };

/**
 * Builds a row and reads its health. Only a cancelled build, or one the
 * worker could not take at all, rejects: neither is the row's answer.
 */
export type EvaluateRowHealth = (
  document: ProjectDocument,
  rowId: string,
  signal: AbortSignal
) => Promise<ConfigurationRowHealth>;

/** The failure a failed row build carries, as the table words it. */
export function configurationRowFailureOf(
  result: Extract<ConfigurationRowBuild<unknown>, { kind: 'failed' }>
): ConfigurationRowFailure {
  const error = result.error as
    { sketchId?: unknown; status?: unknown } | null | undefined;
  const sketchId =
    error && typeof error === 'object' && typeof error.sketchId === 'string'
      ? error.sketchId
      : undefined;
  const status =
    error && typeof error === 'object' && typeof error.status === 'string'
      ? error.status
      : undefined;
  return {
    stage: result.stage,
    reason: result.reason,
    ...(sketchId ? { sketchId } : {}),
    ...(status ? { status } : {})
  };
}

/**
 * #2552: the worker's answer for row `rowId` (`drawConfigurationRow`) as a
 * row build: built, stand-in or failed exactly as STEP export classifies
 * it, whoever reads it (Assemble, View, the row's health, Draw). A failed
 * row keeps its step, reason and the sketch it names. A solver that failed
 * this moment is no answer of the row: it throws as the worker being away
 * does, so the row is tried again rather than shown failed.
 */
export function rowBuildOfAnswer(
  answer: ConfigurationRowAnswer,
  rowId: string
): ConfigurationRowBuild<GeometryReadyState> {
  switch (answer.kind) {
    case 'failed':
      if (answer.transient) throw workerOutage(answer.reason);
      return {
        kind: 'failed',
        rowId,
        stage: answer.stage,
        reason: answer.reason,
        error: Object.assign(
          new Error(answer.reason),
          answer.sketchId ? { sketchId: answer.sketchId } : {},
          answer.status ? { status: answer.status } : {}
        )
      };
    case 'stand-in':
      return {
        kind: 'stand-in',
        row: answer.row,
        built: answer.geometry,
        waiting: answer.waiting
      };
    case 'built':
      return { kind: 'built', row: answer.row, built: answer.geometry };
  }
}

/** The features a build's own record says failed or were refused. */
export function failedFeaturesOf(
  warnings: readonly FeatureWarning[] | undefined
): ConfigurationRowFailedFeature[] {
  const seen = new Set<FeatureId>();
  const features: ConfigurationRowFailedFeature[] = [];
  for (const warning of warnings ?? [])
    if (
      (warning.kind === 'build-failed' || warning.kind === 'refusal') &&
      !seen.has(warning.featureId)
    ) {
      seen.add(warning.featureId);
      features.push({
        featureId: warning.featureId,
        name: warning.featureName,
        message: warning.message
      });
    }
  return features;
}

/** A row build's health: built, stand-in (with its features) or failed. */
export function rowHealthFromBuild(
  result: ConfigurationRowBuild<Pick<GeometryReadyState, 'featureWarnings'>>
): ConfigurationRowHealth {
  switch (result.kind) {
    case 'built':
      return { kind: 'ok' };
    case 'stand-in':
      return {
        kind: 'stand-in',
        waiting: result.waiting,
        features: failedFeaturesOf(result.built.featureWarnings)
      };
    case 'failed':
      return { kind: 'failed', failure: configurationRowFailureOf(result) };
  }
}

/**
 * A row's health as Assemble's or View's own row build has it, for the
 * model as it now stands: those rows are not built again to check them.
 * A row in `errors` without a failure of its own was not built at all (the
 * worker could not take it): it is still `checking`, never failed.
 */
export function rowHealthFromDisplay(
  geometry: Pick<
    ConfigurationRowGeometry,
    'builds' | 'failures' | 'contentKey'
  >,
  rowId: string
): ConfigurationRowHealth {
  const failure = geometry.failures?.get(rowId);
  if (failure) return { kind: 'failed', failure };
  const build = geometry.builds.get(rowId);
  if (
    !build ||
    geometry.contentKey === '' ||
    build.contentKey !== geometry.contentKey
  )
    return { kind: 'checking' };
  return build.standIn
    ? {
        kind: 'stand-in',
        waiting: build.waiting,
        features: failedFeaturesOf(build.document.derived.featureWarnings)
      }
    : { kind: 'ok' };
}
