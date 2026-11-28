import {
  canReadEdgeBounds,
  conservativeEdgeBounds,
  emptyBox,
  growBox,
  type Box
} from './edge-bounds';
import type { RemusKernel } from './remus-runtime';

/**
 * Surfaces with no interior extreme along a fixed direction: every ruling of
 * a plane, cylinder or cone runs to the face's boundary (or, on a cone, to
 * the apex), and the height of the surface along any direction is monotonic
 * (or constant) on a ruling. So such a face reaches no further along an axis
 * than its boundary edges and, for a cone, its apex do.
 */
const RULED_SURFACE_TYPES = new Set(['plane', 'cylinder', 'cone']);

/** The sides (−x, −y, −z, +x, +y, +z) on which `box` leaves the envelope. */
function sidesOutside(
  box: ArrayLike<number>,
  bounds: ArrayLike<number>,
  tolerance: number
): number[] {
  const sides: number[] = [];
  for (let side = 0; side < 6; side += 1) {
    if (
      side < 3
        ? box[side]! < bounds[side]! - tolerance
        : box[side]! > bounds[side]! + tolerance
    )
      sides.push(side);
  }
  return sides;
}

/** The apex of a cone face, or null when its record cannot be read. */
function coneApex(
  kernel: RemusKernel,
  face: number
): [number, number, number] | null {
  if (typeof kernel.getAnalyticSurfaceParams !== 'function') return null;
  let record: unknown;
  try {
    record = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    return null;
  }
  const apex =
    record && typeof record === 'object'
      ? (record as { apex?: unknown }).apex
      : null;
  return Array.isArray(apex) &&
    apex.length === 3 &&
    apex.every(
      (value): value is number =>
        typeof value === 'number' && Number.isFinite(value)
    )
    ? (apex as [number, number, number])
    : null;
}

/**
 * A box a plane, cylinder or cone face cannot leave, from its boundary:
 * every one of its edges, bounded conservatively from its own curve, and
 * for a cone the apex its rulings may run to. Null for any other surface
 * and for a face with an edge that cannot be bounded: no box, not a verdict
 * on the face.
 */
function ruledFaceReach(kernel: RemusKernel, face: number): Box | null {
  if (
    typeof kernel.getFaceEdges !== 'function' ||
    typeof kernel.getSurfaceType !== 'function' ||
    !canReadEdgeBounds(kernel)
  )
    return null;
  const surfaceType = kernel.getSurfaceType(face);
  if (!RULED_SURFACE_TYPES.has(surfaceType)) return null;
  const edges = kernel.getFaceEdges(face);
  if (edges.length === 0) return null;
  const reach = emptyBox();
  for (const edge of edges) {
    const box = conservativeEdgeBounds(kernel, edge);
    if (!box) return null;
    growBox(reach, box.slice(0, 3));
    growBox(reach, box.slice(3));
  }
  if (surfaceType === 'cone') {
    // Whether the face runs up to its apex is not read from the topology
    // (a full cone has no edge there), so the apex always counts.
    const apex = coneApex(kernel, face);
    if (!apex) return null;
    growBox(reach, apex);
  }
  return reach;
}

/**
 * A fillet's faces can be boxed past the source box although the fillet
 * stays inside it: a trimmed spline by its control hull, and a cylinder band
 * with oblique ends (the round along a slanted edge between two drafted
 * walls, #2116) by its untrimmed turn. Certify only those loose faces; keep
 * the original envelope tolerance and all other guards.
 *
 * A loose plane, cylinder or cone is certified by its boundary: the face
 * reaches no further than its edges ({@link RULED_SURFACE_TYPES}), so it is
 * inside the envelope when a conservative box of every one of its trimmed
 * edges is ({@link conservativeEdgeBounds}: exact extremes of lines and
 * conic arcs, control hulls of splines). The neighbouring faces' kernel
 * boxes prove nothing here: Remus boxes a planar face by sampling its
 * edges, and the cap of a 110° sector of radius 10 is boxed to y = 9.936686
 * although the arc it shares with the cylinder reaches y = 10. For the same
 * reason a planar face is not taken as inside on its kernel box alone: where
 * its edges can be bounded and their box leaves the envelope, it is loose.
 *
 * Any other loose face, and a ruled one with an edge that cannot be read or
 * whose bounds do leave the envelope, is meshed at a finer chord tolerance.
 * `tessellateFace` meshes the untrimmed surface of some faces, which is why
 * the ruled ones are tried by their boundary first: the band of #2116
 * meshes 300 mm past its 30 mm length. Missing bindings or a tessellation
 * work limit fail closed.
 */
