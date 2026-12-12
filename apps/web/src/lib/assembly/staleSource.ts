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
  type ProjectDocument
} from '@openzcad/shared';

/**
 * #2185: why a part's source has no live geometry in Assemble.
 *
 * - `deleted`: its body is no longer in the model.
 * - `failed`: its body is still authored, but a feature that builds it (or a
 *   body made from it) did not rebuild. Repairing that feature brings the
 *   same part back, joints and all.
 * - `unresolved`: neither (a suppressed source, say): the source is stale.
 */
export type AssemblyStaleSource =
  | { kind: 'deleted' }
  | { kind: 'failed'; featureId: FeatureId; featureName: string }
  | { kind: 'unresolved' };

export function assemblyStaleSource(
  document: ProjectDocument,
  bodyId: BodyId
): AssemblyStaleSource {
  if (!findBodyNode(document, bodyId)) return { kind: 'deleted' };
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
    if (feature && !isFeatureSuppressed(feature))
      return {
        kind: 'failed',
        featureId: feature.featureId,
        featureName: feature.name.trim() || 'Its source feature'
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
        title: `${stale.featureName} failed to rebuild. Repair it in Build to bring this part back.`
      };
    case 'unresolved':
      return {
        label: 'Stale source',
        title: 'Its source body no longer resolves.'
      };
  }
}
