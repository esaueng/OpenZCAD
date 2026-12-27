/**
 * Refuses a face merge that leaves a ball the kernel cannot work with.
 *
 * The kernel builds a ball from two half faces and `unifyFaces` joins what a
 * boolean left of them into one. The joined face validates, but where it is
 * more than half of its ball the next boolean on the body can be refused or
 * come out invalid, though it builds with the halves left apart: an R3 bore
 * through a cylinder with an R7.5 ball on its wall is one. `faceArea` can
 * also read the far side of a joined face's rim, which the summed area shows.
 *
 * Measured on Remus 2026.3.61 over 325 merged ball booleans, each followed by
 * three more: no merged face of up to half a ball broke one that its unmerged
 * twin built. Bodies without two ball faces are never measured.
 *
 * `joined-ball-face.ts` still reads the halves as one ball for the features
 * that picked it.
 */
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';

/** The subset of the kernel the ball check reads. */
export interface BallReadingKernel {
  getSolidFaces(solid: number): ArrayLike<number>;
  getSurfaceType(face: number): string;
  faceArea(face: number, deflection: number): number;
  getAnalyticSurfaceParams(face: number): string;
}

/** The subset of the kernel that tries a merge on a disposable copy. */
export interface BallMergeKernel extends BallReadingKernel {
  copyAndTransformSolid(solid: number, matrix: Float64Array): number;
  unifyFaces(solid: number): number;
  deleteSolid(solid: number): void;
}

const IDENTITY_MATRIX = new Float64Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
]);
/** Relative; a lossless merge repeats the summed area to about 1e-15. */
const BALL_AREA_TOLERANCE = 1e-6;

function ballFaces(kernel: BallReadingKernel, solid: number): number[] {
  return Array.from(kernel.getSolidFaces(solid)).filter(
    (face) => kernel.getSurfaceType(face) === 'sphere'
  );
}

function summedArea(kernel: BallReadingKernel, faces: number[]): number {
  return faces.reduce(
    (sum, face) => sum + kernel.faceArea(face, MEASUREMENT_DEFLECTION),
    0
  );
}

/** How many of these ball faces cover more than half of their own ball. */
function pastHalfCount(kernel: BallReadingKernel, faces: number[]): number {
  return faces.filter((face) => {
    const { radius } = JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
      radius: number;
    };
    const half = 2 * Math.PI * radius ** 2;
    // Written so that an area or radius that is not a number counts.
    return !(
      kernel.faceArea(face, MEASUREMENT_DEFLECTION) <=
      half * (1 + BALL_AREA_TOLERANCE)
    );
  }).length;
}

/**
 * Whether `merged`, the body `raw` after merging, holds a joined ball face
 * that the kernel reads wrongly or that later booleans would misread.
 */
export function mergeLosesBall(
  kernel: BallReadingKernel,
  raw: number,
  merged: number
): boolean {
  const rawFaces = ballFaces(kernel, raw);
  if (rawFaces.length < 2) return false;
  const mergedFaces = ballFaces(kernel, merged);
  if (mergedFaces.length === rawFaces.length) return false;
  const rawArea = summedArea(kernel, rawFaces);
  const areaChange = Math.abs(summedArea(kernel, mergedFaces) - rawArea);
  // Written so that an area that is not a number refuses the merge.
  if (!(areaChange <= rawArea * BALL_AREA_TOLERANCE)) return true;
  return pastHalfCount(kernel, mergedFaces) > pastHalfCount(kernel, rawFaces);
}

/**
 * Whether merging this solid's faces in place would leave such a ball face.
 * The merge is tried on a copy, so the solid is untouched either way.
 */
export function mergingWouldLoseBall(
  kernel: BallMergeKernel,
  solid: number
): boolean {
  if (ballFaces(kernel, solid).length < 2) return false;
  const trial = kernel.copyAndTransformSolid(solid, IDENTITY_MATRIX);
  try {
    kernel.unifyFaces(trial);
    return mergeLosesBall(kernel, solid, trial);
  } finally {
    try {
      kernel.deleteSolid(trial);
    } catch {
      // A copy that could not be retired is a leak, not an answer.
    }
  }
}
