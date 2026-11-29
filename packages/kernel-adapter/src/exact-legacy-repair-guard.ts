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
 *
 * Which strings are body ids is read from what features declare, never from
 * `bodyOrder` alone: a body a later feature consumed can be missing from
 * that list (a stamp of a linked copy, in a backup), and a stamp no list
 * named would cut the history at the copy (review). A body in the history
 * that no earlier feature declares holds the guard: its origin is unknown.
 */
import { listFeaturesInOrder } from '@openzcad/document-core';
import {
  transformStampBodyIds,
  type BodyId,
  type FeatureId,
  type FeatureNode,
  type ProjectDocument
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

/** A data key that holds body ids: `targetBodyId`, `stampBodyIds`, … */
const BODY_KEY = /bodyids?$/i;

/** Every string the value holds under a body-id key, at any depth. */
function declaredBodies(
  value: unknown,
  into: Set<string>,
  keyed = false
): void {
  if (typeof value === 'string') {
    if (keyed) into.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) declaredBodies(entry, into, keyed);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      declaredBodies(entry, into, keyed || BODY_KEY.test(key));
    }
  }
}

/**
 * The bodies a feature publishes, from its own data: its result, a split's
 * second half, every stamp of a linked copy, and any body node it owns.
 */
function outputsOf(
  feature: FeatureNode,
  ownedByNode: ReadonlyMap<string, readonly BodyId[]>
): BodyId[] {
  const outputs: BodyId[] = [];
  if (feature.bodyId !== undefined) outputs.push(feature.bodyId);
  const data = feature.data;
  if (data.featureKind === 'split' && data.secondBodyId !== undefined) {
    outputs.push(data.secondBodyId);
  }
  outputs.push(...transformStampBodyIds(data));
  outputs.push(...(ownedByNode.get(feature.featureId) ?? []));
  return outputs;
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
  const ownedByNode = new Map<string, BodyId[]>();
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'body') continue;
    ownedByNode.set(node.featureId, [
      ...(ownedByNode.get(node.featureId) ?? []),
      node.bodyId
    ]);
  }
  const known = new Set<string>([bodyId, ...document.bodyOrder]);
  for (const owned of ownedByNode.values()) {
    for (const id of owned) known.add(id);
  }
  for (const feature of features) {
    for (const id of outputsOf(feature, ownedByNode)) known.add(id);
    declaredBodies(feature.data, known);
  }
  const lineage = new Set<BodyId>([bodyId]);
  const published = new Set<BodyId>();
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const feature = features[earlier]!;
    const outputs = outputsOf(feature, ownedByNode);
    const mentioned = new Set<BodyId>(outputs);
    mentionedBodies(feature.data, known, mentioned);
    // A feature contributes when it publishes a body in the history: its
    // own result, a split's second half, a copy's stamps, or the body an
    // in-place feature rewrites. Every body it mentions is then an input.
    const contributes = [...mentioned].some((id) => lineage.has(id));
    if (!contributes) continue;
    if (isMultiToolSubtract(feature)) return true;
    for (const id of outputs) published.add(id);
    for (const id of mentioned) lineage.add(id);
  }
  // A body in the history no earlier feature declares has an unknown origin.
  for (const id of lineage) if (!published.has(id)) return true;
  return false;
}
