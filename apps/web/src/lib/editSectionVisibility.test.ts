import { describe, expect, it } from 'vitest';
import {
  changedDrawnPoints,
  drawnEditPoints,
  faceMeshPoints,
  radiallyMovedPoints,
  sectionHidesEditPoints
} from './editSectionVisibility';

type Body = Parameters<typeof drawnEditPoints>[0]['committed'][string] & {
  bodyId: string;
};

/** A body of flat triangles, each its own face named `f<index>`. */
function body(bodyId: string, triangles: number[][]): NonNullable<Body> {
  const vertices = new Float32Array(triangles.flat());
  return {
    bodyId,
    mesh: {
      kind: 'mesh',
      vertices,
      indices: Uint32Array.from(
        { length: vertices.length / 3 },
        (_, index) => index
      )
    },
    topology: {
      faces: triangles.map((_, index) => ({
        topologyId: `f${index}`,
        hash: index + 1,
        triangleStart: index,
        triangleCount: 1
      })),
      edges: [],
      vertices: []
    }
  } as unknown as NonNullable<Body>;
}

const list = (points: ArrayLike<number>) => Array.from(points);

// A block's +X side (x = 20, y 0..10, z 0..8) and its top (z = 8).
const side = [20, 0, 0, 20, 10, 0, 20, 0, 8];
const top = [0, 0, 8, 20, 0, 8, 0, 10, 8];
const block = body('block', [side, top]);

describe('faceMeshPoints', () => {
  it('reads only the named face’s triangles', () => {
    expect(list(faceMeshPoints(block, 'f0')!)).toEqual(side);
    expect(list(faceMeshPoints(block, 'f1')!)).toEqual(top);
  });

  it('is null for an unknown face or a mesh that does not cover it', () => {
    expect(faceMeshPoints(block, 'missing')).toBeNull();
    const short = {
      ...block,
      mesh: { ...block.mesh, indices: new Uint32Array([0, 1, 2]) }
    };
    expect(faceMeshPoints(short, 'f1')).toBeNull();
  });
});

