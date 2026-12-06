import {
  boundaryProvenanceObjectIds,
  featureReadsDefaultProfile,
  isBoundaryProvenance,
  ownEntry,
  sketchDefaultProfile
} from '@openzcad/shared';
import type {
  BodyId,
  FeatureData,
  FeatureNode,
  ProjectDocument,
  SketchNode
} from '@openzcad/shared';

/**
 * Which entities of a sketch hold last-valid geometry, and which of them a
 * feature reads (#2255). A sketch with a broken linked projection is not
 * stale as a whole: a profile drawn on its own beside a broken construction
 * projection still follows the model, and a solid built from it is sound.
 */

/** Every id a sketch's relations may name: its objects and converted shapes. */
function sketchEntityIds(sketch: SketchNode): Set<string> {
  const ids = new Set<string>(sketch.objectIds);
  for (const promotion of sketch.promotions ?? [])
    ids.add(promotion.sourceObjectId);
  return ids;
}

/** The known entity ids named anywhere inside `value`. */
function namedEntities(value: unknown, known: ReadonlySet<string>): string[] {
  const found: string[] = [];
  const visit = (entry: unknown) => {
    if (typeof entry === 'string') {
      if (known.has(entry)) found.push(entry);
    } else if (Array.isArray(entry)) entry.forEach(visit);
    else if (entry && typeof entry === 'object')
      Object.values(entry).forEach(visit);
  };
  visit(value);
  return found;
}

/** The body a linked projection of `objectId` follows, or null. */
export function linkedProjectionBody(
  document: ProjectDocument,
  objectId: string
): BodyId | null {
  const node = ownEntry(document.nodes, objectId);
  const projection =
    node?.kind === 'sketch-object' ? node.data.projection : undefined;
  return projection?.mode === 'linked' ? projection.source.bodyId : null;
}

/**
 * `seeds` (entities of `sketch`) and every entity a relation ties to one,
 * directly or through others (a constraint, or membership of one drawn or
 * converted shape), since the solver places those against it. Reference
 * dimensions only measure and tie nothing. Each entity is given with the
 * seed it was reached from: itself for a seed, the first to reach it
 * otherwise.
 */
function tiedSketchEntities(
  sketch: SketchNode,
  seeds: readonly string[]
): Map<string, string> {
  const stale = new Map<string, string>(seeds.map((seed) => [seed, seed]));
  if (stale.size === 0) return stale;
  const known = sketchEntityIds(sketch);
  const ties = [
    ...(sketch.constraints ?? []).map((constraint) => constraint.data),
    ...(sketch.composites ?? []),
    ...(sketch.promotions ?? [])
  ]
    .map((tie) => namedEntities(tie, known))
    .filter((group) => group.length > 1);
  // A tie reaches every entity it names once it names a stale one.
  for (let grown = true; grown;) {
    grown = false;
    for (const group of ties) {
      const reached = group.find((id) => stale.has(id));
      if (reached === undefined) continue;
      for (const id of group)
        if (!stale.has(id)) {
          stale.set(id, stale.get(reached)!);
          grown = true;
        }
    }
  }
  return stale;
}

/**
 * The entities of `sketch` built from last-valid geometry, each with the
 * projection it is stale through: each broken linked projection, which the
 * solver holds fixed where it last resolved, each linked projection of an
 * edge of a body that is itself built from last-valid geometry
 * (`isStaleBody`: it resolves, but to an edge that no longer follows the
 * model), and every entity a relation ties to one (`tiedSketchEntities`),
 * under the projection that reached it. Empty when the sketch has no such
 * projection.
 */
export function staleSketchEntitySources(
  document: ProjectDocument,
  sketch: SketchNode,
  isStaleBody: (bodyId: BodyId) => boolean = () => false
): Map<string, string> {
  const states = document.derived.sketchProjections ?? {};
  return tiedSketchEntities(
    sketch,
    sketch.objectIds.filter((objectId) => {
      if (ownEntry(states, objectId)?.status === 'broken') return true;
      const source = linkedProjectionBody(document, objectId);
      return source !== null && isStaleBody(source);
    })
  );
}

/** The entities {@link staleSketchEntitySources} gives, alone. */
export function staleSketchEntities(
  document: ProjectDocument,
  sketch: SketchNode,
  isStaleBody: (bodyId: BodyId) => boolean = () => false
): Set<string> {
  return new Set(
    staleSketchEntitySources(document, sketch, isStaleBody).keys()
  );
}

/**
 * The entities of `sketch` that follow a body `follows` names: each linked
 * projection of one of its edges, broken or not (the link is the
 * document's, whatever the last build made of it), and every entity a
 * relation ties to one. Empty when the sketch projects no such body.
 */
