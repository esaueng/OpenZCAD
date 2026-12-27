import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeLosesBall, mergingWouldLoseBall } from './ball-face-merge';
import { unifyCopyIfStrict } from './boolean-result-validation';
import { unifyBooleanFaces, unifyUnionFaces } from './exact-boolean-helpers';
import {
  unifyAndRequireValidSolid,
  unifyFacesReport
} from './kernel-validation';
import { RemusKernel } from './remus-runtime';

const MOVE = (x: number, y: number, z: number) =>
  Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);

/**
 * Area of the part of a ball of radius `r`, centred `d` off the axis of an
 * R 15 cylinder, that lies outside the cylinder: ∫ r·2(π − α(z)) dz over the
 * latitudes, where α is the half angle of the circle's part inside.
 */
function ballAreaOutside(d: number, r: number): number {
  const steps = 200_000;
  let area = 0;
  for (let step = 0; step < steps; step += 1) {
    const latitude = ((step + 0.5) / steps - 0.5) * Math.PI;
    const ring = r * Math.cos(latitude);
    const cosine = (15 * 15 - d * d - ring * ring) / (2 * d * ring);
    // The part of the ring whose own angle from +x is under `half` lies
    // outside: d² + ring² + 2·d·ring·cos > 15².
    const half = cosine >= 1 ? 0 : cosine <= -1 ? Math.PI : Math.acos(cosine);
    area += 2 * half * ring * r * (Math.PI / steps);
  }
  return area;
}