export function certifyFilletEnvelope(
  kernel: RemusKernel,
  solid: number,
  bounds: ArrayLike<number>,
  tolerance: number
): boolean {
  if (
    typeof kernel.makeSheetBody !== 'function' ||
    typeof kernel.sheetBoundingBox !== 'function' ||
    typeof kernel.tessellateFace !== 'function' ||
    typeof kernel.checkpoint !== 'function' ||
    typeof kernel.restore !== 'function' ||
    typeof kernel.discardCheckpoint !== 'function'
  )
    return false;
  const checkpoint = kernel.checkpoint();
  const deflection = tolerance / 4;
  try {
    const faces = kernel.getSolidFaces(solid);
    if (faces.length === 0) return false;
    const loose: { face: number; sides: number[] }[] = [];
    for (const face of faces) {
      const box = kernel.sheetBoundingBox(
        kernel.makeSheetBody(Uint32Array.of(face))
      );
      if (box.length !== 6 || [...box].some((value) => !Number.isFinite(value)))
        return false;
      const boxSides = sidesOutside(box, bounds, tolerance);
      // The kernel's box of a planar face is sampled, so it is checked
      // against the face's edges even where it lies inside the envelope.
      const reach =
        boxSides.length > 0 ||
        (typeof kernel.getSurfaceType === 'function' &&
          kernel.getSurfaceType(face) === 'plane')
          ? ruledFaceReach(kernel, face)
          : null;
      const reachSides = reach ? sidesOutside(reach, bounds, tolerance) : null;
      // Proved inside by its boundary, or boxed inside with no boundary
      // that says otherwise.
      if (reachSides ? reachSides.length === 0 : boxSides.length === 0)
        continue;
      loose.push({
        face,
        sides: [...new Set([...boxSides, ...(reachSides ?? [])])]
      });
    }
    for (const { face, sides } of loose) {
      const mesh = kernel.tessellateFace(face, deflection, 0.06);
      try {
        const positions = mesh.positions;
        if (positions.length < 3 || positions.length % 3 !== 0) return false;
        const extremes = [
          Infinity,
          Infinity,
          Infinity,
          -Infinity,
          -Infinity,
          -Infinity
        ];
        for (let at = 0; at < positions.length; at += 3) {
          for (let axis = 0; axis < 3; axis++) {
            const value = positions[at + axis]!;
            if (!Number.isFinite(value)) return false;
            extremes[axis] = Math.min(extremes[axis]!, value);
            extremes[axis + 3] = Math.max(extremes[axis + 3]!, value);
          }
        }
        for (const side of sides) {
          // Include the chord error and the same conservative Float32
          // rounding allowance used by exact-bounds, even for Float64 data.
          const slack = deflection + 4 * Math.abs(extremes[side]!) * 2 ** -23;
          if (
            side < 3
              ? extremes[side]! - slack < bounds[side]! - tolerance
              : extremes[side]! + slack > bounds[side]! + tolerance
          )
            return false;
        }
      } finally {
        mesh.free();
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    // The candidate predates this checkpoint; only temporary sheets go away.
    kernel.restore(checkpoint);
    kernel.discardCheckpoint(checkpoint);
  }
}
