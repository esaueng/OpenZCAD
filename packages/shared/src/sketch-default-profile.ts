import type { EntityId, FeatureNode, SketchNode } from './index';
import type { SketchPromotion } from './sketch-promotions';

/**
 * Whether `feature` builds from the default profile of the sketch
 * `sketchId` ({@link sketchDefaultProfile}): an Extrude saved with no
 * `profile` or `profiles`, or a Revolve saved with no `profile`, from before
 * region profiles. The kernel builds such a sweep from that one profile and
 * reads nothing else of the sketch.
 */
export function featureReadsDefaultProfile(
  feature: FeatureNode,
  sketchId: string
): boolean {
  const { data } = feature;
  if (data.featureKind === 'extrude')
    return (
      data.sketchId === sketchId && !data.profile && !data.profiles?.length
    );
  if (data.featureKind === 'revolve')
    return data.sketchId === sketchId && !data.profile;
  return false;
}

/** The profile a sketch's default-profile sweep builds from. */
export interface SketchDefaultProfile {
  /** The sketch's first object, construction or not. */
  objectId: EntityId;
  /** The converted shape whose first edge is that object, if any. */
  promotion?: SketchPromotion;
  /**
   * The entities the profile is built from: the first object alone, or,
   * when it starts a converted shape, that shape's editable edges and the
   * shape it was converted from.
   */
  entityIds: EntityId[];
}

/**
 * The profile a default-profile sweep ({@link featureReadsDefaultProfile})
 * builds from: the sketch's first object, whatever it is (a construction
 * object included: the builder extrudes it as drawn), or the converted shape
 * that object starts. Null when the sketch has no object.
 */
export function sketchDefaultProfile(
  sketch: SketchNode
): SketchDefaultProfile | null {
  const objectId = sketch.objectIds[0];
  // An empty id names no object, as the builder always read it.
  if (!objectId) return null;
  const promotion = sketch.promotions?.find(
    (candidate) => candidate.edgeIds[0] === objectId
  );
  return promotion
    ? {
        objectId,
        promotion,
        entityIds: [...promotion.edgeIds, promotion.sourceObjectId]
      }
    : { objectId, entityIds: [objectId] };
}
