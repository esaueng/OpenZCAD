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

describe('a face merge that loses part of a ball', () => {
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
    // When this fails the kernel has learned the face: the guard then lets
    // the merge through by itself, and the 5-face pins below become 4.
    const solid = kernel.fuse(...operands(15));
    expect(kernel.boundingBox(solid)[3]).toBeCloseTo(22.5, 6);
    expect(ballArea(solid)).toBeCloseTo(ballAreaOutside(15, 7.5), 3);
    const merged = kernel.copyAndTransformSolid(solid, MOVE(0, 0, 0));
    kernel.unifyFaces(merged);
    expect(kernel.validateSolid(merged)).toBe(0);
    expect(kernel.boundingBox(merged)[3]).toBeCloseTo(15, 6);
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
    // The box never shows this one: only the area tells.
    const solid = kernel.cut(...operands(12));
    const inside = 4 * Math.PI * 7.5 ** 2 - ballAreaOutside(12, 7.5);
    expect(mergingWouldLoseBall(kernel, solid)).toBe(true);
    unifyBooleanFaces(kernel, solid);
    expect(ballArea(solid)).toBeCloseTo(inside, 3);
  });

  it('still merges the halves of a pocket it reads right', () => {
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
