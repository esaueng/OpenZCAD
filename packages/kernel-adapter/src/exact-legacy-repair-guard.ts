/**
 * Which hash-only edge picks may be upgraded by the legacy repair (review of
 * #2504, the owner's coarse guard).
 *
 * The legacy repair names the edge a stored hash resolves to now, on the
 * lineage's word. A Subtract of several tools publishes edge names (#2282)
 * that `main` never had, and a re-placed Move can bring another edge under a
 * stored hash; only the session's record of the pre-edit build can rule that
 * out, and a cold adapter has none. So a pick whose target body has such a
 * Subtract anywhere in its history is never upgraded, and stays hash-only as
 * it was on `main`. A pick made on a named edge stores its name and never
 * needs the repair.
 *
 * The guard reads the feature graph, not edge names: a later feature can
 * republish a name under its own id, but it cannot hide the Subtract from
 * the history. It is deliberately coarse. Every body a contributing feature
 * mentions anywhere in its data counts as an input, so an unfamiliar feature
 * kind widens the history rather than cutting it.
 */
import { listFeaturesInOrder } from '@openzcad/document-core';
import type {
  BodyId,
  FeatureId,
  FeatureNode,
  ProjectDocument
} from '@openzcad/shared';

/** Whether `feature` is a Subtract of three or more operands. */
function isMultiToolSubtract(feature: FeatureNode): boolean {
  const data = feature.data;
  return (
    data.featureKind === 'boolean' &&
    data.operation === 'subtract' &&
    data.targetBodyIds.length > 2
  );
}

/** Every known body id the value mentions, at any depth. */
function mentionedBodies(
  value: unknown,
  known: ReadonlySet<string>,
  into: Set<BodyId>
): void {
  if (typeof value === 'string') {
    if (known.has(value)) into.add(value as BodyId);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) mentionedBodies(entry, known, into);
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      mentionedBodies(entry, known, into);
    }
  }
}

/**
 * Whether the body `bodyId` holds when `featureId` builds descends, through
 * any chain of earlier features, from a Subtract of three or more operands.
 * A feature missing from the order counts as descending, so the repair is
 * withheld rather than guessed.
 */
export function descendsFromMultiToolSubtract(
  document: ProjectDocument,
  featureId: FeatureId,
  bodyId: BodyId
): boolean {
  const features = listFeaturesInOrder(document);
  const index = features.findIndex(
    (feature) => feature.featureId === featureId
  );
  if (index < 0) return true;
  const known = new Set<string>(document.bodyOrder);
  for (const feature of features) {
    if (feature.bodyId !== undefined) known.add(feature.bodyId);
  }
  const lineage = new Set<BodyId>([bodyId]);
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const feature = features[earlier]!;
    const mentioned = new Set<BodyId>();
    mentionedBodies(feature.data, known, mentioned);
    if (feature.bodyId !== undefined) mentioned.add(feature.bodyId);
    // A feature contributes when it publishes a body in the history: its
    // own result, a split's second half, a copy's stamps, or the body an
    // in-place feature rewrites. Every body it mentions is then an input.
    const contributes = [...mentioned].some((id) => lineage.has(id));
    if (!contributes) continue;
    if (isMultiToolSubtract(feature)) return true;
    for (const id of mentioned) lineage.add(id);
  }
  return false;
}
