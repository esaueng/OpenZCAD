import { describe, expect, it } from 'vitest';
import {
  countWrittenTriangles,
  exactTriangleHasArea,
  meshWrittenForm,
  meshWrittenForms,
  meshWrittenPrecision,
  meshWrittenPrecisions,
  perFaceTessellation,
  rebuiltWrittenMesh,
  sixDecimals,
  worstWrittenDeviation,
  writtenEdgeQuality,
  writtenFileTally,
  writtenMeshPositions,
  type WrittenSolidMeasure
} from './mesh-written-precision';

const ONE_SOLID = { solidCount: 1, referenceMesh: false };
const TWO_SOLIDS = { solidCount: 2, referenceMesh: false };

describe('the precision each mesh format writes (#2858)', () => {
  it('names each writer’s stored precision', () => {
    expect(meshWrittenPrecision('stl-binary', ONE_SOLID)).toEqual(['float32']);
    expect(meshWrittenPrecision('ply', ONE_SOLID)).toEqual(['float32']);
    expect(meshWrittenPrecision('glb', ONE_SOLID)).toEqual(['float32']);
    expect(meshWrittenPrecision('obj', TWO_SOLIDS)).toEqual(['six-decimals']);
    // 3MF writes six decimals, or every digit for a solid with an
    // underflowing facet area: both are measured.
    expect(meshWrittenPrecision('3mf', TWO_SOLIDS)).toEqual([
      'six-decimals',
      'float64'
    ]);
    // ASCII STL: Remus writes one solid at round-trip precision; several
    // go through `writeAsciiStl` from float32 meshes, as do mesh references.
    expect(meshWrittenPrecision('stl-ascii', ONE_SOLID)).toEqual(['float64']);
    expect(meshWrittenPrecision('stl-ascii', TWO_SOLIDS)).toEqual(['float32']);
    expect(
      meshWrittenPrecision('stl-ascii', { solidCount: 1, referenceMesh: true })
    ).toEqual(['float32']);
    // A package is every precision its formats write; none means float32.
    expect(meshWrittenPrecisions(['3mf', 'obj', 'ply'], ONE_SOLID)).toEqual([
      'six-decimals',
      'float64',
      'float32'
    ]);
    expect(meshWrittenPrecisions(undefined, ONE_SOLID)).toEqual(['float32']);
  });

  it('stores each corner as the file reads it back', () => {
    // 25 km out in centimetres, as the tilted plate of #2498 sits.
    const positions = [25000.123456789, -18000.0000004, 9000.9999996];
    expect([...writtenMeshPositions(positions, 'float64')]).toEqual(positions);
    expect([...writtenMeshPositions(positions, 'float32')]).toEqual(
      positions.map(Math.fround)
    );
    expect([...writtenMeshPositions(positions, 'six-decimals')]).toEqual([
      25000.123457, -18000, 9001
    ]);
    // Six decimals sit far closer than float32 out there.
    expect(
      Math.abs(Math.fround(25000.123456789) - 25000.123456789)
    ).toBeGreaterThan(1e-4);
  });

  it('rounds an exact six-decimal tie to the even digit, as Rust does', () => {
    // 2^-7 = 0.0078125 exactly: `toFixed` writes 0.007813, Rust 0.007812.
    expect((0.0078125).toFixed(6)).toBe('0.007813');
    expect(sixDecimals(0.0078125)).toBe(0.007812);
    expect(sixDecimals(-0.0078125)).toBe(-0.007812);
    // 3 × 2^-7 = 0.0234375: the even digit is the upper one.
    expect(sixDecimals(0.0234375)).toBe(0.023438);
    // 12345 + 2^-8 = 12345.00390625: no tie at six decimals.
    expect(sixDecimals(12345.00390625)).toBe(12345.003906);
    // 2^-21 = 0.000000476837158203125: below half a millionth, no tie.
    expect(sixDecimals(2 ** -21)).toBe(0);
    // Off a tie, both agree.
    expect(sixDecimals(0.1234565)).toBe(Number((0.1234565).toFixed(6)));
    expect(sixDecimals(2 ** 60)).toBe(2 ** 60);
    expect(sixDecimals(0)).toBe(0);
    expect(Object.is(sixDecimals(-0), -0)).toBe(true);
  });

  it('keeps the worst precision, and float32 without float64 corners', () => {
    const float32 = Float32Array.from([0.1]);
    const measure = (positions: ArrayLike<number>) => ({
      maxDeviation: Math.abs(positions[0]! - 0.1)
    });
    const exact = () => Float64Array.from([0.1]);
    expect(
      worstWrittenDeviation(['float64'], float32, exact, measure).maxDeviation
    ).toBe(0);
    expect(
      worstWrittenDeviation(['float64', 'float32'], float32, exact, measure)
        .maxDeviation
    ).toBe(Math.abs(Math.fround(0.1) - 0.1));
  });

  it('refuses a text precision without the float64 corners', () => {
    // A planar facet at z = 2^-7: float32 holds it exactly, so its float32
    // deviation is zero, but six decimals write 0.007812, half a millionth
    // off the plane. Without the float64 corners of the same mesh the
    // check cannot measure that, and must not report the float32 zero.
    const z = 0.0078125;
    const float32 = Float32Array.from([0, 0, z, 1, 0, z, 0, 1, z]);
    const offPlane = (positions: ArrayLike<number>) => ({
      maxDeviation: Math.max(
        ...[2, 5, 8].map((i) => Math.abs(positions[i]! - z))
      )
    });
    expect(
      offPlane(writtenMeshPositions(Float64Array.from(float32), 'six-decimals'))
        .maxDeviation
    ).toBeGreaterThan(4e-7);
    for (const precision of ['six-decimals', 'float64'] as const)
      expect(() =>
        worstWrittenDeviation([precision], float32, () => null, offPlane)
      ).toThrow(/could not read this tessellation/);
    // A float32 file needs no float64 corners.
    let asked = false;
    expect(
      worstWrittenDeviation(
        ['float32'],
        float32,
        () => {
          asked = true;
          return null;
        },
        offPlane
      ).maxDeviation
    ).toBe(0);
    expect(asked).toBe(false);
  });
});

