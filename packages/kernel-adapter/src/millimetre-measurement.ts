import { uniformScaleMatrix } from './exact-math';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import {
  groupedDisplayMesh,
  ownedMeshFaceOffsets,
  ownedMeshIndices,
  ownedMeshPositions
} from './owned-mesh-output';
import { RemusKernel } from './remus-runtime';

/**
 * Display meshes and volumes of a body in a non-millimetre document, read
 * from a copy of it at millimetre scale.
 *
 * A document stores its solids in its own units (an imported STEP is scaled
 * by `1 / millimetresPerUnit`), and Remus's tessellation and volume of some
 * B-Reps, modelled helical threads above all, are not scale-invariant. The
 * same thread scaled from millimetres to metres meshes into about fifteen to
 * thirty times the triangles at the same relative chord, and its volume runs
 * about thirty times slower (esaueng/remus#2140). Reading a millimetre copy
 * at the same chord in document units, then scaling the answer back, does
 * the millimetre document's work.
 *
 * The copy lives in a scratch kernel that is freed after each read, so the
 * measured kernel is only read: a copy made there would clone topology the
 * history shares with its checkpoints and leave retired slots in every
 * persisted session. Serializing the solid costs milliseconds, about 0.1 s
 * for a 14 MB thread.
 *
 * The copy must list its faces in the solid's order, because face handle i
 * owns tessellation group i. That is checked face by face; a copy that
 * differs, or cannot be made, returns undefined and the caller reads the
 * solid itself as before.
 */

type MeasuredKernel = Pick<
  RemusKernel,
  'serializeSolid' | 'getSolidFaces' | 'getSurfaceType' | 'volume'
>;

/** A display mesh with JS-owned arrays, in document units. */
export interface MillimetreDisplayMesh {
  positions: Float32Array;
  indices: Uint32Array;
  faceOffsets: Uint32Array;
  free(): void;
}

function readMillimetreCopy<T>(
  kernel: MeasuredKernel,
  solid: number,
  millimetre: number,
  read: (scratch: RemusKernel, copy: number) => T
): { value: T } | undefined {
  if (millimetre === 1 || !Number.isFinite(millimetre) || millimetre <= 0)
    return undefined;
  let scratch: RemusKernel | undefined;
  try {
    const bytes = kernel.serializeSolid(solid);
    scratch = new RemusKernel();
    const copies = scratch.deserializeSolids(bytes);
    if (copies.length !== 1) return undefined;
    const copy = copies[0]!;
    scratch.transformSolid(copy, uniformScaleMatrix(1 / millimetre));
    const faces = kernel.getSolidFaces(solid);
    const copied = scratch.getSolidFaces(copy);
    if (faces.length !== copied.length) return undefined;
    for (let index = 0; index < faces.length; index += 1)
      if (
        kernel.getSurfaceType(faces[index]!) !==
        scratch.getSurfaceType(copied[index]!)
      )
        return undefined;
    return { value: read(scratch, copy) };
  } catch {
    return undefined;
  } finally {
    scratch?.free();
  }
}

/**
 * The grouped display mesh of `solid` at `linear`/`angular` deflection in
 * document units, meshed at millimetre scale; undefined in a millimetre
 * document or when no faithful copy can be made.
 *
 * @param millimetre One millimetre in document units.
 */
export function millimetreDisplayMesh(
  kernel: MeasuredKernel,
  solid: number,
  linear: number,
  angular: number,
  millimetre: number
): MillimetreDisplayMesh | undefined {
  return readMillimetreCopy(kernel, solid, millimetre, (scratch, copy) => {
    const mesh = groupedDisplayMesh(
      scratch,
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
  })?.value;
}

/**
 * `kernel.volume(solid, MEASUREMENT_DEFLECTION)` in document units, measured
 * at millimetre scale when the document is not in millimetres. The result
 * is the millimetre document's volume scaled, which can differ from the
 * kernel's direct reading of the scaled solid in the last digits.
 *
 * @param millimetre One millimetre in document units.
 */
export function millimetreVolume(
  kernel: MeasuredKernel,
  solid: number,
  millimetre: number
): number {
  const measured = readMillimetreCopy(
    kernel,
    solid,
    millimetre,
    (scratch, copy) => {
      // Divided by the millimetres per unit (10, 1000 and 25.4 are exact)
      // one dimension at a time: multiplying by `millimetre ** 3` rounds a
      // 20 cm cube's 8e6 mm³ to 8000.000000000002 cm³.
      const perUnit = 1 / millimetre;
      const volume = scratch.volume(copy, MEASUREMENT_DEFLECTION / millimetre);
      return volume / perUnit / perUnit / perUnit;
    }
  );
  return measured
    ? measured.value
    : kernel.volume(solid, MEASUREMENT_DEFLECTION);
}

/**
 * The grouped display mesh of `solid` in document units: meshed at
 * millimetre scale when it can be, otherwise directly.
 *
 * @param millimetre One millimetre in document units.
 */
export function documentDisplayMesh(
  kernel: MeasuredKernel & Pick<RemusKernel, 'tessellateSolidGroupedBinary'>,
  solid: number,
  linear: number,
  angular: number,
  millimetre: number
) {
  return (
    millimetreDisplayMesh(kernel, solid, linear, angular, millimetre) ??
    groupedDisplayMesh(kernel as RemusKernel, solid, linear, angular)
  );
}
