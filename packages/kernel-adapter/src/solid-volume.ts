import type { RemusKernel } from './remus-runtime';
import { isFaceMeasurementRefusal } from './exact-measure';
import { MEASUREMENT_DEFLECTION } from './exact-witnesses';

/**
 * A solid's volume where the kernel's fast `volume` misreads it.
 *
 * The pinned kernel's `volume` drops the toroidal faces of some exact sweeps:
 * a closed ring (`sweepExact` along a closed arc chain) reads 0, and a
 * section with a hole carried round an arc reads its end caps alone, while
 * the same solid validates, meshes closed, and integrates to the closed-form
 * volume through `massProperties`. Neither reading can be taken on trust
 * alone, so a triangle mesh of the solid arbitrates: the exact integral
 * replaces the fast reading only where the mesh sides with it. A body the
 * two already agree on keeps the fast reading to the last digit.
 */

/** The signed volume a closed, outward-wound triangle mesh encloses. */
export function meshSignedVolume(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>
): number {
  // About the first vertex, so a body far from the origin loses no digits.
  const ox = positions[0] ?? 0;
  const oy = positions[1] ?? 0;
  const oz = positions[2] ?? 0;
  let six = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]! * 3;
    const b = indices[i + 1]! * 3;
    const c = indices[i + 2]! * 3;
    const ax = positions[a]! - ox;
    const ay = positions[a + 1]! - oy;
    const az = positions[a + 2]! - oz;
    const bx = positions[b]! - ox;
    const by = positions[b + 1]! - oy;
    const bz = positions[b + 2]! - oz;
    const cx = positions[c]! - ox;
    const cy = positions[c + 1]! - oy;
    const cz = positions[c + 2]! - oz;
    six +=
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx);
  }
  return six / 6;
}

/**
 * The kernel's exact surface integral of the solid's volume, or null where
 * it does not converge, the solid has none, or the reply is not a number.
 */
export function exactIntegralVolume(
  kernel: Pick<RemusKernel, 'massProperties'>,
  solid: number
): number | null {
  let raw: unknown;
  try {
    raw = kernel.massProperties(solid);
  } catch {
    return null;
  }
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const volume =
    typeof payload === 'object' && payload !== null
      ? (payload as { volume?: unknown }).volume
      : undefined;
  return typeof volume === 'number' && Number.isFinite(volume) ? volume : null;
}

/**
 * How far a display mesh's volume may sit from the fast reading before the
 * exact integral is asked for: a mesh of a curved body is short of it by
 * about its chord error, and a misread toroidal wall is not a small error.
 */
export const VOLUME_MESH_SCREEN = 5e-3;

/** Relative difference below which the fast and exact readings agree. */
const VOLUME_AGREEMENT = 1e-9;

/**
 * The fast reading, unless a mesh of the solid disagrees with it by more
 * than `screen` and the exact integral is nearer that mesh. `exact` is asked
 * only then, so a body the mesh confirms costs nothing more.
 */
export function reconcileVolume(
  fast: number,
  mesh: number | null,
  exact: () => number | null,
  screen = VOLUME_MESH_SCREEN
): number {
  if (mesh === null || !Number.isFinite(mesh) || !Number.isFinite(fast)) {
    return fast;
  }
  const off = Math.abs(fast - mesh);
  if (off <= screen * Math.max(Math.abs(fast), Math.abs(mesh))) return fast;
  const integral = exact();
  if (integral === null) return fast;
  // Two readings that agree are one reading: the mesh was only coarse.
  if (
    Math.abs(integral - fast) <=
    VOLUME_AGREEMENT * Math.max(Math.abs(integral), Math.abs(fast))
  ) {
    return fast;
  }
  return Math.abs(integral - mesh) < off ? integral : fast;
}

/** How `kernel.volume` words a solid no exact integrator of its measures. */
const VOLUME_REFUSAL = 'solid_volume: unsupported configuration: ';

/**
 * `measure()` for a body about to be published, or null where the kernel
 * refuses to integrate the solid, in the words of its volume or of the face
 * integral below it. Like a face's refusal (`isFaceMeasurementRefusal`), it
 * carries no code; every other failure stays an error. Only publication may
 * use this: a build gated on a volume must fail without one.
 */
export function publishableVolume(measure: () => number): number | null {
  try {
    return measure();
  } catch (error) {
    if (
      isFaceMeasurementRefusal(error) ||
      (error instanceof Error &&
        error.name === 'Error' &&
        error.message.startsWith(VOLUME_REFUSAL))
    )
      return null;
    throw error;
  }
}

/** Whether the solid has a toroidal face, the only kind the misread drops. */
export function hasToroidalFace(
  kernel: Pick<RemusKernel, 'getSolidFaces' | 'getSurfaceType'>,
  solid: number
): boolean {
  for (const face of kernel.getSolidFaces(solid)) {
    if (kernel.getSurfaceType(face).toLowerCase() === 'torus') return true;
  }
  return false;
}

/** A mesh of the solid fine enough to tell a misread from a chord error. */
function arbitrationMeshVolume(
  kernel: RemusKernel,
  solid: number
): number | null {
  try {
    const box = kernel.boundingBox(solid);
    const size = Math.hypot(
      box[3]! - box[0]!,
      box[4]! - box[1]!,
      box[5]! - box[2]!
    );
    const mesh = kernel.tessellateSolid(solid, Math.max(size, 1e-6) * 1e-3);
    try {
      return meshSignedVolume(mesh.positions, mesh.indices);
    } finally {
      mesh.free();
    }
  } catch {
    return null;
  }
}

/**
 * The volume a generated solid is gated on. The fast reading stands when it
 * is positive; a non-positive one on a solid with toroidal faces is checked
 * against the solid's own mesh and exact integral before the solid is
 * refused as having no volume.
 */
export function generatedSolidVolume(
  kernel: RemusKernel,
  solid: number
): number {
  const fast = kernel.volume(solid, MEASUREMENT_DEFLECTION);
  if ((Number.isFinite(fast) && fast > 0) || !hasToroidalFace(kernel, solid)) {
    return fast;
  }
  return reconcileVolume(fast, arbitrationMeshVolume(kernel, solid), () =>
    exactIntegralVolume(kernel, solid)
  );
}