export function sketchEntitiesFollowing(
  document: ProjectDocument,
  sketch: SketchNode,
  follows: (bodyId: BodyId) => boolean
): Set<string> {
  return new Set(
    tiedSketchEntities(
      sketch,
      sketch.objectIds.filter((objectId) => {
        const source = linkedProjectionBody(document, objectId);
        return source !== null && follows(source);
      })
    ).keys()
  );
}

/**
 * The part of a feature's data that can name the model (#2541). A custom
 * feature's inputs are values its script reads, whatever their keys: an
 * input called `sketchId` holds a number or an expression, never a
 * reference, even when its text matches a sketch's id. The walks that find
 * the sketches a feature reads read this, not the data as a whole.
 */
export function featureReferenceData(data: FeatureData): object {
  if (data.featureKind !== 'custom-feature') return data;
  const { inputs: _values, ...references } = data;
  return references;
}

/**
 * The entities of `sketch` a feature's stored references name: a profile's
 * source entities and boundary, a path's or guide's curves, a pattern's or
 * hole's points, a bend line. `'all'` when one of its references reads the
 * sketch without naming an entity (a whole-sketch extrude, a sheet-metal
 * blank beside its named bend lines, a region saved before entity
 * provenance), and null when it does not read the sketch at all.
 *
 * An Extrude or Revolve saved without a stored profile reads its sketch's
 * default profile: the kernel builds it from {@link sketchDefaultProfile}
 * (the first object, construction or not), the same helper read here.
 *
 * Each record that names the sketch (`sketchId`) is one reference, read on
 * its own: the entities named inside it, up to the next such record, are
 * what that reference reads.
 */
export function featureSketchReads(
  feature: FeatureNode,
  sketch: SketchNode
): ReadonlySet<string> | 'all' | null {
  const known = sketchEntityIds(sketch);
  const named = new Set<string>();
  let reads = false;
  let unnamed = false;
  /** How many entities the reference being walked has named so far. */
  type Reference = { named: number };
  const visit = (value: unknown, reference: Reference | null) => {
    if (typeof value === 'string') {
      if (reference && known.has(value)) {
        named.add(value);
        reference.named += 1;
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, reference);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    // A record naming a sketch starts a reference: to this sketch, or to
    // another one, whose entities are not this sketch's to read.
    const own: Reference | null =
      typeof record.sketchId !== 'string'
        ? reference
        : record.sketchId === sketch.sketchId
          ? { named: 0 }
          : null;
    if (own && ('sourceArea' in record || record.all === true)) {
      // A profile reference: its entities bound the region it builds from.
      const bounding = [
        ...namedEntities(record.sourceEntityIds, known),
        ...(isBoundaryProvenance(record.sourceBoundaryLoops)
          ? boundaryProvenanceObjectIds(record.sourceBoundaryLoops).filter(
              (id) => known.has(id)
            )
          : [])
      ];
      if (bounding.length === 0) unnamed = true;
      for (const id of bounding) named.add(id);
      // Named or not, the reference it belongs to has said what it reads.
      own.named += 1;
      if (own !== reference) reads = true;
      return;
    }
    for (const [key, entry] of Object.entries(record))
      if (key !== 'sketchId') visit(entry, own);
    if (own && own !== reference) {
      reads = true;
      if (own.named === 0) unnamed = true;
    }
  };
  if (featureReadsDefaultProfile(feature, sketch.sketchId)) {
    // The feature's own reference has said what it reads: the default
    // profile, and nothing else of the sketch.
    reads = true;
    for (const id of sketchDefaultProfile(sketch)?.entityIds ?? [])
      named.add(id);
    const own: Reference = { named: 1 };
    for (const [key, entry] of Object.entries(feature.data))
      if (key !== 'sketchId') visit(entry, own);
  } else visit(featureReferenceData(feature.data), null);
  if (!reads) return null;
  return unnamed ? 'all' : named;
}

/**
 * The `stale` entities of `sketch` ({@link staleSketchEntities}) that
 * `feature` builds from, in `stale`'s order. A feature that reads the whole
 * sketch builds from its profile geometry, which construction entities
 * never bound, so a stale construction entity is not one it reads.
 */
export function featureStaleSketchReads(
  document: ProjectDocument,
  feature: FeatureNode,
  sketch: SketchNode,
  stale: Iterable<string>
): string[] {
  const entities = [...stale];
  if (entities.length === 0) return [];
  const reads = featureSketchReads(feature, sketch);
  if (reads === null) return [];
  if (reads !== 'all') return entities.filter((id) => reads.has(id));
  return entities.filter((id) => {
    const node = ownEntry(document.nodes, id);
    return !(node?.kind === 'sketch-object' && node.data.construction);
  });
}

/** Whether `feature` builds from one of the `stale` entities of `sketch`. */
export function featureReadsStaleSketch(
  document: ProjectDocument,
  feature: FeatureNode,
  sketch: SketchNode,
  stale: ReadonlySet<string>
): boolean {
  return featureStaleSketchReads(document, feature, sketch, stale).length > 0;
}
