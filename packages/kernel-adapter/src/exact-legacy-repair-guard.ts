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
 *
 * A feature's references reach past its own data (#2506): the sketch it
 * names brings in the body face it is attached to and the edges it projects,
 * read where the Sketch feature places it (a cut made after the sketch does
 * not reach it), and a datum it names, by feature id, is walked like a
 * body's maker. An
 * operand a feature only reads and leaves live (a Boolean's kept tool, a
 * Split's kept original) does not make that feature part of the operand's
 * history: the operand is unchanged under its own id.
 */
import {
  featureKeepsInputBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  splitOtherBodyIds,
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
 * Keys whose entries are named by the user rather than the schema: a custom
 * feature's script and its inputs. A key there that happens to end in
 * `BodyId` (`fixtureBodyId: '0.1 mm'`) declares no body (#2506).
 */
const USER_NAMED_KEYS = new Set(['script', 'inputs']);

/**
 * Every string the value holds, at any depth, into `all`; those under a
 * body-id key into `keyed` too. Under a user-named key only `all` is fed: a
 * real body id there still counts as a mention, but no new id is declared.
 */
function stringsOf(
  value: unknown,
  all: Set<string>,
  keyed: Set<string>,
  underKey = false,
  userNamed = false
): void {
  if (typeof value === 'string') {
    all.add(value);
    if (underKey && !userNamed) keyed.add(value);
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      stringsOf(
        entry,
        all,
        keyed,
        underKey || BODY_KEY.test(key),
        userNamed || USER_NAMED_KEYS.has(key)
      );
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
  // Each sketch by id, with the objects it draws: its plane (a body face or
  // a datum) and its projections name bodies and features its users read.
  const sketches = new Map<string, unknown[]>();
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'sketch') continue;
    sketches.set(node.sketchId, [
      node,
      ...node.objectIds.map((id) => document.nodes[id])
    ]);
  }
  const known = new Set<string>([bodyId, ...document.bodyOrder]);
  const featureIds = new Set<string>(
    features.map((feature) => feature.featureId)
  );
  // The Sketch feature that places each sketch in the history. A sketch
  // resolves its plane and projections there, not where it is used.
  const sketchOwners = new Map<string, number>();
  features.forEach((feature, at) => {
    if (feature.data.featureKind === 'sketch') {
      sketchOwners.set(feature.data.sketchId, at);
    }
  });
  // Per feature: every string its data holds; every string the sketches it
  // reads at its own position hold (the sketch a Sketch feature places, or
  // one no earlier Sketch feature places); and the earlier Sketch features
  // whose sketches it uses. Only the data says which bodies it writes.
  const strings: Set<string>[] = [];
  const sketchStrings: Set<string>[] = [];
  const sketchFeatures: string[][] = [];
  features.forEach((feature, at) => {
    const data = feature.data;
    publish(
      feature.featureId,
      feature.bodyId,
      ...splitOtherBodyIds(data),
      ...transformStampBodyIds(data)
    );
    const all = new Set<string>();
    stringsOf(data, all, known);
    const read = new Set<string>();
    const placed: string[] = [];
    for (const value of all) {
      const nodes = sketches.get(value);
      if (!nodes) continue;
      const owner = sketchOwners.get(value);
      if (owner !== undefined && owner < at) {
        placed.push(features[owner]!.featureId);
      } else {
        for (const node of nodes) stringsOf(node, read, known);
      }
    }
    strings.push(all);
    sketchStrings.push(read);
    sketchFeatures.push(placed);
  });
  for (const list of outputs.values()) for (const id of list) known.add(id);
  const lineage = new Set<string>([bodyId]);
  const published = new Set<string>();
  // Features the history names by id (a datum a sketch or a cut stands on,
  // the Sketch feature that places a sketch), and those the walk reached.
  const named = new Set<string>();
  const reached = new Set<string>();
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const feature = features[earlier]!;
    const own = outputs.get(feature.featureId)!;
    const data = feature.data;
    const mentioned = [...strings[earlier]!].filter((value) =>
      known.has(value)
    );
    // A feature contributes when it publishes a body in the history: its
    // own result, a split's second half, a copy's stamps, or the body an
    // in-place feature rewrites; or when the history names it by id. A body
    // it only reads and keeps live (a kept Boolean operand) is not one it
    // rewrites, so naming that body alone does not draw it in.
    if (
      !named.has(feature.featureId) &&
      !own.some((id) => lineage.has(id)) &&
      !mentioned.some(
        (id) => lineage.has(id) && !featureKeepsInputBody(data, id as BodyId)
      )
    ) {
      continue;
    }
    if (isMultiToolSubtract(feature)) return true;
    reached.add(feature.featureId);
    // Every body and feature it mentions, or its sketches do, is an input.
    for (const id of own) {
      published.add(id);
      lineage.add(id);
    }
    for (const value of [...strings[earlier]!, ...sketchStrings[earlier]!]) {
      if (known.has(value)) lineage.add(value);
      if (featureIds.has(value)) named.add(value);
    }
    for (const id of sketchFeatures[earlier]!) named.add(id);
  }
  // A body in the history no earlier feature declares has an unknown origin,
  // and so does a named feature the walk never reached (not earlier).
  for (const id of lineage) if (!published.has(id)) return true;
  for (const id of named) if (!reached.has(id)) return true;
  return false;
}
