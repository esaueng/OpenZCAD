import { describe, expect, it } from 'vitest';
import type {
  BodyId,
  FaceTopology,
  FaceTopologyReferenceV5,
  FeatureId,
  GeometryBodyRepresentation
} from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { sectionRangeForBodies } from './sectionAxisRange';
import { SECTION_PICK_REFUSAL, sectionCutOnFace } from './sectionFacePick';

const bodyId = 'body_box' as BodyId;

// The top face of a 20 × 20 × 10 box standing on the origin.
const topReference: FaceTopologyReferenceV5 = {
  kind: 'face',
  producingFeatureId: 'feature_box' as FeatureId,
  lineageName: 'primitive.box.face.z-max',
  currentHash: 61,
  witnessVersion: 1,
  witness: {
    surfaceType: 'plane',
    perimeter: 80,
    centroid: [10, 10, 10],
    analytic: { kind: 'plane', normal: [0, 0, 1], offset: 10 },
    closure: { u: 'open', v: 'open' }
  }
};

const faces: FaceTopology[] = [
  {
    topologyId: 'face:bottom',
    hash: 11,
    triangleStart: 0,
    triangleCount: 2,
    geometry: {
      surfaceType: 'plane',
      area: 400,
      center: { x: 10, y: 10, z: 0 },
      centroid: { x: 10, y: 10, z: 0 },
      normal: { x: 0, y: 0, z: -1 }
    }
  },
  {
    topologyId: 'face:top',
    hash: 61,
    reference: topReference,
    triangleStart: 2,
    triangleCount: 2,
    geometry: {
      surfaceType: 'plane',
      area: 400,
      center: { x: 10, y: 10, z: 10 },
      centroid: { x: 10, y: 10, z: 10 },
      normal: { x: 0, y: 0, z: 1 }
    }
  },
  {
    topologyId: 'face:round',
    hash: 71,
    triangleStart: 4,
    triangleCount: 32,
    geometry: {
      surfaceType: 'cylinder',
      area: 300,
      center: { x: 0, y: 10, z: 5 },
      normal: { x: -1, y: 0, z: 0 }
    }
  }
];

const body = {
  bodyId,
  name: 'Body 1',
  consumed: false,
  bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 10 } },
  topology: { faces, edges: [] }
} as unknown as GeometryBodyRepresentation;

const range = (section: SectionViewSettings) =>
  sectionRangeForBodies(section, [body]);

describe('sectionCutOnFace', () => {
  it('cuts one slider step inside a picked flat face, on its outward normal', () => {
    const pick = sectionCutOnFace(
      { bodyId, kind: 'face', topologyId: 'face:top', hash: 61 },
      body,
      range
    );
    expect(pick.ok).toBe(true);
    if (!pick.ok) return;
    const { section } = pick;
    expect(section.plane).toBe('XY');
    expect(section.basis).toEqual({ origin: [10, 10, 10], normal: [0, 0, 1] });
    expect(section.source).toMatchObject({
      kind: 'reference',
      label: 'Face 2 · Body 1',
      ref: { type: 'face', bodyId, faceHash: 61, faceReference: topReference }
    });
    // The box spans -10..0 along the normal from the face; a 10 mm span is
    // a 0.05 mm step.
    expect(range(section)).toEqual({ min: -10, max: 0 });
    expect(section.offset).toBe(-0.05);
    expect(section.flipped).toBeUndefined();
  });

  it('keeps the material behind a downward face too', () => {
    const pick = sectionCutOnFace(
      { bodyId, kind: 'face', topologyId: 'face:bottom', hash: 11 },
      body,
      range
    );
    expect(pick.ok).toBe(true);
    if (!pick.ok) return;
    expect(pick.section.plane).toBe('XY');
    expect(pick.section.basis).toEqual({
      origin: [10, 10, 0],
      normal: [0, 0, -1]
    });
    // A face with no lineage is held as a fixed frame, as a sketch on it is.
    expect(pick.section.source).toMatchObject({
      kind: 'reference',
      ref: { type: 'frame' }
    });
    expect(pick.section.offset).toBe(-0.05);
  });

  it('refuses a curved face', () => {
    expect(
      sectionCutOnFace(
        { bodyId, kind: 'face', topologyId: 'face:round', hash: 71 },
        body,
        range
      )
    ).toEqual({ ok: false, reason: SECTION_PICK_REFUSAL });
    expect(SECTION_PICK_REFUSAL).toBe('Pick a flat face or a plane');
  });

  it('refuses an edge, an unknown face, or a body with no topology', () => {
    expect(
      sectionCutOnFace({ bodyId, kind: 'edge', hash: 61 }, body, range).ok
    ).toBe(false);
    expect(
      sectionCutOnFace(
        { bodyId, kind: 'face', topologyId: 'face:gone', hash: 99 },
        body,
        range
      ).ok
    ).toBe(false);
    expect(
      sectionCutOnFace(
        { bodyId, kind: 'face', topologyId: 'face:top', hash: 61 },
        undefined,
        range
      ).ok
    ).toBe(false);
  });
});
