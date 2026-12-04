import { uniformScaleMatrix } from './exact-math';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import {
  groupedDisplayMesh,
  ownedMeshFaceOffsets,
  ownedMeshIndices,
  ownedMeshPositions
} from './owned-mesh-output';
import type { RemusKernel } from './remus-runtime';

/**
 * Display meshes and volumes of a body in a non-millimetre document, read
 * through a temporary copy of it at millimetre scale.
 *
 * A document stores its solids in its own units (an imported STEP is scaled
 * by `1 / millimetresPerUnit`), and Remus's tessellation and volume of some
 * B-Reps, modelled helical threads above all, are not scale-invariant. The
 * same thread scaled from millimetres to metres meshes into about fifteen to
 * thirty times the triangles at the same relative chord, and its volume runs
 * about thirty times slower (esaueng/remus#2140). Reading a millimetre copy
 * at the same chord in document units, then scaling the answer back, costs a
 * copy (milliseconds) and returns the millimetre document's work.
 *
 * The copy must list its faces in the solid's order, because face handle i
 * owns tessellation group i. That is checked face by face; a copy that
 * differs, or cannot be made, returns undefined and the caller reads the
 * solid itself as before.
 */

type MeasuringKernel = Pick<
  RemusKernel,
  | 'copyAndTransformSolid'
  | 'deleteSolid'
  | 'getSolidFaces'
  | 'getSurfaceType'
  | 'tessellateSolidGroupedBinary'
  | 'volume'
>;

/** A display mesh with JS-owned arrays, in document units. */
export interface MillimetreDisplayMesh {
  positions: Float32Array;
  indices: Uint32Array;
  faceOffsets: Uint32Array;
  free(): void;
}

function millimetreCopy(
  kernel: MeasuringKernel,
  solid: number,
  millimetre: number
): number | undefined {
  if (millimetre === 1 || !Number.isFinite(millimetre) || millimetre <= 0)
    return undefined;
  let copy: number;
  try {
    copy = kernel.copyAndTransformSolid(
      solid,
      uniformScaleMatrix(1 / millimetre)
    );
  } catch {
    return undefined;
  }
  try {
    const faces = kernel.getSolidFaces(solid);
    const copied = kernel.getSolidFaces(copy);
    let same = faces.length === copied.length;
    for (let index = 0; same && index < faces.length; index += 1)
      same =
        kernel.getSurfaceType(faces[index]!) ===
        kernel.getSurfaceType(copied[index]!);
    if (same) return copy;
  } catch {
    // Fall through: the solid is read as it is.
  }
  kernel.deleteSolid(copy);
  return undefined;
}

/**
 * The grouped display mesh of `solid` at `linear`/`angular` deflection in
 * document units, meshed at millimetre scale; undefined in a millimetre
 * document or when no faithful copy can be made.
 *
 * @param millimetre One millimetre in document units.
 */
export function millimetreDisplayMesh(
  kernel: MeasuringKernel,
  solid: number,
  linear: number,
  angular: number,
  millimetre: number
): MillimetreDisplayMesh | undefined {
  const copy = millimetreCopy(kernel, solid, millimetre);
  if (copy === undefined) return undefined;
  try {
    const mesh = groupedDisplayMesh(
      kernel as RemusKernel,
      copy,
      linear / millimetre,
      angular
    );
    try {
      const positions = ownedMeshPositions(mesh);
      for (let index = 0; index < positions.length; index += 1)
        positions[index] = positions[index]! * millimetre;
      return {
        positions,
        indices: ownedMeshIndices(mesh),
        faceOffsets: ownedMeshFaceOffsets(mesh),
        free() {}
      };
    } finally {
      mesh.free();
    }
  } finally {
    kernel.deleteSolid(copy);
  }
}

/**
 * `kernel.volume(solid, MEASUREMENT_DEFLECTION)` in document units, measured
 * at millimetre scale when the document is not in millimetres.
 *
 * @param millimetre One millimetre in document units.
 */
export function millimetreVolume(
  kernel: MeasuringKernel,
  solid: number,
  millimetre: number
): number {
  const copy = millimetreCopy(kernel, solid, millimetre);
  if (copy === undefined) return kernel.volume(solid, MEASUREMENT_DEFLECTION);
  try {
    return (
      kernel.volume(copy, MEASUREMENT_DEFLECTION / millimetre) * millimetre ** 3
    );
  } finally {
    kernel.deleteSolid(copy);
  }
}
