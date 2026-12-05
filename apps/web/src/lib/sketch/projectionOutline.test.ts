import { describe, expect, it } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { frameForPlaneRef } from '@openzcad/geometry';
import {
  toBodyId,
  toUserId,
  type BodyRepresentation,
  type EdgeTopology,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FeatureId,
  type ProjectDocument,
  type SketchId,
  type SketchProjectionSource,
  type TopologySelection
} from '@openzcad/shared';
import { projectionAddCommand, projectionFromPick } from './projection';
import {
  pickMissingIdentity,
  projectionPickAccepted,
  sameProjectionSource,
  silhouettePickFace
} from './projectionPickEdges';

/**
 * I01 (schema v168): a picked cylinder, cone or sphere face projects its
 * outline, through the same pick rule the hover reads. Synthetic topology of
 * a radius-3 post standing 10 tall on the origin.
 */

const side = { type: 'canonical', plane: 'XZ', offset: -20 } as const;
const basis = frameForPlaneRef(side, (value) => Number(value));
const bodyId = toBodyId('body_post');
const r = 3;

const faceReference: FaceTopologyReferenceV5 = {
  kind: 'face',
  producingFeatureId: 'feat_post' as FeatureId,
  lineageName: 'primitive.cylinder.face.wall',
  currentHash: 41,
  witnessVersion: 1,
  witness: {
    surfaceType: 'cylinder',
    perimeter: 1,
    centroid: null,
    analytic: { kind: 'none' },
    closure: { u: 'closed', v: 'open' }
  }
} as unknown as FaceTopologyReferenceV5;

const rim = (z: number): EdgeTopology => ({
  topologyId: `rim${z}`,
  hash: 100 + z,
  adjacentFaceHashes: [41, 50 + z],
  curve: {
    type: 'CIRCLE',
    circle: { center: { x: 0, y: 0, z }, axis: { x: 0, y: 0, z: 1 }, radius: r }
  },
  vertexIds: [z, z],
  points: [r, 0, z, 0, r, z, -r, 0, z, 0, -r, z, r, 0, z]
});

function postDocument(withReference = true): ProjectDocument {
  const document = createProjectDocument('Post', toUserId('user_outline'));
  const wall: FaceTopology = {
    topologyId: 'face:41',
    hash: 41,
    ...(withReference ? { reference: faceReference } : {}),
    triangleStart: 0,
    triangleCount: 0,
    geometry: {
      surfaceType: 'cylinder',
      area: 1,
      center: { x: 0, y: 0, z: 0 },
      radius: r,
      axisStart: { x: 0, y: 0, z: 0 },
      axisEnd: { x: 0, y: 0, z: 10 }
    }
  };
  const body = {
    mesh: {
      kind: 'mesh',
      vertices: new Float32Array(),
      indices: new Uint32Array()
    },
    topology: { faces: [wall], edges: [rim(0), rim(10)] }
  } as unknown as BodyRepresentation;
  return {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: { [bodyId]: body }
    }
  };
}

const facePick: TopologySelection = {
  bodyId,
  kind: 'face',
  topologyId: 'face:41',
  hash: 41
};

