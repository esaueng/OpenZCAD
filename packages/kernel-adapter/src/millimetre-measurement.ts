import type { BodyMassProperties } from '@openzcad/shared';
import { readBodyMassProperties } from './body-properties';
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
 * Display meshes, volumes and mass properties of a body in a non-millimetre
 * document, read from a copy of it at millimetre scale.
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

/**
 * `value`, a quantity of length dimension `dimension` read at millimetre
 * scale, in document units. Divided by the millimetres per unit (10, 1000
 * and 25.4 are exact) one dimension at a time: multiplying by
 * `millimetre ** 3` rounds a 20 cm cube's 8e6 mm³ to 8000.000000000002 cm³.
 */
function fromMillimetres(
  value: number,
  millimetre: number,
  dimension: number
): number {
  const perUnit = 1 / millimetre;
  let scaled = value;
  for (let power = 0; power < dimension; power += 1) scaled /= perUnit;
  return scaled;
}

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
    (scratch, copy) =>
      fromMillimetres(
        scratch.volume(copy, MEASUREMENT_DEFLECTION / millimetre),
        millimetre,
        3
      )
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

/**
 * Mass properties read at millimetre scale, in document units.
 *
 * Remus integrates at unit density, so every field is a moment of the
 * enclosed volume and scales with a uniform scale `s` by its length
 * dimension: the centre of mass (`∫x dV / V`) as `s`, the inertia tensor
 * about it and its principal moments (`∫r² dV`) as `s⁵`. The principal axes
 * are unit eigenvectors of a tensor that scales by a positive factor, so
 * they and their ascending order are unchanged.
 */
function massPropertiesFromMillimetres(
  properties: BodyMassProperties,
  millimetre: number
): BodyMassProperties {
  const length = (value: number) => fromMillimetres(value, millimetre, 1);
  const moment = (value: number) => fromMillimetres(value, millimetre, 5);
  const { centerOfMass, inertia, principalMoments } = properties;
  return {
    centerOfMass: {
      x: length(centerOfMass.x),
      y: length(centerOfMass.y),
      z: length(centerOfMass.z)
    },
    inertia: [
      moment(inertia[0]),
      moment(inertia[1]),
      moment(inertia[2]),
      moment(inertia[3]),
      moment(inertia[4]),
      moment(inertia[5])
    ],
    principalMoments: [
      moment(principalMoments[0]),
      moment(principalMoments[1]),
      moment(principalMoments[2])
    ],
    principalAxes: properties.principalAxes
  };
}

type MassKernel = MeasuredKernel & Pick<RemusKernel, 'massProperties'>;

/**
 * `readBodyMassProperties(kernel, solid)` in document units, integrated at
 * millimetre scale when the document is not in millimetres.
 *
 * Remus integrates mass properties on the exact faces, to a relative
 * tolerance, so the time does not follow the scale the way `volume` does.
 * The direct reading of a scaled body differs from the millimetre reading in
 * the eighth or ninth digit, though. Read through the copy, every unit
 * system gives the millimetre answer scaled, the same one Draw reads
 * ({@link documentMassAndVolume}).
 *
 * A copy that cannot be made, or does not integrate, falls back to the
 * solid itself, which still integrates or answers `null` as before.
 *
 * @param millimetre One millimetre in document units.
 */
export function documentMassProperties(
  kernel: MassKernel,
  solid: number,
  millimetre: number
): BodyMassProperties | null {
  const measured = readMillimetreCopy(
    kernel,
    solid,
    millimetre,
    (scratch, copy) => {
      const properties = readBodyMassProperties(scratch, copy);
      return (
        properties && massPropertiesFromMillimetres(properties, millimetre)
      );
    }
  );
  return measured?.value ?? readBodyMassProperties(kernel, solid);
}

/**
 * Mass properties and `kernel.volume(solid, MEASUREMENT_DEFLECTION)` in
 * document units, both read from one millimetre copy when the document is
 * not in millimetres (see {@link documentMassProperties} and
 * {@link millimetreVolume}); null when the body does not integrate.
 *
 * @param millimetre One millimetre in document units.
 */
export function documentMassAndVolume(
  kernel: MassKernel,
  solid: number,
  millimetre: number
): { properties: BodyMassProperties; volume: number } | null {
  const measured = readMillimetreCopy(
    kernel,
    solid,
    millimetre,
    (scratch, copy) => {
      const properties = readBodyMassProperties(scratch, copy);
      return properties
        ? {
            properties: massPropertiesFromMillimetres(properties, millimetre),
            volume: fromMillimetres(
              scratch.volume(copy, MEASUREMENT_DEFLECTION / millimetre),
              millimetre,
              3
            )
          }
        : null;
    }
  );
  if (measured?.value) return measured.value;
  const properties = readBodyMassProperties(kernel, solid);
  return properties
    ? { properties, volume: kernel.volume(solid, MEASUREMENT_DEFLECTION) }
    : null;
}
