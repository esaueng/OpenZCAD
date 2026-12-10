import { geometryTolerance, type PlaneBasis } from '@openzcad/geometry';
import type { RemusKernel } from './remus-runtime';
import { validateGeneratedSolid } from './exact-shape-utils';
import { MEASUREMENT_DEFLECTION } from './exact-witnesses';

type Point3 = readonly [number, number, number];

/**
 * The sewing tolerance for the apex rebuild. Every vertex the rebuild sews is
 * a bit-for-bit copy of one already on the plain loft, so the faces meet
 * exactly and the tolerance only has to absorb rounding. It stays an order
 * below the smallest apex standoff the loft admits (1e-6 mm), so sewing can
 * never fold the apex onto a section vertex beneath it.
 */
const APEX_SEW_TOLERANCE = 1e-7;

/**
 * How near a vertex must be to the apex point to count as the kernel's cap
 * around it. The pinned kernel's `create_apex_face` helper rings the point at
 * a fixed 1e-6 mm; this reaches a hundred times further so a future change in
 * that radius is still measured, and stays far inside any section a user
 * draws.
 */
const APEX_CAP_SEARCH_RADIUS = 1e-4;

function distance(left: ArrayLike<number>, right: ArrayLike<number>): number {
  return Math.hypot(
    left[0]! - right[0]!,
    left[1]! - right[1]!,
    left[2]! - right[2]!
  );
}

function vertexPositions(kernel: RemusKernel, solid: number): number[][] {
  return [...kernel.getSolidVertices(solid)].map((vertex) => [
    ...kernel.getVertexPosition(vertex)
  ]);
}

/**
 * Whether `solid` already ends in one vertex at the apex point, with no other
 * vertex crowded around it: what a kernel that builds a true apex returns.
 */
export function endsInApexVertex(
  kernel: RemusKernel,
  solid: number,
  apex: Point3
): boolean {
  const near = vertexPositions(kernel, solid).filter(
    (position) => distance(position, apex) <= APEX_CAP_SEARCH_RADIUS
  );
  return (
    near.length === 1 &&
    distance(near[0]!, apex) <= geometryTolerance(Math.hypot(...apex))
  );
}

/**
 * The widest span across the cap a kernel apex loft leaves around the apex
 * point, in model millimetres, or null when no vertex lies near the point.
 */
export function apexCapSpan(
  kernel: RemusKernel,
  solid: number,
  apex: Point3
): number | null {
  const near = vertexPositions(kernel, solid).filter(
    (position) => distance(position, apex) <= APEX_CAP_SEARCH_RADIUS
  );
  if (near.length === 0) return null;
  let span = 0;
  for (let i = 0; i < near.length; i += 1) {
    for (let j = i + 1; j < near.length; j += 1) {
      span = Math.max(span, distance(near[i]!, near[j]!));
    }
  }
  return span;
}

/**
 * The one face of the plain loft that closes the run: a planar face with
 * exactly the closing section's corners. Matching the corners, not just the
 * plane, keeps a band face that lies flat in the same plane (a section run
 * whose last two sections are coplanar) from being taken for the cap. Null
 * when there is not exactly one such face, or it is not a single
 * straight-edged loop the rebuild can fan from.
 */
function closingCapFace(
  kernel: RemusKernel,
  plain: number,
  closingSection: number
): number | null {
  const corners = [...kernel.getFaceVertices(closingSection)].map((vertex) =>
    kernel.getVertexPosition(vertex)
  );
  const matchesSection = (face: number) => {
    const vertices = [...kernel.getFaceVertices(face)];
    return (
      vertices.length === corners.length &&
      vertices.every((vertex) => {
        const position = kernel.getVertexPosition(vertex);
        return corners.some(
          (corner) => distance(position, corner) <= APEX_SEW_TOLERANCE
        );
      })
    );
  };
  const caps = [...kernel.getSolidFaces(plain)].filter(
    (face) => kernel.getSurfaceType(face) === 'plane' && matchesSection(face)
  );
  if (caps.length !== 1) return null;
  const cap = caps[0]!;
  if (kernel.getFaceWires(cap).length !== 1) return null;
  const edges = kernel.getWireEdges(kernel.getFaceOuterWire(cap));
  for (const edge of edges) {
    if (kernel.getEdgeCurveType(edge) !== 'LINE') return null;
  }
  return cap;
}

