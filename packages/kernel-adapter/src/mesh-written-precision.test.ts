import { describe, expect, it } from 'vitest';
import {
  meshWrittenPrecision,
  meshWrittenPrecisions,
  float32Slack,
  sixDecimals,
  worstWrittenDeviation,
  writtenMeshPositions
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

  it('bounds a text precision without float64 corners, never under it', () => {
    // A planar facet at z = 2^-7: float32 holds it exactly, so its float32
    // deviation is zero, but six decimals write 0.007812, half a millionth
    // off the plane. Without the float64 corners the check must still
    // report at least that.
    const z = 0.0078125;
    const float32 = Float32Array.from([0, 0, z, 1, 0, z, 0, 1, z]);
    const offPlane = (positions: ArrayLike<number>) => ({
      maxDeviation: Math.max(
        ...[2, 5, 8].map((i) => Math.abs(positions[i]! - z))
      )
    });
    const written = offPlane(
      writtenMeshPositions(Float64Array.from(float32), 'six-decimals')
    ).maxDeviation;
    expect(written).toBeGreaterThan(4e-7);
    for (const precision of ['six-decimals', 'float64'] as const) {
      const bounded = worstWrittenDeviation(
        [precision],
        float32,
        () => null,
        offPlane
      ).maxDeviation;
      expect(bounded).toBeGreaterThanOrEqual(
        offPlane(writtenMeshPositions(Float64Array.from(float32), precision))
          .maxDeviation
      );
      expect(bounded).toBe(float32Slack(float32, precision));
    }
    // A float32 package needs no bound.
    expect(
      worstWrittenDeviation(['float32'], float32, () => null, offPlane)
        .maxDeviation
    ).toBe(0);
  });
});
