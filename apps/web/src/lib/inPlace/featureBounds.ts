import type {
  BoundingBox,
  DerivedBodyRepresentation,
  FeatureId,
  ProjectDocument
} from '@openzcad/shared';
import { faceMeshBounds } from '../faceOffsetSectionVisibility';
import { faceProducingFeature, indexFeatures } from '../faceProducerName';

/**
 * The box of every face `featureId` made on `body`, read off the display mesh
 * the app already holds: a hole's own size, whatever the part it is in. Null
 * when the body shows none of its faces, or the mesh does not cover them.
 */
export function featureMeshBounds(
  document: ProjectDocument,
  body: Pick<DerivedBodyRepresentation, 'mesh' | 'topology'> | undefined,
  featureId: FeatureId
): BoundingBox | null {
  if (!body) return null;
  const index = indexFeatures(document);
  let box: BoundingBox | null = null;
  for (const face of body.topology?.faces ?? []) {
    if (faceProducingFeature(document, face, index)?.featureId !== featureId) {
      continue;
    }
    const own = faceMeshBounds(body, face.topologyId);
    if (!own) return null;
    box = box
      ? {
          min: {
            x: Math.min(box.min.x, own.min.x),
            y: Math.min(box.min.y, own.min.y),
            z: Math.min(box.min.z, own.min.z)
          },
          max: {
            x: Math.max(box.max.x, own.max.x),
            y: Math.max(box.max.y, own.max.y),
            z: Math.max(box.max.z, own.max.z)
          }
        }
      : own;
  }
  return box;
}