describe('the mesh each format writes (#2926)', () => {
  const REFERENCE = { solidCount: 1, referenceMesh: true };

  it('names each writer’s tessellation and the triangles it keeps', () => {
    // OBJ, PLY and glTF mesh each face on its own; OBJ and glTF keep every
    // triangle, PLY's sanitizer drops float32 zero areas.
    expect(meshWrittenForm('obj', ONE_SOLID)).toEqual({
      tessellation: 'per-face',
      precisions: ['six-decimals'],
      kept: []
    });
    expect(meshWrittenForm('ply', ONE_SOLID)).toEqual({
      tessellation: 'per-face',
      precisions: ['float32'],
      kept: ['float32']
    });
    expect(meshWrittenForm('glb', ONE_SOLID)).toMatchObject({
      tessellation: 'per-face',
      kept: []
    });
    // 3MF: Remus's exact filter, then the sanitizer on six decimals.
    expect(meshWrittenForm('3mf', ONE_SOLID)).toMatchObject({
      tessellation: 'grouped',
      kept: ['exact-float64', 'six-decimals']
    });
    // STL: Remus's one-solid ASCII keeps exact float64 areas; several
    // solids go through `writeAsciiStl`'s float32 test; a file with a mesh
    // reference keeps every triangle, binary or ASCII.
    expect(meshWrittenForm('stl-ascii', ONE_SOLID).kept).toEqual([
      'exact-float64'
    ]);
    expect(meshWrittenForm('stl-ascii', TWO_SOLIDS).kept).toEqual(['float32']);
    expect(meshWrittenForm('stl-binary', ONE_SOLID).kept).toEqual(['float32']);
    for (const format of ['stl-ascii', 'stl-binary'] as const)
      expect(meshWrittenForm(format, REFERENCE)).toEqual({
        tessellation: 'grouped',
        precisions: ['float32'],
        kept: []
      });
  });

  it('measures every format rebuilt at an explicit angle (#2946)', () => {
    expect(
      meshWrittenForms(['obj', 'ply'], ONE_SOLID).map((f) => f.tessellation)
    ).toEqual(['per-face', 'per-face']);
    // The writers are handed solids re-made from the grouped mesh then.
    expect(
      meshWrittenForms(['obj', 'ply', '3mf', 'stl-binary'], ONE_SOLID, 0.2).map(
        (f) => f.tessellation
      )
    ).toEqual(['rebuilt', 'rebuilt', 'rebuilt', 'rebuilt']);
    // Beside a mesh reference, STL is written from the grouped mesh at the
    // angle itself (`referenceExportMeshes`), with no rebuild.
    const withReference = { solidCount: 1, referenceMesh: true };
    expect(
      meshWrittenForms(
        ['stl-binary', 'stl-ascii', '3mf'],
        withReference,
        0.2
      ).map((f) => f.tessellation)
    ).toEqual(['grouped', 'grouped', 'rebuilt']);
    expect(meshWrittenForms(undefined, ONE_SOLID)).toEqual([
      meshWrittenForm('stl-binary', ONE_SOLID)
    ]);
  });

  it('decides a float64 area exactly, as Remus does', () => {
    const area = (...corners: number[]) =>
      exactTriangleHasArea(corners, 0, 1, 2);
    expect(area(0, 0, 0, 1, 0, 0, 0, 1, 0)).toBe(true);
    // A coincident corner, and three collinear ones.
    expect(area(0, 0, 0, 1, 0, 0, 1, 0, 0)).toBe(false);
    expect(area(0, 0, 0, 1, 1, 1, 2, 2, 2)).toBe(false);
    // 2^24 + 1 has no float32 but is exact in float64.
    const far = 2 ** 24;
    expect(area(far, 0, 0, far + 1, 0, 0, far, 1, 0)).toBe(true);
    // A sliver of height 2^-60 beside unit lengths: its cross product is
    // below the float64 rounding margin, so it is decided on integers.
    expect(area(0, 0, 0, 1, 0, 0, 0.5, 2 ** -60, 0)).toBe(true);
    // Collinear in exact arithmetic though the float64 cross product of
    // the rounded differences need not be zero: 0.1 · 3 is not 0.3.
    expect(area(0.1, 0.2, 0.3, 0.2, 0.4, 0.6, 0.4, 0.8, 1.2)).toBe(false);
    // Subnormal corners still have area.
    expect(area(0, 0, 0, 2 ** -1074, 0, 0, 0, 2 ** -1074, 0)).toBe(true);
    // Coordinates more than 800 binades apart: Remus cannot tell such a
    // triangle from a collinear one and drops it.
    expect(area(2 ** 400, 0, 0, 0, 2 ** -401, 0, 0, 0, 1)).toBe(false);
    expect(area(2 ** 300, 0, 0, 0, 2 ** -300, 0, 0, 0, 1)).toBe(true);
    // Non-finite corners are dropped, not thrown.
    expect(area(Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0)).toBe(false);
    // Products past float64's range are decided exactly too.
    expect(area(0, 0, 0, 2 ** 600, 0, 0, 0, 2 ** 600, 0)).toBe(true);
  });

  it('counts the triangles that pass every filter', () => {
    const far = 2 ** 24;
    // Two triangles of a face at x = 2^24 .. 2^24 + 1: zero area at
    // float32, real in float64.
    const float64 = Float64Array.from([
      far,
      0,
      0,
      far + 1,
      0,
      0,
      far + 1,
      1,
      0,
      far,
      1,
      0
    ]);
    const indices = [0, 1, 2, 0, 2, 3];
    const float32 = Float32Array.from(float64);
    expect(countWrittenTriangles(indices, [])).toBe(2);
    expect(
      countWrittenTriangles(indices, [{ exact: true, positions: float64 }])
    ).toBe(2);
    expect(
      countWrittenTriangles(indices, [{ exact: false, positions: float32 }])
    ).toBe(0);
    expect(
      countWrittenTriangles(indices, [
        { exact: true, positions: float64 },
        { exact: false, positions: float32 }
      ])
    ).toBe(0);
  });

  it('merges each face’s own mesh in face order', () => {
    const freed: number[] = [];
    const meshes: Record<number, { positions: number[]; indices: number[] }> = {
      7: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      3: {
        positions: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
        indices: [0, 1, 2, 0, 2, 3]
      }
    };
    const kernel = {
      tessellateFace: (face: number, deflection: number) => {
        expect(deflection).toBe(0.1);
        return {
          positions: Float64Array.from(meshes[face]!.positions),
          indices: Uint32Array.from(meshes[face]!.indices),
          free: () => freed.push(face)
        };
      }
    } as unknown as Parameters<typeof perFaceTessellation>[0];
    const mesh = perFaceTessellation(kernel, [7, 3], 0.1);
    expect([...mesh.faceOffsets]).toEqual([0, 3, 9]);
    expect([...mesh.indices]).toEqual([0, 1, 2, 3, 4, 5, 3, 5, 6]);
    expect(mesh.positions).toHaveLength(21);
    expect(freed).toEqual([7, 3]);
  });
});