/**
 * Close a ruled loft to a true apex vertex.
 *
 * The pinned kernel's `loftWithOptions` with `endPoint` does not end in the
 * point: it rings it with a four-vertex polygon of radius 1e-6 mm and closes
 * the run with that microscopic flat cap, so the body and its STEP export
 * carry an extra face and four edges where the user asked for one vertex
 * (#2326). For straight-edged sections the true apex is easy to state
 * exactly: the plain loft with its closing cap replaced by one planar
 * triangle from each cap edge to the point. That is sewn here.
 *
 * The rebuild is admitted only when it proves itself: a valid closed solid
 * whose single new vertex is the apex, with one triangle per cap edge in
 * place of the cap, measuring exactly the plain loft plus the pyramid over
 * the cap (area x standoff / 3). Anything else returns null and the caller
 * keeps the kernel's build and says so.
 */
export function sewLoftApex(
  kernel: RemusKernel,
  plain: number,
  plainVolume: number,
  closingSection: number,
  closingPlane: PlaneBasis,
  apex: Point3
): number | null {
  try {
    const cap = closingCapFace(kernel, plain, closingSection);
    if (cap === null) return null;
    const capEdges = [...kernel.getWireEdges(kernel.getFaceOuterWire(cap))];
    const triangles = capEdges.map((edge) => {
      const ends = kernel.getEdgeVertices(edge);
      return kernel.makePolygon(
        Float64Array.from([
          ends[0]!,
          ends[1]!,
          ends[2]!,
          ends[3]!,
          ends[4]!,
          ends[5]!,
          ...apex
        ])
      );
    });
    const kept = [...kernel.getSolidFaces(plain)].filter(
      (face) => face !== cap
    );
    const sewn = validateGeneratedSolid(
      kernel,
      kernel.sewFaces(
        Uint32Array.from([...kept, ...triangles]),
        APEX_SEW_TOLERANCE
      ),
      'Loft to an apex point'
    );
    if (kernel.getSolidFaces(sewn).length !== kept.length + triangles.length) {
      return null;
    }
    const plainVertexCount = kernel.getSolidVertices(plain).length;
    if (kernel.getSolidVertices(sewn).length !== plainVertexCount + 1) {
      return null;
    }
    if (!endsInApexVertex(kernel, sewn, apex)) return null;
    const standoff = Math.abs(
      (apex[0] - closingPlane.origin.x) * closingPlane.normal.x +
        (apex[1] - closingPlane.origin.y) * closingPlane.normal.y +
        (apex[2] - closingPlane.origin.z) * closingPlane.normal.z
    );
    const expected =
      plainVolume +
      (kernel.faceArea(cap, MEASUREMENT_DEFLECTION) * standoff) / 3;
    const measured = kernel.volume(sewn, MEASUREMENT_DEFLECTION);
    if (Math.abs(measured - expected) > geometryTolerance(expected)) {
      return null;
    }
    return sewn;
  } catch {
    return null;
  }
}

/**
 * The Diagnostics warning for a kernel apex loft the adapter could not
 * rebuild to a true apex, with the cap's measured size.
 */
export function apexCapWarning(span: number | null): string {
  const size =
    span === null ? 'a flat cap' : `a flat cap ${formatSpan(span)} mm across`;
  return `The loft apex point is approximated: the kernel closes this loft with ${size} around the point instead of a single vertex, so the body and its STEP export carry that extra face and its edges. Clear the apex point and close the run with a small final section if the export needs exact topology.`;
}

function formatSpan(value: number): string {
  if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(1);
  return Number(value.toPrecision(3)).toString();
}