describe('outline projection from a picked curved face', () => {
  it('projects a cylinder seen from the side as two linked lines at ±r', () => {
    const document = postDocument();
    expect(silhouettePickFace(document, facePick)?.hash).toBe(41);
    const pick = projectionFromPick({
      document,
      sketch: null,
      selection: facePick,
      basis,
      mode: 'linked',
      construction: false
    });
    expect(pick.objects).toHaveLength(2);
    const parts = pick.objects.map((object) => {
      expect(object.objectKind).toBe('line');
      const source = object.projection?.source as Extract<
        SketchProjectionSource,
        { silhouettePart: number }
      >;
      expect(source.faceReference).toBe(faceReference);
      return { part: source.silhouettePart, x: (object as { x1: number }).x1 };
    });
    expect(parts.map((part) => part.part)).toEqual([0, 1]);
    expect(parts.map((part) => Math.abs(part.x))).toEqual([
      expect.closeTo(r, 12),
      expect.closeTo(r, 12)
    ]);
    expect(
      projectionAddCommand({
        sketchId: 'sketch_outline' as SketchId,
        objects: pick.objects,
        mode: 'linked'
      }).command.label
    ).toBe('Project face outline');
    // The hover lights exactly what the click takes.
    expect(
      projectionPickAccepted(
        { document, sketch: null, basis, mode: 'linked' },
        facePick
      )
    ).toBe(true);
  });

  it('waits on the face identity for a linked pick and copies it unlinked', () => {
    const document = postDocument(false);
    expect(pickMissingIdentity(document, facePick)).toBe(true);
    expect(pickMissingIdentity(postDocument(), facePick)).toBe(false);
    expect(() =>
      projectionFromPick({
        document,
        sketch: null,
        selection: facePick,
        basis,
        mode: 'linked',
        construction: false
      })
    ).toThrow(/face has no verified identity/);
    const copy = projectionFromPick({
      document,
      sketch: null,
      selection: facePick,
      basis,
      mode: 'unlinked',
      construction: true
    });
    expect(copy.objects).toHaveLength(2);
    expect(copy.objects[0]).toMatchObject({
      construction: true,
      projection: { mode: 'unlinked' }
    });
  });

  it('refuses the outline when another face shares the picked face’s hash', () => {
    // Review regression: two half walls of one cylinder can publish one
    // hash; their rims would be gathered together and clipped to a circle
    // the exact build, reading only the picked wall, never traces.
    const document = postDocument();
    const body = document.derived.bodyRepresentations[bodyId]!;
    const wall = body.topology!.faces[0]!;
    const twin = { ...wall, topologyId: 'face:41b', reference: undefined };
    const twinned = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [bodyId]: {
            ...body,
            topology: { ...body.topology!, faces: [wall, twin] }
          }
        }
      }
    } as ProjectDocument;
    expect(() =>
      projectionFromPick({
        document: twinned,
        sketch: null,
        selection: { ...facePick, reference: faceReference },
        basis,
        mode: 'unlinked',
        construction: false
      })
    ).toThrow(/shares its identity hash with another face/);
  });

  it('refuses a sphere cap whose hash another cap of the same sphere shares', () => {
    // Sixth re-check regression: two caps left by an uneven cut publish one
    // hash. Seams name faces by hash, so the pick could not tell the caps
    // apart and traced both; the exact build follows one face. Refused.
    const document = createProjectDocument('Caps', toUserId('user_outline'));
    const sphere = (z: number): FaceTopology => ({
      topologyId: `face:77:${z}`,
      hash: 77,
      reference: { ...faceReference, lineageName: `cap.${z}` },
      triangleStart: 0,
      triangleCount: 0,
      geometry: {
        surfaceType: 'sphere',
        area: 100,
        center: { x: 0, y: 0, z },
        radius: 20,
        sphereCenter: { x: 0, y: 0, z: 0 }
      }
    });
    const cutRim = (z: number): EdgeTopology => ({
      topologyId: `cut${z}`,
      hash: 300 + z,
      adjacentFaceHashes: [77, 400 + z],
      curve: {
        type: 'CIRCLE',
        circle: {
          center: { x: 0, y: 0, z },
          axis: { x: 0, y: 0, z: 1 },
          radius: Math.sqrt(400 - z * z)
        }
      },
      vertexIds: [z, z],
      points: [Math.sqrt(400 - z * z), 0, z, 0, Math.sqrt(400 - z * z), z]
    });
    const upper = sphere(9);
    const lower = sphere(-8);
    const body = {
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(),
        indices: new Uint32Array()
      },
      topology: { faces: [upper, lower], edges: [cutRim(9), cutRim(-8)] }
    } as unknown as BodyRepresentation;
    const caps = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: { [bodyId]: body }
      }
    } as ProjectDocument;
    expect(() =>
      projectionFromPick({
        document: caps,
        sketch: null,
        selection: {
          bodyId,
          kind: 'face',
          topologyId: upper.topologyId,
          hash: 77,
          reference: upper.reference
        },
        basis,
        mode: 'unlinked',
        construction: false
      })
    ).toThrow(/shares its identity hash with another face/);
  });

  it('names one outline piece as one source', () => {
    const part = (silhouettePart: number): SketchProjectionSource => ({
      bodyId,
      faceReference,
      silhouettePart
    });
    expect(sameProjectionSource(part(0), part(0))).toBe(true);
    expect(sameProjectionSource(part(0), part(1))).toBe(false);
  });
});