describe('the mesh written from an angle’s rebuild (#2946)', () => {
  // The solid's grouped mesh at the angle, float64 corners: a unit square in
  // z = 0 (face 0: two triangles) and a triangle in x = 0 standing on the
  // square's edge from (0, 0, 0) to (0, 1, 0) (face 1).
  const source = {
    positions: Float64Array.from([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0.5, 0.3
    ]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 0, 3, 4]),
    faceOffsets: Uint32Array.from([0, 6, 9])
  };
  /** A fake kernel meshing each rebuilt solid as `meshes` lists it. */
  const kernelOf = (
    meshes: Record<number, { positions: number[]; indices: number[] }>,
    float64: (solid: number) => unknown = (solid) =>
      JSON.stringify({ ...meshes[solid], faceOffsets: [] }),
    expected = 0.1
  ) => {
    const freed: number[] = [];
    const kernel = {
      tessellateSolidGrouped: (
        solid: number,
        deflection: number,
        angular: number | null
      ) => {
        expect([deflection, angular]).toEqual([expected, null]);
        return float64(solid);
      },
      tessellateSolidGroupedBinary: (solid: number, deflection: number) => {
        expect(deflection).toBe(expected);
        return {
          positions: Float32Array.from(meshes[solid]!.positions),
          indices: Uint32Array.from(meshes[solid]!.indices),
          faceOffsets: Uint32Array.from([0, meshes[solid]!.indices.length]),
          free: () => freed.push(solid)
        };
      }
    } as unknown as Parameters<typeof rebuiltWrittenMesh>[0];
    return { kernel, freed };
  };

  it('traces each rebuilt triangle to its face, in any order', () => {
    // Two rebuilt solids, corners renumbered and triangles reordered, as
    // `importIndexedMesh` hands them back.
    const { kernel, freed } = kernelOf({
      11: {
        positions: [0, 0.5, 0.3, 1, 1, 0, 0, 0, 0, 0, 1, 0],
        indices: [2, 3, 0, 1, 3, 2]
      },
      12: { positions: [1, 1, 0, 0, 0, 0, 1, 0, 0], indices: [2, 0, 1] }
    });
    const mesh = rebuiltWrittenMesh(kernel, source, 2, [11, 12], 0.1);
    // Face 0: solid 12's triangle and solid 11's second; face 1: the first.
    expect([...mesh.faceOffsets]).toEqual([0, 6, 9]);
    expect([...mesh.indices]).toEqual([1, 3, 2, 6, 4, 5, 2, 3, 0]);
    expect(mesh.float64).toHaveLength(21);
    expect([...mesh.positions]).toEqual([...mesh.float64].map(Math.fround));
    expect(freed).toEqual([11, 12]);
  });

  it('traces a triangle every corner of which the weld moved', () => {
    // A unit cap (face 0) at z = 2 over a band 9e-8 high (face 1), and a
    // wall triangle (face 2) under the band's bottom edge. The weld moves
    // all four cap corners onto the band's bottom ring: the band's
    // triangles lose their area, and the cap keeps none of its own corners.
    const L = 2 - 9e-8;
    const ring = (z: number) => [0, 0, z, 1, 0, z, 1, 1, z, 0, 1, z];
    const capped = {
      positions: Float64Array.from([...ring(L), ...ring(2), 0.5, 0, 0]),
      indices: Uint32Array.from([
        ...[4, 5, 6, 4, 6, 7],
        ...[0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5],
        ...[2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
        ...[0, 1, 8]
      ]),
      faceOffsets: Uint32Array.from([0, 6, 30, 33])
    };
    const { kernel } = kernelOf(
      {
        1: {
          positions: [...ring(L), 0.5, 0, 0],
          indices: [0, 1, 2, 0, 2, 3, 0, 1, 4]
        }
      },
      undefined,
      1e-8
    );
    const mesh = rebuiltWrittenMesh(kernel, capped, 3, [1], 1e-8);
    expect([...mesh.faceOffsets]).toEqual([0, 6, 6, 9]);
    expect([...mesh.indices]).toEqual([0, 1, 2, 0, 2, 3, 0, 1, 4]);
  });

  it('refuses a triangle it cannot trace rather than guess its face', () => {
    // Corners the source never held: measured against the nearest face,
    // the triangle could read nearer than the one it came from.
    const { kernel } = kernelOf({
      1: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 5, 5, 5, 6, 5, 5, 5, 6, 5],
        indices: [0, 1, 2, 3, 4, 5]
      }
    });
    expect(() => rebuiltWrittenMesh(kernel, source, 2, [1], 0.1)).toThrow(
      /could not trace a triangle/
    );
  });

  it('does not trace a welded triangle by an edge the weld made', () => {
    // A band 5e-8 high (face 0) under a triangle (face 1) standing on its
    // top edge. The rebuild welds the band's top corners onto its bottom
    // ones: the band's triangles lose their area, and face 1's triangle
    // now stands on the band's bottom edge, which only face 0 owns.
    const EPS = 5e-8;
    const band = {
      positions: Float64Array.from([
        0,
        0,
        0,
        1,
        0,
        0,
        1,
        0,
        EPS,
        0,
        0,
        EPS,
        0.5,
        0,
        1
      ]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 3, 2, 4]),
      faceOffsets: Uint32Array.from([0, 6, 9])
    };
    const { kernel } = kernelOf({
      1: { positions: [0, 0, 0, 1, 0, 0, 0.5, 0, 1], indices: [0, 1, 2] }
    });
    const mesh = rebuiltWrittenMesh(kernel, band, 2, [1], 0.1);
    expect([...mesh.faceOffsets]).toEqual([0, 0, 3]);
  });

  it('traces a welded triangle smaller than the weld moved it', () => {
    // A wall triangle (face 0) whose 1.5e-7 mm bottom edge the rebuild
    // moved 9e-8 mm down onto a band's (face 1): it is still the wall's.
    const [W, H] = [1.5e-7, 1.00000009];
    const wall = {
      positions: Float64Array.from([
        0,
        0,
        H,
        W,
        0,
        H,
        0,
        0,
        2,
        0,
        0,
        1,
        W,
        0,
        1
      ]),
      indices: Uint32Array.from([0, 1, 2, 3, 4, 1, 3, 1, 0]),
      faceOffsets: Uint32Array.from([0, 3, 9])
    };
    const { kernel } = kernelOf(
      { 1: { positions: [0, 0, 1, W, 0, 1, 0, 0, 2], indices: [0, 1, 2] } },
      undefined,
      1e-8
    );
    // Whatever the deflection, even one finer than the weld.
    const mesh = rebuiltWrittenMesh(kernel, wall, 2, [1], 1e-8);
    expect([...mesh.faceOffsets]).toEqual([0, 3, 3]);
  });

  it('refuses rather than trace triangles it cannot read at float64', () => {
    const { kernel } = kernelOf(
      { 1: { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], indices: [0, 1, 2] } },
      () => null
    );
    expect(() => rebuiltWrittenMesh(kernel, source, 2, [1], 0.1)).toThrow(
      /could not read this tessellation/
    );
  });
});

