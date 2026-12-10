import {
  addPrimitiveFeature,
  createProjectDocument,
  holeBody,
  listFeaturesInOrder,
  patternBody
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';

/**
 * A plate with three sequential through-holes and a mirror pattern that
 * repeats the first and the last of them on the last hole's body (#2397).
 */
export function mirroredHolesFixture() {
  let document = addPrimitiveFeature(
    createProjectDocument('Mirror', toUserId('user_mirror')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 30, depth: 16 }
    }
  );
  for (const [name, u] of [
    ['Drill Locator B', -18],
    ['Drill Locator C', -2],
    ['Drill Controlled hole', 14]
  ] as const) {
    document = holeBody(document, {
      name,
      targetBodyId: document.bodyOrder.at(-1)!,
      faceHash: 1,
      style: 'simple',
      diameter: 6,
      depthMode: 'through',
      position: { u, v: 0 }
    }).document;
  }
  const holes = listFeaturesInOrder(document).slice(1);
  const patterned = patternBody(document, {
    name: 'Mirror holes',
    targetBodyId: document.bodyOrder.at(-1)!,
    patternKind: 'mirror',
    count: 2,
    axis: 'x',
    mirrorPlane: {
      origin: { x: 1.5, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 }
    },
    sourceFeatureIds: [holes[0]!.featureId, holes[2]!.featureId]
  }).document;
  return { document: patterned, holes };
}
