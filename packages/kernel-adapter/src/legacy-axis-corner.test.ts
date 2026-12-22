import { beforeAll, describe, expect, it } from 'vitest';
import {
  faceCenterRecordedWith,
  faceFingerprint,
  faceHandlesByFingerprint,
  formerFaceIdentity
} from './exact-witnesses';
import { RemusKernel } from './remus-runtime';

type Profile = readonly (readonly [number, number])[];

/** Profile corners as (radius, height), revolved about the Z axis. */
const CORNER_ON_AXIS: Profile = [
  [2, 0],
  [6, 0],
  [0, 8]
];
const EDGE_ON_AXIS: Profile = [
  [0, 0],
  [5, 0],
  [5, 5],
  [0, 5]
];
const CLEAR_OF_AXIS: Profile = [
  [2, 0],
  [6, 0],
  [3, 8]
];

/** The sketch plane of the recorded documents: height runs down -Z. */
function revolved(kernel: RemusKernel, profile: Profile, degrees: number) {
  const wire = kernel.makePolygonWire(
    Float64Array.from(
      profile.flatMap(([radius, height]) => [radius, 0, -height])
    )
  );
  return kernel.revolve(
    kernel.makeFaceFromWire(wire),
    ...([0, 0, 0, 0, 0, -1] as const),
    degrees
  );
}

function formerHashes(kernel: RemusKernel, solid: number): number[] {
  return Array.from(kernel.getSolidFaces(solid)).flatMap(
    (face) => formerFaceIdentity(kernel, face)?.hash ?? []
  );
}

describe('identities of partial revolve faces from before remus#2906', () => {
  let kernel: RemusKernel;

  beforeAll(() => {
    kernel = new RemusKernel();
  });

  // Every pair below was read from Remus 2026.3.41 (86c5a127c), not computed
  // here: the published hash, then the pre-ADR-011 hash of the same face.
  it.each([
    [
      'a corner on the axis',
      CORNER_ON_AXIS,
      [
        [3325162281, 1645788145, 'cone', 8.635412228943434],
        [3652563548, 53531973, 'cone', 31.415926535898148]
      ]
    ],
    [
      'an edge along the axis',
      EDGE_ON_AXIS,
      [
        [3651345663, 494929428, 'plane', 13.089969389957476],
        [3893523769, 286468298, 'plane', 13.089969389957476]
      ]
    ]
  ] as const)('finds the one face for %s', (_name, profile, recorded) => {
    const solid = revolved(kernel, profile, 60);
    const byHash = faceHandlesByFingerprint(kernel, solid);
    for (const [hash, legacyHash, surface, area] of recorded) {
      const [face, ...others] = byHash.get(hash) ?? [];
      expect(others).toEqual([]);
      expect(face).toBeDefined();
      expect(byHash.get(legacyHash)).toEqual([face]);
      expect(kernel.getSurfaceType(face!)).toBe(surface);
      expect(kernel.faceArea(face!, 0.01)).toBeCloseTo(area, 6);
      // The face keeps its current identity; the former one is beside it.
      expect(faceFingerprint(kernel, face!)).not.toBe(hash);
      expect(faceCenterRecordedWith(kernel, face!, hash)).not.toBeNull();
      expect(
        faceCenterRecordedWith(kernel, face!, faceFingerprint(kernel, face!))
      ).toBeNull();
    }
    expect(formerHashes(kernel, solid).sort()).toEqual(
      recorded.map(([hash]) => hash).sort()
    );
  });

  it('gives no former identity to a whole turn or a profile off the axis', () => {
    for (const [profile, degrees] of [
      [CORNER_ON_AXIS, 360],
      [EDGE_ON_AXIS, 360],
      [CLEAR_OF_AXIS, 60],
      [CLEAR_OF_AXIS, 180]
    ] as const) {
      expect(formerHashes(kernel, revolved(kernel, profile, degrees))).toEqual(
        []
      );
    }
  });

  it('does not find a face that really changed', () => {
    const recorded = 3652563548;
    for (const solid of [
      revolved(kernel, CORNER_ON_AXIS, 61),
      revolved(kernel, CORNER_ON_AXIS, 360),
      revolved(
        kernel,
        [
          [2, 0],
          [6, 0],
          [0, 8.001]
        ],
        60
      )
    ]) {
      expect(
        faceHandlesByFingerprint(kernel, solid).get(recorded)
      ).toBeUndefined();
    }
  });

  it('keeps two faces that share a former identity ambiguous', () => {
    const faces = [
      ...kernel.getSolidFaces(revolved(kernel, CORNER_ON_AXIS, 60)),
      ...kernel.getSolidFaces(revolved(kernel, CORNER_ON_AXIS, 60))
    ];
    const both = Object.create(kernel, {
      getSolidFaces: { value: () => Uint32Array.from(faces) }
    }) as RemusKernel;
    expect(faceHandlesByFingerprint(both, 0).get(3652563548)).toHaveLength(2);
  });

  it('lets a current identity answer before a former one', () => {
    const solid = revolved(kernel, CORNER_ON_AXIS, 60);
    for (const face of kernel.getSolidFaces(solid)) {
      expect(
        faceHandlesByFingerprint(kernel, solid).get(
          faceFingerprint(kernel, face)
        )
      ).toEqual([face]);
    }
  });
});