describe('a merge that joins over half a ball', { timeout: 60_000 }, () => {
  let kernel: RemusKernel;
  beforeEach(() => {
    kernel = new RemusKernel();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    kernel.free();
  });

  /** An R 15 × 60 cylinder and a ball of radius 7.5 centred `d` off its axis. */
  const operands = (d: number): [number, number] => {
    const ball = kernel.makeSphere(7.5, 32);
    kernel.transformSolid(ball, MOVE(d, 0, 30));
    return [kernel.makeCylinder(15, 60), ball];
  };
  const ballArea = (solid: number) =>
    Array.from(kernel.getSolidFaces(solid))
      .filter((face) => kernel.getSurfaceType(face) === 'sphere')
      .reduce((sum, face) => sum + kernel.faceArea(face, 0.01), 0);
  const kinds = (solid: number) =>
    Array.from(kernel.getSolidFaces(solid), (face) =>
      kernel.getSurfaceType(face)
    ).sort();

  it('is what the kernel does to a ball on a wall', () => {
    // When the bore builds through the merged body too, the kernel has
    // learned the face: the guard, and the 5-face pins below, can go.
    const bore = () => kernel.makeCylinder(3, 80);
    const solid = kernel.fuse(...operands(15));
    const area = ballAreaOutside(15, 7.5);
    const merged = kernel.copyAndTransformSolid(solid, MOVE(0, 0, 0));
    kernel.unifyFaces(merged);
    // Nothing about the merged body itself tells.
    for (const body of [solid, merged]) {
      expect(kernel.validateSolid(body)).toBe(0);
      expect(kernel.boundingBox(body)[3]).toBeCloseTo(22.5, 6);
      expect(ballArea(body)).toBeCloseTo(area, 3);
    }
    const bored = kernel.cut(solid, bore());
    expect(kernel.validateSolid(bored)).toBe(0);
    expect(kernel.volume(bored, 0.01)).toBeCloseTo(
      kernel.volume(solid, 0.01) - 9 * Math.PI * 60,
      3
    );
    expect(kernel.validateSolid(kernel.cut(merged, bore()))).toBeGreaterThan(0);
    expect(mergeLosesBall(kernel, solid, merged)).toBe(true);
  });

  it('is told by the area where the kernel reads the far side of the rim', () => {
    // An R12 ball and an R7.5 one turned a quarter about y: merged, the big
    // ball reads as the cap the small one covers, well under half a ball.
    const big = kernel.makeSphere(12, 32);
    kernel.transformSolid(big, MOVE(0, 0, 30));
    const small = kernel.makeSphere(7.5, 32);
    kernel.transformSolid(
      small,
      Float64Array.of(0, 0, 1, 6, 0, 1, 0, 0.78, -1, 0, 0, 30, 0, 0, 0, 1)
    );
    const solid = kernel.fuse(big, small);
    const merged = kernel.copyAndTransformSolid(solid, MOVE(0, 0, 0));
    kernel.unifyFaces(merged);
    expect(ballArea(merged)).toBeLessThan(ballArea(solid) / 2);
    expect(mergeLosesBall(kernel, solid, merged)).toBe(true);
  });

  it.each([15, 18])(
    'keeps the two halves of a ball %s mm off the axis, by every way in',
    (d) => {
      const area = ballAreaOutside(d, 7.5);
      const ways: ((solid: number) => number)[] = [
        (solid) => unifyBooleanFaces(kernel, solid),
        (solid) => unifyUnionFaces(kernel, solid),
        (solid) => {
          expect(unifyCopyIfStrict(kernel, solid) ?? solid).toBe(solid);
          return solid;
        },
        (solid) => {
          expect(unifyFacesReport(kernel, solid)).toEqual({
            facesMerged: 0,
            inputErrors: 0,
            resultErrors: 0,
            reverted: true
          });
          return solid;
        },
        (solid) => {
          unifyAndRequireValidSolid(kernel, solid, 'Not valid.');
          return solid;
        }
      ];
      for (const way of ways) {
        const solid = way(kernel.fuse(...operands(d)));
        expect(kinds(solid)).toEqual([
          'cylinder',
          'plane',
          'plane',
          'sphere',
          'sphere'
        ]);
        expect(kernel.boundingBox(solid)[3]).toBeCloseTo(d + 7.5, 6);
        expect(ballArea(solid)).toBeCloseTo(area, 3);
      }
    }
  );

  it('keeps the halves of a pocket more than half a ball deep', () => {
    const solid = kernel.cut(...operands(12));
    const inside = 4 * Math.PI * 7.5 ** 2 - ballAreaOutside(12, 7.5);
    expect(mergingWouldLoseBall(kernel, solid)).toBe(true);
    unifyBooleanFaces(kernel, solid);
    expect(ballArea(solid)).toBeCloseTo(inside, 3);
  });

  it('still merges the halves of a pocket under half a ball deep', () => {
    const solid = kernel.cut(...operands(15));
    const inside = 4 * Math.PI * 7.5 ** 2 - ballAreaOutside(15, 7.5);
    expect(kinds(solid).filter((kind) => kind === 'sphere')).toHaveLength(2);
    unifyBooleanFaces(kernel, solid);
    expect(kinds(solid)).toEqual(['cylinder', 'plane', 'plane', 'sphere']);
    expect(ballArea(solid)).toBeCloseTo(inside, 3);
  });

  it('leaves nothing behind, and measures no body without two ball faces', () => {
    const solid = kernel.fuse(...operands(15));
    const before = Array.from(kernel.getSolidFaces(solid));
    const copies = vi.spyOn(kernel, 'copyAndTransformSolid');
    const deleted = vi.spyOn(kernel, 'deleteSolid');
    expect(mergingWouldLoseBall(kernel, solid)).toBe(true);
    expect(Array.from(kernel.getSolidFaces(solid))).toEqual(before);
    expect(deleted).toHaveBeenCalledWith(copies.mock.results[0]!.value);
    copies.mockClear();
    const areas = vi.spyOn(kernel, 'faceArea');
    expect(mergingWouldLoseBall(kernel, kernel.makeBox(1, 2, 3))).toBe(false);
    expect(copies).not.toHaveBeenCalled();
    expect(areas).not.toHaveBeenCalled();
  });
});
