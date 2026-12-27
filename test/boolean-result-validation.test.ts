import { describe, expect, it } from 'vitest';
import {
  countFaceConnectedComponents,
  droppedUnionOperandWarning,
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh,
  unifyCopyChecked
} from '../packages/kernel-adapter/src/boolean-result-validation';

const TETRAHEDRON_POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const TETRAHEDRON_INDICES = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];

describe('boolean result validation', () => {
  it.each([1, 1 / 25.4, 1000])(
    'welds f32 copies across cell boundaries at scale %s',
    (scale) => {
      const positions = TETRAHEDRON_INDICES.flatMap((vertex, index) => [
        TETRAHEDRON_POSITIONS[3 * vertex]! * scale,
        (TETRAHEDRON_POSITIONS[3 * vertex + 1]! +
          0.5e-6 +
          (index % 2 ? 2e-8 : -2e-8)) *
          scale,
        TETRAHEDRON_POSITIONS[3 * vertex + 2]! * scale
      ]);
      expect(
        inspectTriangleMeshClosure(
          new Float32Array(positions),
          positions
            .map((_, index) => index)
            .filter((index) => index % 3 === 0)
            .map((index) => index / 3)
        )
      ).toEqual({
        boundaryEdges: 0,
        nonManifoldEdges: 0,
        inconsistentWindingEdges: 0,
        triangles: 4
      });
    }
  );

  it('keeps an opening larger than the existing weld tolerance open', () => {
    const positions = TETRAHEDRON_INDICES.flatMap((vertex) =>
      TETRAHEDRON_POSITIONS.slice(3 * vertex, 3 * vertex + 3)
    );
    positions[0] = 1.2e-6;
    const closure = inspectTriangleMeshClosure(
      positions,
      TETRAHEDRON_INDICES.map((_, index) => index)
    );
    expect(closure.boundaryEdges).toBeGreaterThan(0);
    expect(isClosedConsistentlyOrientedMesh(closure)).toBe(false);
  });

  it('diagnoses the exact extent lost by the M4 tangent-boss fuse', () => {
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Plate',
            bounds: {
              min: { x: 0, y: 0, z: 0 },
              max: { x: 60, y: 40, z: 8 }
            }
          },
          {
            name: 'Boss',
            bounds: {
              min: { x: 0, y: 10, z: 0 },
              max: { x: 20, y: 30, z: 16 }
            }
          }
        ],
        result: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 60, y: 40, z: 8 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toBe(
      'Union dropped geometry from operand "Boss": the result\'s maximum z is 8 mm, but the operand reaches 16 mm (8 mm missing). A cylindrical boss can trigger this kernel failure at exact tangency; move the operand slightly off tangency while keeping positive overlap, then try again.'
    );
  });

  it('does not call a curved operand\'s facet sag "dropped geometry"', () => {
    // The reported case: a 12 mm-diameter cylinder fused to a box came back
    // faceted, so its polygonal wall inscribed 0.01232764 mm inside the exact
    // circle. The old bound allowed only 0.1% of the operand's span (0.012 mm)
    // and warned by a third of a micron, telling the user to move a body.
    // A faceted boundary may inscribe by up to the tessellation deflection,
    // which is what the operand is now allowed.
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Cylinder Body',
            bounds: {
              min: { x: -6, y: -6, z: 0 },
              max: { x: 6, y: 6, z: 24 }
            },
            curvedExtents: { min: { x: true } }
          }
        ],
        result: {
          min: { x: -5.987672, y: -6, z: 0 },
          max: { x: 6, y: 6, z: 24 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toBeNull();
  });

  it('still catches a curved operand losing more than the deflection', () => {
    // The allowance is the deflection, not a blank cheque: a drop an order of
    // magnitude past it is real geometry loss and must still be reported.
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Cylinder Body',
            bounds: {
              min: { x: -6, y: -6, z: 0 },
              max: { x: 6, y: 6, z: 24 }
            },
            curvedExtents: { min: { x: true } }
          }
        ],
        result: {
          min: { x: -5.1, y: -6, z: 0 },
          max: { x: 6, y: 6, z: 24 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toContain('Union dropped geometry from operand "Cylinder Body"');
  });

  it('keeps the tight bound for a planar operand, whose corners survive faceting', () => {
    // A box's extremes are vertices; faceting cannot inscribe them. A loss
    // there is real even when it is smaller than the deflection.
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Box Body',
            bounds: {
              min: { x: 0, y: 0, z: 0 },
              max: { x: 30, y: 18, z: 24 }
            },
            curvedExtents: {}
          }
        ],
        result: {
          min: { x: 0.05, y: 0, z: 0 },
          max: { x: 30, y: 18, z: 24 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toContain('Union dropped geometry from operand "Box Body"');
  });

  it('keeps tight bounds on planar extrema of an otherwise curved operand', () => {
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Cylinder Body',
            bounds: {
              min: { x: -6, y: -6, z: 0 },
              max: { x: 6, y: 6, z: 24 }
            },
            curvedExtents: {
              min: { x: true, y: true },
              max: { x: true, y: true }
            }
          }
        ],
        result: {
          min: { x: -6, y: -6, z: 0 },
          max: { x: 6, y: 6, z: 23.95 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toContain('maximum z');
  });

  it('preserves contained, touching, overlapping, and crossing union extents', () => {
    const result = {
      min: { x: -3, y: 0, z: 0 },
      max: { x: 60, y: 40, z: 20 }
    };
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Plate',
            bounds: {
              min: { x: 0, y: 0, z: 0 },
              max: { x: 60, y: 40, z: 8 }
            }
          },
          {
            name: 'Crossing boss',
            bounds: {
              min: { x: -3, y: 6, z: 0 },
              max: { x: 9, y: 18, z: 20 }
            }
          },
          {
            name: 'Contained insert',
            bounds: {
              min: { x: 10, y: 10, z: 1 },
              max: { x: 12, y: 12, z: 3 }
            }
          }
        ],
        result,
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toBeNull();
  });

  it('tolerates scale-aware AABB noise without hiding a material loss', () => {
    const operand = {
      name: 'Large body',
      bounds: {
        min: { x: 1_000_000, y: 0, z: 0 },
        max: { x: 2_000_000, y: 1_000_000, z: 1_000_000 }
      }
    };
    expect(
      droppedUnionOperandWarning({
        operands: [operand],
        result: {
          min: { ...operand.bounds.min },
          max: { ...operand.bounds.max, z: operand.bounds.max.z - 0.0001 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toBeNull();
    expect(
      droppedUnionOperandWarning({
        operands: [operand],
        result: {
          min: { ...operand.bounds.min },
          max: { ...operand.bounds.max, z: operand.bounds.max.z - 1 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toContain('1 mm missing');
  });

  it('leaves faceted curved-surface AABB shrinkage to the facet diagnostic', () => {
    expect(
      droppedUnionOperandWarning({
        operands: [
          {
            name: 'Cylinder',
            bounds: {
              min: { x: -20, y: -20, z: 0 },
              max: { x: 20, y: 20, z: 40 }
            }
          }
        ],
        result: {
          min: { x: -19.98754125, y: -20, z: 0 },
          max: { x: 20, y: 20, z: 40 }
        },
        units: 'mm',
        approximationTolerance: 0.08
      })
    ).toBeNull();
  });

  it('counts exact face-connected components from edge adjacency', () => {
    expect(
      countFaceConnectedComponents([10, 20, 30, 40], {
        edgeA: [10, 20],
        edgeB: [20, 30],
        edgeC: [30],
        edgeD: [40]
      })
    ).toBe(2);
    expect(
      countFaceConnectedComponents([10, 20, 30], {
        edgeA: [10, 20],
        edgeB: [20, 30]
      })
    ).toBe(1);
  });

  it('accepts only closed, manifold, consistently wound triangle meshes', () => {
    const closed = inspectTriangleMeshClosure(
      TETRAHEDRON_POSITIONS,
      TETRAHEDRON_INDICES
    );
    expect(closed).toEqual({
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      inconsistentWindingEdges: 0,
      triangles: 4
    });
    expect(isClosedConsistentlyOrientedMesh(closed)).toBe(true);

    const translatedAndScaled = inspectTriangleMeshClosure(
      TETRAHEDRON_POSITIONS.map(
        (value, index) => value * 1e6 + [1e9, -2e9, 5e8][index % 3]!
      ),
      TETRAHEDRON_INDICES
    );
    expect(isClosedConsistentlyOrientedMesh(translatedAndScaled)).toBe(true);

    const open = inspectTriangleMeshClosure(
      TETRAHEDRON_POSITIONS,
      TETRAHEDRON_INDICES.slice(0, 9)
    );
    expect(open.boundaryEdges).toBe(3);
    expect(isClosedConsistentlyOrientedMesh(open)).toBe(false);

    const reversedFace = inspectTriangleMeshClosure(TETRAHEDRON_POSITIONS, [
      0,
      1,
      2,
      ...TETRAHEDRON_INDICES.slice(3)
    ]);
    expect(reversedFace.inconsistentWindingEdges).toBe(3);
    expect(isClosedConsistentlyOrientedMesh(reversedFace)).toBe(false);

    const branching = inspectTriangleMeshClosure(TETRAHEDRON_POSITIONS, [
      ...TETRAHEDRON_INDICES,
      0,
      2,
      1
    ]);
    expect(branching.nonManifoldEdges).toBe(3);
    expect(isClosedConsistentlyOrientedMesh(branching)).toBe(false);
  });

  it('welds per-face duplicated vertices independently of index numbering and ignores collapsed triangles', () => {
    for (const [scale, translation] of [
      [1, 0],
      [1e-7, 0],
      [1e6, 1e9]
    ]) {
      const coordinates = TETRAHEDRON_INDICES.flatMap((vertex) =>
        TETRAHEDRON_POSITIONS.slice(vertex * 3, vertex * 3 + 3).map(
          (value) => value * scale! + translation!
        )
      );
      // Every triangle has its own vertices, as grouped CAD face meshes do.
      const reversed = Array.from({ length: 12 }, (_, i) => 11 - i);
      const positions = reversed.flatMap((i) =>
        coordinates.slice(i * 3, i * 3 + 3)
      );
      const indices = reversed; // Remap back to the original oriented faces.
      expect(
        inspectTriangleMeshClosure(positions, [...indices, 0, 0, 0])
      ).toEqual({
        boundaryEdges: 0,
        nonManifoldEdges: 0,
        inconsistentWindingEdges: 0,
        triangles: 4
      });
      expect(
        inspectTriangleMeshClosure(positions, indices.slice(0, 9))
      ).toMatchObject({ boundaryEdges: 3, triangles: 3 });
      expect(
        inspectTriangleMeshClosure(positions, [
          ...indices,
          ...indices.slice(0, 3)
        ])
      ).toMatchObject({ nonManifoldEdges: 3, triangles: 5 });
    }
  });

  /** The rest of a kernel whose solids have no ball faces to lose. */
  const withoutBalls = {
    copyAndTransformSolid: () => 2,
    getSolidFaces: () => [10, 11],
    getSurfaceType: () => 'plane',
    faceArea: () => 1,
    getAnalyticSurfaceParams: () => 'null',
    unifyFaces: () => 0,
    deleteSolid: () => undefined,
    validateSolidDetailed: () => '{"errorCount":0,"warningCount":0,"issues":[]}'
  };

  it('heals an identity copy and hands back the kernel report on it', () => {
    const unified: number[] = [];
    const matrices: Float64Array[] = [];
    const report = {
      facesMerged: 3,
      inputErrors: 0,
      resultErrors: 0,
      reverted: false
    };
    const kernel = {
      ...withoutBalls,
      copyAndTransformSolid: (_solid: number, matrix: Float64Array) => {
        matrices.push(matrix);
        return 2;
      },
      unifyFacesChecked: (solid: number) => {
        unified.push(solid);
        return JSON.stringify(report);
      }
    };

    expect(unifyCopyChecked(kernel, 1)).toEqual({ candidate: 2, report });
    // Only the copy is unified; the raw result is never touched.
    expect(unified).toEqual([2]);
    expect(Array.from(matrices[0]!)).toEqual([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
    ]);
  });

  it('gives no verdict when healing the copy throws or cannot be read', () => {
    const throwing = {
      ...withoutBalls,
      unifyFacesChecked: () => {
        throw new Error('topology lookup failed');
      }
    };
    expect(unifyCopyChecked(throwing, 1)).toBeNull();
    const unreadable = {
      ...withoutBalls,
      unifyFacesChecked: () => 'not json'
    };
    expect(unifyCopyChecked(unreadable, 1)).toBeNull();
  });
});
