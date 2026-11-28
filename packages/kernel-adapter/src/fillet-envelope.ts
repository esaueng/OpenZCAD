import type { RemusKernel } from './remus-runtime';

/**
 * Surfaces with no interior extreme along a fixed direction: every ruling of
 * a plane, cylinder or cone runs to the face's boundary, and the height of
 * the surface along any direction is monotonic (or constant) on a ruling. So
 * such a face reaches no further along an axis than its boundary edges do.
 */
const RULED_SURFACE_TYPES = new Set(['plane', 'cylinder', 'cone']);

function insideEnvelope(
  box: ArrayLike<number>,
  bounds: ArrayLike<number>,
  tolerance: number
): boolean {
  for (let side = 0; side < 6; side += 1) {
    if (
      side < 3
        ? box[side]! < bounds[side]! - tolerance
        : box[side]! > bounds[side]! + tolerance
    )
      return false;
  }
  return true;
}

/**
 * A fillet's faces can be boxed past the source box although the fillet
 * stays inside it: a trimmed spline by its control hull, and a cylinder band
 * with oblique ends (the round along a slanted edge between two drafted
 * walls, #2116) by its untrimmed turn. Certify only those loose faces; keep
 * the original envelope tolerance and all other guards.
 *
 * A loose plane, cylinder or cone is certified by its boundary: the face
 * reaches no further than its edges ({@link RULED_SURFACE_TYPES}), and an
 * edge lies inside every face that uses it, so the face is inside the
 * envelope when each of its edges also bounds a face whose own box is. Any
 * other loose face is meshed at a finer chord tolerance. `tessellateFace`
 * meshes a face's untrimmed surface, which is why the ruled faces above are
 * not sent to it: the band of #2116 meshes 300 mm past its 30 mm length.
 * Missing bindings or a tessellation work limit fail closed.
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
    const tight = new Set<number>();
    for (const face of faces) {
      const box = kernel.sheetBoundingBox(
        kernel.makeSheetBody(Uint32Array.of(face))
      );
      if (box.length !== 6 || [...box].some((value) => !Number.isFinite(value)))
        return false;
      if (insideEnvelope(box, bounds, tolerance)) {
        tight.add(face);
        continue;
      }
      loose.push({
        face,
        sides: Array.from({ length: 6 }, (_, side) => side).filter((side) =>
          side < 3
            ? box[side]! < bounds[side]! - tolerance
            : box[side]! > bounds[side]! + tolerance
        )
      });
    }
    /** Edge handle to the in-envelope faces it bounds, built on demand. */
    let tightFacesByEdge: Map<number, number> | null = null;
    const boundedByTightFaces = (face: number): boolean => {
      if (
        typeof kernel.getFaceEdges !== 'function' ||
        typeof kernel.getSurfaceType !== 'function' ||
        !RULED_SURFACE_TYPES.has(kernel.getSurfaceType(face))
      )
        return false;
      if (tightFacesByEdge === null) {
        tightFacesByEdge = new Map();
        for (const other of tight) {
          for (const edge of kernel.getFaceEdges(other)) {
            tightFacesByEdge.set(edge, (tightFacesByEdge.get(edge) ?? 0) + 1);
          }
        }
      }
      const edges = kernel.getFaceEdges(face);
      return (
        edges.length > 0 &&
        edges.every((edge) => (tightFacesByEdge!.get(edge) ?? 0) > 0)
      );
    };
    for (const { face, sides } of loose) {
      if (boundedByTightFaces(face)) continue;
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
