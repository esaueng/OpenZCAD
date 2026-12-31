import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyRepresentation,
  type FaceTopology,
  type FeatureId
} from '@openzcad/shared';
import { featureMeshBounds } from './featureBounds';

const document = ['Plate', 'Post'].reduce(
  (doc, name) =>
    addPrimitiveFeature(doc, {
      name,
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }),
  createProjectDocument('Bounds', toUserId('user_bounds'))
);
const [plate, post] = listFeaturesInOrder(document).map(
  (feature) => feature.featureId
) as [FeatureId, FeatureId];

/** One triangle of `feature`, over the vertices from `3 * index`. */
function face(
  index: number,
  feature: FeatureId | null,
  triangleCount = 1
): FaceTopology {
  return {
    topologyId: `face:${index}`,
    hash: index,
    triangleStart: index,
    triangleCount,
    ...(feature
      ? {
          reference: {
            kind: 'face' as const,
            producingFeatureId: feature,
            lineageName: `side:${index}`,
            currentHash: index,
            witnessVersion: 1 as const,
            witness: {} as never
          }
        }
      : {})
  };
}

// prettier-ignore
const vertices = [
  -50, 0, 0,   50, 0, 0,   0, 40, 0,
   10, 5, 0,   16, 5, 0,   13, 8, 4,
   12, 2, 1,   14, 2, 1,   13, 3, 9
];

function body(faces: FaceTopology[]) {
  return {
    mesh: { vertices, indices: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
    topology: { faces, edges: [] }
  } as unknown as BodyRepresentation;
}

describe('featureMeshBounds', () => {
  it('boxes the faces the feature made, and no other', () => {
    const faces = [face(0, plate), face(1, post), face(2, post)];
    expect(featureMeshBounds(document, body(faces), post)).toEqual({
      min: { x: 10, y: 2, z: 0 },
      max: { x: 16, y: 8, z: 9 }
    });
    expect(featureMeshBounds(document, body(faces), plate)).toEqual({
      min: { x: -50, y: 0, z: 0 },
      max: { x: 50, y: 40, z: 0 }
    });
  });

  it('is null without the feature, its mesh, or a body', () => {
    expect(
      featureMeshBounds(document, body([face(0, plate), face(1, null)]), post)
    ).toBeNull();
    expect(
      featureMeshBounds(document, body([face(1, post, 0)]), post)
    ).toBeNull();
    expect(featureMeshBounds(document, undefined, post)).toBeNull();
  });
});
