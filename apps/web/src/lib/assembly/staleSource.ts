import {
  assemblyComponentBodyCandidates,
  findBodyNode,
  findFeature
} from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  ownEntry,
  type BodyId,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { failedFeatureIds, failureLineage } from '../featureRepair';

/**
 * #2185: why a part's source has no live geometry in Assemble.
 *
 * - `deleted`: its body is no longer in the model.
 * - `failed`: its body is still authored, and the build's own failure record
 *   says the feature that builds it (or a body made from it) failed, or was
 *   built on a step that did. It names the first failure: repairing that
 *   brings the same part back, joints and all.
 * - `unresolved`: neither (a suppressed source, or a build not known yet).
 */
export type AssemblyStaleSource =
  | { kind: 'deleted' }
  | {
      kind: 'failed';
      featureId: FeatureId;
      featureName: string;
      /**
       * #3196: the configuration row it failed in, for a part pinned to a
       * row other than the active one (that row's own failure record).
       */
      rowName?: string;
    }
  | { kind: 'unresolved' };

/**
 * `featureWarnings` is the typed record of the build `document.derived`
 * holds. Without it (a build still on its way, or one the record does not
 * describe) a missing body is no evidence of a failure: never `failed`.
 */
export function assemblyStaleSource(
  document: ProjectDocument,
  bodyId: BodyId,
  featureWarnings?: readonly FeatureWarning[]
): AssemblyStaleSource {
  if (!findBodyNode(document, bodyId)) return { kind: 'deleted' };
  const failed = failedFeatureIds(featureWarnings);
  if (failed.size === 0) return { kind: 'unresolved' };
  const lineage = failureLineage(document, failed);
  const representations = document.derived.bodyRepresentations;
  // The source first, then each body made from it, as the part resolves.
  for (const candidate of assemblyComponentBodyCandidates(
    document,
    bodyId,
    () => false
  )) {
    if (ownEntry(representations, candidate)) continue;
    const body = findBodyNode(document, candidate);
    const feature = body ? findFeature(document, body.featureId) : undefined;
    if (!feature || isFeatureSuppressed(feature)) continue;
    const first =
      lineage.get(feature.featureId) ??
      (failed.has(feature.featureId) ? feature : undefined);
    if (first)
      return {
        kind: 'failed',
        featureId: first.featureId,
        featureName: first.name.trim() || 'Its source feature'
      };
  }
  return { kind: 'unresolved' };
}

/**
 * The part row's flag for a source with no geometry, and the sentence its
 * tooltip and its details say.
 */
export function staleSourceFlag(stale: AssemblyStaleSource): {
  label: string;
  title: string;
} {
  switch (stale.kind) {
    case 'deleted':
      return {
        label: 'Body deleted',
        title: 'Its source body was deleted from the model.'
      };
    case 'failed':
      return {
        label: 'Needs repair',
        title: stale.rowName
          ? `${stale.featureName} failed to rebuild in configuration “${stale.rowName}”. Repair it there in Build to bring this part back.`
          : `${stale.featureName} failed to rebuild. Repair it in Build to bring this part back.`
      };
    case 'unresolved':
      return {
        label: 'Stale source',
        title: 'Its source body no longer resolves.'
      };
  }
}
