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

/**
 * Every string the value holds, at any depth, into `all`; those under a
 * body-id key into `keyed` too.
 */
function stringsOf(
  value: unknown,
  all: Set<string>,
  keyed: Set<string>,
  underKey = false
): void {
  if (typeof value === 'string') {
    all.add(value);
    if (underKey) keyed.add(value);
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      stringsOf(entry, all, keyed, underKey || BODY_KEY.test(key));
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
  // The bodies a feature publishes, from its own data: its result, a split's
  // second half, every stamp of a linked copy, and any body node it owns.
  const outputs = new Map<string, BodyId[]>();
  const publish = (feature: string, ...bodies: (BodyId | undefined)[]) => {
    const list = outputs.get(feature) ?? [];
    for (const body of bodies) if (body !== undefined) list.push(body);
    outputs.set(feature, list);
  };
  for (const node of Object.values(document.nodes)) {
    if (node.kind === 'body') publish(node.featureId, node.bodyId);
  }
  const known = new Set<string>([bodyId, ...document.bodyOrder]);
  const strings = features.map((feature) => {
    const data = feature.data;
    publish(
      feature.featureId,
      feature.bodyId,
      data.featureKind === 'split' ? data.secondBodyId : undefined,
      ...transformStampBodyIds(data)
    );
    const all = new Set<string>();
    stringsOf(data, all, known);
    return all;
  });
  for (const list of outputs.values()) for (const id of list) known.add(id);
  const lineage = new Set<string>([bodyId]);
  const published = new Set<string>();
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const feature = features[earlier]!;
    const own = outputs.get(feature.featureId)!;
    const mentioned = [
      ...own,
      ...[...strings[earlier]!].filter((value) => known.has(value))
    ];
    // A feature contributes when it publishes a body in the history: its
    // own result, a split's second half, a copy's stamps, or the body an
    // in-place feature rewrites. Every body it mentions is then an input.
    if (!mentioned.some((id) => lineage.has(id))) continue;
    if (isMultiToolSubtract(feature)) return true;
    for (const id of own) published.add(id);
    for (const id of mentioned) lineage.add(id);
  }
  // A body in the history no earlier feature declares has an unknown origin.
  for (const id of lineage) if (!published.has(id)) return true;
  return false;
}
