/**
 * Refuses a face merge that makes the kernel lose part of a ball.
 *
 * The kernel builds a ball from two half faces and `unifyFaces` joins what a
 * boolean left of them into one. On the pin (Remus 2026.3.56) the joined face
 * keeps its volume and its mesh, but `faceArea` and `boundingBox` can read
 * the other side of its rim: a ball of radius 7.5 centred on a cylinder wall
 * reported x up to 15 instead of 22.5. Later booleans trust that box, so a
 * boss added to that body silently cost it most of the ball.
 *
 * Earlier kernels meshed such a face wrongly too, so the closed-mesh gate on
 * unions turned the merge down. The mesh is right now and no longer tells.
 * Measured over some 280 ball booleans: every harmful merge changes the ball area
 * or shrinks the box, and a merge that does neither only loosens the box,
 * which loses nothing. Bodies without two ball faces are never measured.
 */
import { geometryTolerance } from '@openzcad/geometry';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';

/** The subset of the kernel the ball check reads. */
export interface BallReadingKernel {
  getSolidFaces(solid: number): ArrayLike<number>;
  getSurfaceType(face: number): string;
  faceArea(face: number, deflection: number): number;
  boundingBox(solid: number): ArrayLike<number>;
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

/** Whether `merged` reads less ball than `raw`, the same body before merging. */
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
  const before = Array.from(kernel.boundingBox(raw));
  const after = kernel.boundingBox(merged);
  const tolerance = geometryTolerance(Math.max(1, ...before.map(Math.abs)));
  return before.some(
    (value, index) =>
      !(
        (index < 3 ? after[index]! - value : value - after[index]!) <= tolerance
      )
  );
}

/**
 * Whether merging this solid's faces in place would lose part of a ball. The
 * merge is tried on a copy, so the solid is untouched either way.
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
