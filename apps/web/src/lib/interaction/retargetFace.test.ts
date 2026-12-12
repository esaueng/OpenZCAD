import { describe, expect, it } from 'vitest';
import type { FaceTopology, ProjectDocument } from '@openzcad/shared';
import type { FaceTarget } from './machine';
import { retargetFace } from './retargetFace';

const BODY = 'body_retarget';

function documentWith(faces: unknown[]): ProjectDocument {
  return {
    derived: {
      bodyRepresentations: { [BODY]: { topology: { faces } } }
    }
  } as unknown as ProjectDocument;
}

function plane(
  topologyId: string,
  hash: number,
  center: [number, number, number],
  normal: [number, number, number]
): FaceTopology {
  return {
    topologyId,
    hash,
    geometry: {
      surfaceType: 'plane',
      center: { x: center[0], y: center[1], z: center[2] },
      normal: { x: normal[0], y: normal[1], z: normal[2] }
    }
  } as unknown as FaceTopology;
}

const top: FaceTarget = {
  bodyId: BODY,
  topologyId: 'face:4',
  hash: 111,
  surfaceType: 'planar',
  point: [2, 3, 10],
  normal: [0, 0, 1],
  surfaceCenter: [0, 0, 10],
  reference: { stale: true } as unknown as FaceTarget['reference']
};
// The document the release was let go on: the top alone on its plane.
const released = documentWith([
  plane('face:0', 222, [0, 0, 0], [0, 0, -1]),
  plane('face:4', 111, [0, 0, 10], [0, 0, 1])
]);

describe('retargetFace', () => {
  it('follows a renumbered face by its unchanged hash and drops the old reference', () => {
    const moved = retargetFace(
      documentWith([
        plane('face:0', 222, [0, 0, 0], [0, 0, -1]),
        plane('face:7', 111, [0, 0, 10], [0, 0, 1])
      ]),
      top,
      released
    );
    expect(moved).toMatchObject({ topologyId: 'face:7', hash: 111 });
    expect(moved).not.toHaveProperty('reference');
    // What the hand set stays: the point, normal and options of the pick.
    expect(moved!.point).toEqual(top.point);
  });

  it('finds the face by its plane when the edit ahead of it changed its hash', () => {
    const moved = retargetFace(
      documentWith([
        // Same position as the old id, but another face: never taken by id.
        plane('face:4', 333, [0, 0, 0], [0, 0, -1]),
        plane('face:5', 444, [0, 0, 25], [0, 0, 1]),
        plane('face:6', 555, [0, 0, 10], [0, 0, 1])
      ]),
      top,
      released
    );
    expect(moved).toMatchObject({ topologyId: 'face:6', hash: 555 });
  });

  it('never takes a coplanar neighbour for a face an earlier edit moved', () => {
    // Two pads with coplanar tops; the release was on the left one.
    const left: FaceTarget = {
      ...top,
      point: [-20, 0, 10],
      surfaceCenter: [-20, 0, 10]
    };
    const pads = documentWith([
      plane('face:4', 111, [-20, 0, 10], [0, 0, 1]),
      plane('face:5', 112, [20, 0, 10], [0, 0, 1])
    ]);
    // The edit ahead raised the left top: only the right one is left on the
    // plane, and it must not answer for the left.
    const raised = documentWith([
      plane('face:4', 777, [-20, 0, 15], [0, 0, 1]),
      plane('face:5', 778, [20, 0, 10], [0, 0, 1])
    ]);
    expect(retargetFace(raised, left, pads)).toBeNull();
    // Nor when the new document holds two faces on the plane.
    expect(
      retargetFace(
        documentWith([
          plane('face:8', 901, [0, 0, 10], [0, 0, 1]),
          plane('face:9', 902, [30, 0, 10], [0, 0, 1])
        ]),
        top,
        released
      )
    ).toBeNull();
  });

  it('refuses when the face is gone', () => {
    expect(
      retargetFace(
        documentWith([plane('face:4', 333, [0, 0, 0], [0, 0, -1])]),
        top,
        released
      )
    ).toBeNull();
  });

  it('refuses a face set, whose every member would have to be found again', () => {
    expect(
      retargetFace(
        documentWith([plane('face:7', 111, [0, 0, 10], [0, 0, 1])]),
        { ...top, offsetFaceSet: [{ topologyId: 'face:2', hash: 9 }] },
        released
      )
    ).toBeNull();
  });

  it('finds a cylinder wall by its axis and radius, with its new extent', () => {
    const wall: FaceTarget = {
      bodyId: BODY,
      topologyId: 'face:2',
      hash: 10,
      surfaceType: 'cylindrical',
      point: [5, 0, 5],
      normal: [1, 0, 0],
      radius: 5,
      axisStart: [0, 0, 0],
      axisEnd: [0, 0, 10]
    };
    const moved = retargetFace(
      documentWith([
        {
          topologyId: 'face:3',
          hash: 20,
          geometry: {
            surfaceType: 'cylinder',
            radius: 5,
            center: { x: 0, y: 0, z: 7 },
            axisStart: { x: 0, y: 0, z: 0 },
            axisEnd: { x: 0, y: 0, z: 14 },
            axialLength: 14
          }
        }
      ]),
      wall,
      documentWith([])
    );
    expect(moved).toMatchObject({
      topologyId: 'face:3',
      hash: 20,
      radius: 5,
      axisStart: [0, 0, 0],
      axisEnd: [0, 0, 14],
      axialLength: 14
    });
  });
});
