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
import {
  SECTION_PICK_DRAGGING,
  SECTION_PICK_NOTHING,
  SECTION_PICK_PROMPT,
  SECTION_PICK_REFUSAL,
  sectionCutOnFace,
  sectionPickRefusal,
  sectionPickStatus,
  faceResizeHeld
} from './sectionFacePick';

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

  it('starts halfway through a picked body thinner than two slider steps', () => {
    // A 0.2 mm plate whose top face is the box's, beside a part 1 m deep:
    // the slider's 5 mm step from the face would land past the plate.
    const plate = {
      ...body,
      bbox: { min: { x: 0, y: 0, z: 9.8 }, max: { x: 20, y: 20, z: 10 } },
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array([
          0, 0, 9.8, 20, 20, 9.8, 20, 0, 10, 0, 20, 10
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 1, 3])
      }
    } as unknown as GeometryBodyRepresentation;
    const deep = {
      bodyId: 'body_deep' as BodyId,
      consumed: false,
      bbox: { min: { x: 100, y: 0, z: -990 }, max: { x: 200, y: 100, z: 10 } }
    } as unknown as GeometryBodyRepresentation;
    const both = (section: SectionViewSettings) =>
      sectionRangeForBodies(section, [plate, deep]);
    const pick = sectionCutOnFace(
      { bodyId, kind: 'face', topologyId: 'face:top', hash: 61 },
      plate,
      both
    );
    expect(pick.ok).toBe(true);
    if (!pick.ok) return;
    expect(both(pick.section)).toEqual({ min: -1000, max: 0 });
    // Float32 vertices: 9.8 is stored a hair off.
    expect(pick.section.offset).toBeCloseTo(-0.1, 6);
    expect(pick.section.offset).toBeLessThan(0);
    expect(pick.section.offset).toBeGreaterThan(-0.2);
  });

  it('keeps the slider step on a picked body deeper than two steps', () => {
    const solid = {
      ...body,
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array([0, 0, 0, 20, 20, 0, 20, 0, 10, 0, 20, 10]),
        indices: new Uint32Array([0, 1, 2, 0, 1, 3])
      }
    } as unknown as GeometryBodyRepresentation;
    const pick = sectionCutOnFace(
      { bodyId, kind: 'face', topologyId: 'face:top', hash: 61 },
      solid,
      range
    );
    expect(pick.ok && pick.section.offset).toBe(-0.05);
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

describe('sectionPickRefusal', () => {
  const idle = {
    cuttable: true,
    assemble: false,
    dragging: false,
    busy: false
  };

  it('arms for an idle model, a selected profile included', () => {
    expect(sectionPickRefusal(idle)).toBeNull();
  });

  it('waits for a held handle to be let go', () => {
    // Held on a profile's extrude arrow, arming stood the arrow down under
    // the pointer, which kept the drag, moved the preview and wrote a new
    // distance on release.
    expect(sectionPickRefusal({ ...idle, dragging: true })).toBe(
      SECTION_PICK_DRAGGING
    );
  });

  it('says why with nothing to cut, in Assemble, or with a tool open', () => {
    expect(sectionPickRefusal({ ...idle, cuttable: false })).toBe(
      SECTION_PICK_NOTHING
    );
    expect(sectionPickRefusal({ ...idle, assemble: true })).toBe(
      'Pick a section plane in Build or View.'
    );
    expect(sectionPickRefusal({ ...idle, busy: true })).toBe(
      'Finish or cancel what is open, then pick the section plane.'
    );
  });
});

describe('sectionPickStatus', () => {
  it('prompts on the status line on the regular stage', () => {
    expect(sectionPickStatus(false, false)).toBe(SECTION_PICK_PROMPT);
    expect(sectionPickStatus(false, true)).toBe(SECTION_PICK_PROMPT);
  });

  it('clears the line on arming in the compact tray, whose stage prompts', () => {
    expect(sectionPickStatus(true, false)).toBe('');
  });

  it('leaves a compact refusal standing through a tap on nothing', () => {
    // A curved face's refusal, then a quick tap on empty space: the miss
    // wrote an empty line and took the refusal down before its dwell.
    expect(sectionPickStatus(true, true)).toBeNull();
  });
});

describe('faceResizeHeld', () => {
  it('holds from a face resize starting until it ends', () => {
    expect(faceResizeHeld(false, true, 'face')).toBe(true);
    expect(faceResizeHeld(true, false, 'face')).toBe(false);
  });

  it('keeps a held face resize through another drag ending', () => {
    // A finger holds a box face; the mouse lets go of a radius handle.
    expect(faceResizeHeld(true, false)).toBe(true);
    expect(faceResizeHeld(true, false, 'move')).toBe(true);
  });

  it('is not held by a Move drag, which can end without reporting', () => {
    // Left released under a held right button skips Move's own release:
    // a Move that set it would leave Pick refused after both are up.
    expect(faceResizeHeld(false, true, 'move')).toBe(false);
    expect(faceResizeHeld(false, true)).toBe(false);
  });

  it('lets go when the scene goes away under a held drag', () => {
    expect(faceResizeHeld(true, false, 'teardown')).toBe(false);
  });
});