describe('radiallyMovedPoints', () => {
  const axisStart = { x: 0, y: 0, z: 0 };
  const axisEnd = { x: 0, y: 0, z: 10 };

  it('moves a wall away from its axis, keeping height and direction', () => {
    const wall = [5, 0, 3, 0, -5, 7];
    expect(list(radiallyMovedPoints(wall, axisStart, axisEnd, 2))).toEqual([
      7, 0, 3, 0, -7, 7
    ]);
    // A bore that shrinks moves in.
    const moved = radiallyMovedPoints([3, 4, 1], axisStart, axisEnd, -2.5);
    expect(moved[0]).toBeCloseTo(1.5);
    expect(moved[1]).toBeCloseTo(2);
    expect(moved[2]).toBe(1);
  });

  it('follows an axis off the origin and slanted', () => {
    const moved = radiallyMovedPoints(
      [10, 0, 0],
      { x: 10, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      1
    );
    // No axis: nothing it can say.
    expect(moved).toHaveLength(0);
    const slanted = radiallyMovedPoints(
      [1, -1, 5],
      { x: 0, y: 0, z: 5 },
      { x: 1, y: 1, z: 5 },
      Math.SQRT2
    );
    expect(slanted[0]).toBeCloseTo(2);
    expect(slanted[1]).toBeCloseTo(-2);
    expect(slanted[2]).toBeCloseTo(5);
  });

  it('leaves a point on the axis where it is, and never crosses it', () => {
    expect(list(radiallyMovedPoints([0, 0, 4], axisStart, axisEnd, 3))).toEqual(
      [0, 0, 4]
    );
    expect(
      list(radiallyMovedPoints([2, 0, 4], axisStart, axisEnd, -5))
    ).toEqual([0, 0, 4]);
  });
});

describe('changedDrawnPoints', () => {
  it('is empty while the body is drawn from its committed mesh', () => {
    expect(changedDrawnPoints({ block }, [block], ['block'])).toHaveLength(0);
  });

  it('keeps only the vertices the preview added or moved', () => {
    // A draft leans the side face: its top edge goes to x = 18, its base
    // (the hinge) stays; the top face is trimmed to the new edge.
    const drafted = body('block', [
      [20, 0, 0, 20, 10, 0, 18, 0, 8],
      [0, 0, 8, 18, 0, 8, 0, 10, 8]
    ]);
    expect(list(changedDrawnPoints({ block }, [drafted], ['block']))).toEqual([
      18, 0, 8, 18, 0, 8
    ]);
  });

  it('treats a rebuild of the same surface as unchanged', () => {
    const rebuilt = body('block', [
      side.map((value) => value + 1e-9),
      top.map((value, index) => (index % 3 === 0 ? value - 4e-7 : value))
    ]);
    expect(changedDrawnPoints({ block }, [rebuilt], ['block'])).toHaveLength(0);
  });

  it('reads a result drawn under a new id against the picked body', () => {
    const result = body('thickened', [[25, 0, 0, 25, 10, 0, 25, 0, 8], top]);
    expect(
      list(changedDrawnPoints({ block }, [block, result], ['block']))
    ).toEqual([25, 0, 0, 25, 10, 0, 25, 0, 8]);
  });

  it('leaves bodies the edit does not touch alone', () => {
    const other = body('other', [[50, 0, 0, 60, 0, 0, 50, 5, 0]]);
    const rebuiltOther = body('other', [[50, 0, 0, 61, 0, 0, 50, 5, 0]]);
    expect(
      changedDrawnPoints({ block, other }, [block, rebuiltOther], ['block'])
    ).toHaveLength(0);
  });
});

describe('sectionHidesEditPoints', () => {
  const wall = [[20, 0, 0, 20, 10, 8]];

  it('reports a point on the cut-away side, and only then', () => {
    // YZ at x = 10 cuts away x > 10.
    expect(sectionHidesEditPoints(wall, { plane: 'YZ', offset: 10 })).toBe(
      true
    );
    expect(sectionHidesEditPoints(wall, { plane: 'YZ', offset: 30 })).toBe(
      false
    );
    // XZ at y = 5 cuts away y > 5: the wall's far end.
    expect(sectionHidesEditPoints(wall, { plane: 'XZ', offset: 5 })).toBe(true);
  });

  it('follows the kept side of a flipped cut', () => {
    expect(
      sectionHidesEditPoints(wall, { plane: 'YZ', offset: 10, flipped: true })
    ).toBe(false);
    expect(
      sectionHidesEditPoints(wall, { plane: 'XY', offset: 4, flipped: true })
    ).toBe(true);
  });

  it('counts points lying in the cut plane as shown', () => {
    expect(sectionHidesEditPoints(wall, { plane: 'YZ', offset: 20 })).toBe(
      false
    );
    expect(
      sectionHidesEditPoints(wall, { plane: 'YZ', offset: 20 - 1e-6 })
    ).toBe(false);
    expect(
      sectionHidesEditPoints(wall, { plane: 'YZ', offset: 20 - 1e-3 })
    ).toBe(true);
  });

  it('says nothing with no points or a cut it cannot place', () => {
    expect(sectionHidesEditPoints([], { plane: 'YZ', offset: 0 })).toBe(false);
    expect(
      sectionHidesEditPoints(wall, { plane: 'YZ', offset: Number.NaN })
    ).toBe(false);
  });
});

describe('drawnEditPoints', () => {
  const faces = [{ bodyId: 'block', topologyId: 'f0' }];

  it('reads a shell’s inner wall the cut hides, not merely the cut', () => {
    // The opening (the side face) lies clear of a cut at x = 21; the
    // preview's inner wall at x = 22 does not.
    const shelled = body('block', [side, top, [22, 0, 0, 22, 10, 0, 22, 0, 8]]);
    const cut = { plane: 'YZ', offset: 21 } as const;
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ committed: { block }, drawn: [block], faces }),
        cut
      )
    ).toBe(false);
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ committed: { block }, drawn: [shelled], faces }),
        cut
      )
    ).toBe(true);
    // A cut beyond both keeps the whole edit in view.
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ committed: { block }, drawn: [shelled], faces }),
        { plane: 'YZ', offset: 30 }
      )
    ).toBe(false);
  });

  it('reads the picked face where it is, before any preview', () => {
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ committed: { block }, drawn: [block], faces }),
        { plane: 'XY', offset: 4 }
      )
    ).toBe(true);
  });

  it('reads the viewer’s radial proxy over the frame', () => {
    // A cylinder wall of radius 5 about z, 0..10 high.
    const wall = body('can', [[5, 0, 0, 0, 5, 10, -5, 0, 10]]);
    const radial = {
      committed: { can: wall },
      drawn: [wall],
      faces: [{ bodyId: 'can', topologyId: 'f0' }]
    };
    const axis = {
      axisStart: { x: 0, y: 0, z: 0 },
      axisEnd: { x: 0, y: 0, z: 10 }
    };
    const cut = { plane: 'YZ', offset: 6 } as const;
    expect(sectionHidesEditPoints(drawnEditPoints(radial), cut)).toBe(false);
    // The proxy draws the wall at radius 8, past the cut at x = 6.
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ ...radial, radialProxy: { ...axis, delta: 3 } }),
        cut
      )
    ).toBe(true);
    // Under the proxy, an exact frame (here a wall at radius 9) is not
    // what is on screen.
    const frame = body('can', [[9, 0, 0, 0, 9, 10, -9, 0, 10]]);
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({
          ...radial,
          drawn: [frame],
          radialProxy: { ...axis, delta: 0.5 }
        }),
        cut
      )
    ).toBe(false);
    // Once the proxy is gone the frame is: its wall at radius 9.
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({ ...radial, drawn: [frame], radialProxy: null }),
        cut
      )
    ).toBe(true);
  });

  it('reads nothing for a hidden or consumed body', () => {
    const cut = { plane: 'XY', offset: 4 } as const;
    expect(
      drawnEditPoints({
        committed: { block },
        drawn: [block],
        faces,
        hiddenBodyIds: new Set(['block'])
      })
    ).toEqual([]);
    expect(
      sectionHidesEditPoints(
        drawnEditPoints({
          committed: { block: { ...block, consumed: true } },
          drawn: [],
          faces
        }),
        cut
      )
    ).toBe(false);
  });
});
