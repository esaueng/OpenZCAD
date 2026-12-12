import { geometryTolerance } from '@openzcad/geometry';
import type { RemusKernel } from './remus-runtime';
import { validateGeneratedSolid } from './exact-shape-utils';
import { MEASUREMENT_DEFLECTION } from './exact-witnesses';

type Point3 = readonly [number, number, number];

/**
 * The sewing tolerance for the apex rebuild. Every vertex it sews is a copy
 * of one already on the plain loft, so the faces meet exactly; it stays an
 * order below the smallest apex standoff the loft admits (1e-6 mm).
 */
const SEW_TOLERANCE = 1e-7;

/**
 * How near the apex point the kernel's cap around it is looked for. The
 * pinned kernel's `create_apex_face` rings the point at a fixed 1e-6 mm.
 */
const CAP_SEARCH_RADIUS = 1e-4;

const gap = (left: ArrayLike<number>, right: ArrayLike<number>) =>
  Math.hypot(left[0]! - right[0]!, left[1]! - right[1]!, left[2]! - right[2]!);

const positions = (kernel: RemusKernel, vertices: Iterable<number>) =>
  [...vertices].map((vertex) => kernel.getVertexPosition(vertex));

/**
 * The vertices an apex loft added around the apex point: those of `solid`
 * near the point that are not corners of the plain loft. Leaving the plain
 * corners out keeps a section corner just beneath the point from being taken
 * for, or measured as, part of the apex.
 */
export function apexVertices(
  kernel: RemusKernel,
  solid: number,
  plain: number,
  apex: Point3
): Float64Array[] {
  const corners = positions(kernel, kernel.getSolidVertices(plain));
  return positions(kernel, kernel.getSolidVertices(solid)).filter(
    (position) =>
      gap(position, apex) <= CAP_SEARCH_RADIUS &&
      corners.every((corner) => gap(position, corner) > SEW_TOLERANCE)
  );
}

/** Whether {@link apexVertices} found one vertex, at the point itself. */
export function endsInApex(near: Float64Array[], apex: Point3): boolean {
  return (
    near.length === 1 &&
    gap(near[0]!, apex) <= geometryTolerance(Math.hypot(...apex))
  );
}

/**
 * Close a ruled loft to a true apex vertex (#2326).
 *
 * The pinned kernel's `loftWithOptions` with `endPoint` rings the point with
 * a 1e-6 mm square and closes the run with that flat cap, so the body and its
 * STEP export carry an extra face and four edges where one vertex was asked
 * for. For straight-edged sections the true apex is exact: the plain loft
 * with its closing cap replaced by one planar triangle per cap edge. The cap
 * is the plain loft's planar face with exactly the closing section's corners,
 * so a band face lying flat in the same plane is never taken for it.
 *
 * The rebuild is admitted only when it proves itself: the point stands off
 * the cap's outward side, and the result is a valid closed solid with one
 * triangle per cap edge in place of the cap, one new vertex (at the point)
 * and exactly the plain volume plus the pyramid over the cap. Anything else
 * returns null and the caller keeps the kernel's build and says so.
 */
export function sewLoftApex(
  kernel: RemusKernel,
  plain: number,
  plainVolume: number,
  closingSection: number,
  apex: Point3
): number | null {
  try {
    const corners = positions(kernel, kernel.getFaceVertices(closingSection));
    const faces = [...kernel.getSolidFaces(plain)];
    const caps = faces.filter((face) => {
      const vertices = positions(kernel, kernel.getFaceVertices(face));
      return (
        kernel.getSurfaceType(face) === 'plane' &&
        kernel.getFaceWires(face).length === 1 &&
        vertices.length === corners.length &&
        vertices.every((position) =>
          corners.some((corner) => gap(position, corner) <= SEW_TOLERANCE)
        )
      );
    });
    if (caps.length !== 1) return null;
    const cap = caps[0]!;
    const normal = kernel.getFaceNormal(cap);
    const standoff =
      normal[0]! * (apex[0] - corners[0]![0]!) +
      normal[1]! * (apex[1] - corners[0]![1]!) +
      normal[2]! * (apex[2] - corners[0]![2]!);
    if (!(standoff > 0)) return null;
    const triangles = [
      ...kernel.getWireEdges(kernel.getFaceOuterWire(cap))
    ].map((edge) => {
      if (kernel.getEdgeCurveType(edge) !== 'LINE') throw new Error();
      return kernel.makePolygon(
        Float64Array.from([...kernel.getEdgeVertices(edge), ...apex])
      );
    });
    const kept = faces.filter((face) => face !== cap);
    const sewn = validateGeneratedSolid(
      kernel,
      kernel.sewFaces(Uint32Array.from([...kept, ...triangles]), SEW_TOLERANCE),
      'Loft to an apex point'
    );
    const expected =
      plainVolume +
      (kernel.faceArea(cap, MEASUREMENT_DEFLECTION) * standoff) / 3;
    return kernel.getSolidFaces(sewn).length ===
      kept.length + triangles.length &&
      endsInApex(apexVertices(kernel, sewn, plain, apex), apex) &&
      Math.abs(kernel.volume(sewn, MEASUREMENT_DEFLECTION) - expected) <=
        geometryTolerance(expected)
      ? sewn
      : null;
  } catch {
    return null;
  }
}

/**
 * The Diagnostics warning for a kernel apex cap the adapter could not
 * rebuild, with the cap's measured width.
 */
export function apexCapWarning(near: Float64Array[]): string {
  let span = 0;
  for (const left of near) {
    for (const right of near) span = Math.max(span, gap(left, right));
  }
  return `The loft apex point is approximated: the kernel ends this loft in a flat cap${near.length > 1 ? ` ${span.toExponential(1)} mm across` : ''} instead of a vertex at the point, and the STEP export carries that face.`;
}
