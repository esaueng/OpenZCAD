import {
  isTransformCopy,
  splitOtherBodyIds,
  transformStampBodyIds
} from '@openzcad/shared';
import type { BodyId, DerivedBodyRepresentation, FeatureNode } from '@openzcad/shared';

/**
 * One committed change to frame for: the body projections from before the
 * command and the exact ones its rebuild published. Built by the workspace on
 * a local commit, never for a preview, an undo, or someone else's edit.
 */
export interface AutoFrameRequest {
  before: Readonly<Record<string, DerivedBodyRepresentation>>;
  after: Readonly<Record<string, DerivedBodyRepresentation>>;
  /** Committed history order distinguishes edit results from independent additions. */
  features: readonly FeatureNode[];
  /**
   * The last feature is a pattern being started. Its copies run on past the
   * body it repeats, so its result is framed though that body was there.
   */
  startsPattern?: boolean;
}

/**
 * Only independently added bodies may request framing. Editing an existing
 * body preserves the user's camera, even when it grows or moves out of view.
 *
 * Follow each result's body inputs through history so replacement chains stay
 * edits, while unrelated additions in the same transaction can still frame.
 */
export function createdBodiesToFrame(
  before: Readonly<Record<string, DerivedBodyRepresentation>>,
  after: Readonly<Record<string, DerivedBodyRepresentation>>,
  features: readonly FeatureNode[],
  startsPattern = false
): BodyId[] {
  const existing = new Set(Object.values(before).map((body) => body.bodyId));
  for (const feature of features) {
    if (startsPattern && feature === features.at(-1)) break;
    const data = feature.data;
    // Mirror, Thicken and a copy (M10) create independent bodies and keep
    // their sources.
    if (
      data.featureKind === 'mirror' ||
      data.featureKind === 'thicken' ||
      isTransformCopy(data)
    )
      continue;
    const inputs =
      'targetBodyIds' in data
        ? data.targetBodyIds
        : 'targetBodyId' in data && data.targetBodyId
          ? [data.targetBodyId]
          : [];
    if (!inputs.some((bodyId) => existing.has(bodyId))) continue;
    if (feature.bodyId) existing.add(feature.bodyId);
    for (const bodyId of splitOtherBodyIds(data)) existing.add(bodyId);
    for (const bodyId of transformStampBodyIds(data)) existing.add(bodyId);
  }
  return Object.values(after)
    .filter((body) => !body.consumed && !existing.has(body.bodyId))
    .map((body) => body.bodyId);
}
