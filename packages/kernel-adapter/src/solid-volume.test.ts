import { describe, expect, it, vi } from 'vitest';
import {
  exactIntegralVolume,
  meshSignedVolume,
  reconcileVolume
} from './solid-volume';

/** A box from `min` to `max`, twelve outward-wound triangles. */
function boxMesh(min: [number, number, number], max: [number, number, number]) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1]
  ].flat();
  const triangles = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7]
  ];
  return { positions, triangles };
}

describe('mesh signed volume', () => {
  it('measures a closed outward mesh wherever it stands', () => {
    const near = boxMesh([0, 0, 0], [2, 3, 4]);
    expect(meshSignedVolume(near.positions, near.triangles.flat())).toBeCloseTo(
      24,
      12
    );
    const far = boxMesh([1000, -2000, 3000], [1002, -1997, 3004]);
    expect(meshSignedVolume(far.positions, far.triangles.flat())).toBeCloseTo(
      24,
      9
    );
  });

  it('reads an inside-out mesh as negative', () => {
    const { positions, triangles } = boxMesh([0, 0, 0], [1, 1, 1]);
    const flipped = triangles.flatMap(([a, b, c]) => [a!, c!, b!]);
    expect(meshSignedVolume(positions, flipped)).toBeCloseTo(-1, 12);
  });
});

describe('exact integral volume', () => {
  it('reads the volume from a JSON reply or an object', () => {
    expect(
      exactIntegralVolume(
        { massProperties: () => JSON.stringify({ volume: 12.5 }) },
        1
      )
    ).toBe(12.5);
    expect(
      exactIntegralVolume({ massProperties: () => ({ volume: 3 }) }, 1)
    ).toBe(3);
  });

  it('is nothing when the integral fails or is not a number', () => {
    expect(
      exactIntegralVolume(
        {
          massProperties: () => {
            throw new Error('integration did not converge');
          }
        },
        1
      )
    ).toBeNull();
    expect(
      exactIntegralVolume({ massProperties: () => 'not json' }, 1)
    ).toBeNull();
    expect(
      exactIntegralVolume({ massProperties: () => ({ volume: NaN }) }, 1)
    ).toBeNull();
    expect(exactIntegralVolume({ massProperties: () => null }, 1)).toBeNull();
  });
});

describe('reconciled volume', () => {
  it('keeps the fast reading a mesh confirms, without asking for the integral', () => {
    const exact = vi.fn(() => 100.2);
    expect(reconcileVolume(100, 99.8, exact)).toBe(100);
    expect(exact).not.toHaveBeenCalled();
  });

  it('keeps the fast reading where there is no mesh to judge by', () => {
    const exact = vi.fn(() => 5);
    expect(reconcileVolume(100, null, exact)).toBe(100);
    expect(reconcileVolume(100, Number.NaN, exact)).toBe(100);
    expect(exact).not.toHaveBeenCalled();
  });

  it('keeps the fast reading when the integral agrees and only the mesh is coarse', () => {
    // A thin ring's display mesh can sit several percent under its volume.
    const fast = 2 * Math.PI ** 2 * 20 * 0.5 ** 2;
    expect(reconcileVolume(fast, 93.1, () => fast * (1 + 1e-13))).toBe(fast);
  });

  it('takes the exact integral when the mesh sides with it', () => {
    // A closed ring read as nothing.
    expect(reconcileVolume(0, 3552.8, () => 3553.0575843917)).toBe(
      3553.0575843917
    );
    // A hollow elbow read as its end caps alone.
    expect(reconcileVolume(120.637, 568.2, () => 568.4892135)).toBe(
      568.4892135
    );
  });

  it('keeps the fast reading when the integral is the one the mesh contradicts', () => {
    expect(reconcileVolume(1050.59, 1030, () => 500)).toBe(1050.59);
    expect(reconcileVolume(0, 0.2, () => null)).toBe(0);
    // An inside-out solid: the mesh is negative, so a positive integral is
    // not taken on trust.
    expect(reconcileVolume(-10, -10.4, () => 10)).toBe(-10);
  });
});
