import { describe, expect, it } from 'vitest';
import {
  meshWrittenPrecision,
  threeMfWritesRoundTrip,
  triangleHasExactArea,
  writtenMeshPositions
} from './mesh-written-precision';

const ONE_SOLID = { solidCount: 1, referenceMesh: false };
const TWO_SOLIDS = { solidCount: 2, referenceMesh: false };

describe('the precision each mesh format writes (#2858)', () => {
  it('names each writer’s stored precision', () => {
    expect(meshWrittenPrecision('stl-binary', ONE_SOLID)).toBe('float32');
    expect(meshWrittenPrecision('ply', ONE_SOLID)).toBe('float32');
    expect(meshWrittenPrecision('glb', ONE_SOLID)).toBe('float32');
    expect(meshWrittenPrecision('obj', TWO_SOLIDS)).toBe('six-decimals');
    expect(meshWrittenPrecision('3mf', TWO_SOLIDS)).toBe('three-mf');
    // ASCII STL: Remus writes one solid at round-trip precision; several
    // go through `writeAsciiStl` from float32 meshes, as do mesh references.
    expect(meshWrittenPrecision('stl-ascii', ONE_SOLID)).toBe('float64');
    expect(meshWrittenPrecision('stl-ascii', TWO_SOLIDS)).toBe('float32');
    expect(
      meshWrittenPrecision('stl-ascii', { solidCount: 1, referenceMesh: true })
    ).toBe('float32');
  });

  it('stores each corner as the file reads it back', () => {
    // 25 km out in centimetres, as the tilted plate of #2498 sits.
    const positions = [25000.123456789, -18000.0000004, 9000.9999996];
    const indices = [0, 0, 0];
    expect([...writtenMeshPositions(positions, indices, 'float64')]).toEqual(
      positions
    );
    expect([...writtenMeshPositions(positions, indices, 'float32')]).toEqual(
      positions.map(Math.fround)
    );
    expect([
      ...writtenMeshPositions(positions, indices, 'six-decimals')
    ]).toEqual([25000.123457, -18000, 9001]);
    // A mesh with ordinary areas: 3MF writes six decimals too.
    expect([...writtenMeshPositions(positions, indices, 'three-mf')]).toEqual([
      25000.123457, -18000, 9001
    ]);
    // Six decimals sit far closer than float32 out there.
    const float32Error = Math.abs(
      Math.fround(25000.123456789) - 25000.123456789
    );
    expect(float32Error).toBeGreaterThan(1e-4);
  });

  it('keeps a 3MF mesh at round-trip precision where an area underflows', () => {
    // A real triangle whose squared cross product underflows to zero: six
    // decimals would write it as a point, so the writer keeps every digit.
    const tiny = [0, 0, 0, 1e-160, 0, 0, 0, 1e-160, 0];
    expect(threeMfWritesRoundTrip(tiny, [0, 1, 2])).toBe(true);
    expect([...writtenMeshPositions(tiny, [0, 1, 2], 'three-mf')]).toEqual(
      tiny
    );
    // A collinear one at that scale has no area: the writer drops it and
    // keeps six decimals.
    const collinear = [0, 0, 0, 1e-160, 0, 0, 3e-160, 0, 0];
    expect(threeMfWritesRoundTrip(collinear, [0, 1, 2])).toBe(false);
    expect([...writtenMeshPositions(collinear, [0, 1, 2], 'three-mf')]).toEqual(
      [0, 0, 0, 0, 0, 0, 0, 0, 0]
    );
    // An ordinary triangle keeps six decimals.
    expect(threeMfWritesRoundTrip([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2])).toBe(
      false
    );
  });

  it('decides a triangle’s area exactly, as Remus does', () => {
    expect(triangleHasExactArea([0, 0, 0], [1, 0, 0], [0, 1, 0])).toBe(true);
    expect(triangleHasExactArea([0, 0, 0], [1, 1, 1], [3, 3, 3])).toBe(false);
    // Negative and subnormal coordinates keep their exact values.
    expect(
      triangleHasExactArea([-5e-324, 0, 0], [5e-324, 0, 0], [0, 5e-324, 0])
    ).toBe(true);
    // Coordinates 2^-60 apart out at 2^30: the area is exact, not lost.
    expect(
      triangleHasExactArea(
        [2 ** 30, 0, 0],
        [2 ** 30 + 2 ** -22, 0, 0],
        [2 ** 30, 2 ** -60, 0]
      )
    ).toBe(true);
    // All zero, a non-finite corner and an 800-binade span decide nothing.
    expect(triangleHasExactArea([0, 0, 0], [0, 0, 0], [0, 0, 0])).toBe(false);
    expect(triangleHasExactArea([0, 0, 0], [Infinity, 0, 0], [0, 1, 0])).toBe(
      false
    );
    expect(triangleHasExactArea([0, 0, 0], [1e-200, 0, 0], [0, 1e100, 0])).toBe(
      false
    );
  });
});