describe('the edges and refusals of the file a format writes (#2991)', () => {
  // A unit tetrahedron, closed.
  const tetra = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const tetraIndices = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2];
  const all = (indices: readonly number[]) =>
    Array.from({ length: indices.length / 3 }, (_, t) => t * 3);

  it('reads a closed mesh as closed, and an empty one as nothing', () => {
    expect(writtenEdgeQuality(tetraIndices, all(tetraIndices), tetra)).toEqual({
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      watertight: true
    });
    expect(writtenEdgeQuality(tetraIndices, [], tetra)).toEqual({
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      watertight: false
    });
  });

  it('opens the edges of a triangle the file drops', () => {
    expect(writtenEdgeQuality(tetraIndices, [0, 3, 6], tetra)).toEqual({
      boundaryEdges: 3,
      nonManifoldEdges: 0,
      watertight: false
    });
  });

  it('joins corners stored at one point, as a reader of the file does', () => {
    // Two faces of a sliver box whose x faces fall on one float32 plane:
    // distinct vertices, one corner each once stored.
    const far = 2 ** 24;
    const float64 = [
      [far, 0, 0],
      [far, 1, 0],
      [far, 1, 1],
      [far, 0, 1],
      [far + 1, 0, 0],
      [far + 1, 1, 0],
      [far + 1, 1, 1],
      [far + 1, 0, 1]
    ].flat();
    // Each x face split along the same diagonal, 0-2 and 4-6.
    const indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
    const apart = writtenEdgeQuality(indices, all(indices), float64);
    expect(apart).toMatchObject({ nonManifoldEdges: 0, boundaryEdges: 8 });
    const stored = writtenMeshPositions(float64, 'float32');
    // The diagonal is shared by four facets; the rim edges by two.
    expect(writtenEdgeQuality(indices, all(indices), stored)).toEqual({
      boundaryEdges: 0,
      nonManifoldEdges: 1,
      watertight: false
    });
  });

  it('adds no edges for a triangle two of whose corners are one', () => {
    const positions = [...tetra, 1, 0, 0];
    // A collapsed triangle on edge 1-2 (corner 4 is corner 1).
    const indices = [...tetraIndices, 1, 4, 2];
    expect(
      writtenEdgeQuality(indices, all(indices), positions).watertight
    ).toBe(true);
  });

  const measured = (...counts: number[]): WrittenSolidMeasure => ({
    maxDeviation: 0,
    sampledTriangles: 0,
    totalTriangles: 0,
    triangleCount: counts[0]!,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    watertight: true,
    forms: counts.map((triangleCount) => ({
      maxDeviation: 0,
      triangleCount,
      sampled: false
    }))
  });

  it('refuses a binary STL or PLY file left without a triangle', () => {
    for (const format of ['stl-binary', 'ply'] as const) {
      const tally = writtenFileTally([format]);
      const forms = meshWrittenForms([format], ONE_SOLID);
      tally.add('file', forms, measured(0));
      expect(() => tally.check()).toThrow(
        'Mesh export tessellated to zero non-degenerate triangles.'
      );
    }
    // Without formats the check is binary STL's.
    const unnamed = writtenFileTally(undefined);
    unnamed.add('file', meshWrittenForms(undefined, ONE_SOLID), measured(0));
    expect(() => unnamed.check()).toThrow(/zero non-degenerate/);
  });

  it('counts each file whole, and only the sanitized formats', () => {
    const forms = meshWrittenForms(['obj', 'stl-binary'], TWO_SOLIDS);
    const tally = writtenFileTally(['obj', 'stl-binary']);
    // One body's solids keep nothing, another's in the same file do.
    tally.add('one', forms, measured(0, 0));
    tally.add('one', forms, measured(12, 4));
    expect(() => tally.check()).not.toThrow();
    // A file of its own with nothing in it refuses.
    tally.add('two', forms, measured(0, 0));
    expect(() => tally.check()).toThrow(/zero non-degenerate/);
    // OBJ, ASCII STL and 3MF have no such sanitizer, nor an STL written
    // beside a mesh reference.
    const unsanitized = writtenFileTally(['obj', 'stl-ascii', '3mf']);
    unsanitized.add(
      'file',
      meshWrittenForms(['obj', 'stl-ascii', '3mf'], TWO_SOLIDS),
      measured(0, 0, 0)
    );
    expect(() => unsanitized.check()).not.toThrow();
    const beside = writtenFileTally(['stl-binary']);
    beside.add(
      'file',
      meshWrittenForms(['stl-binary'], { solidCount: 1, referenceMesh: true }),
      measured(0)
    );
    expect(() => beside.check()).not.toThrow();
  });
});
