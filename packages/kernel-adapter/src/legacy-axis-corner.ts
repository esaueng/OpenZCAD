import type { Vec3 } from '@openzcad/geometry';
import type { RemusKernel } from './remus-runtime';
import { surfaceTypeOf } from './exact-sync-memo';

function pointOf(values: ArrayLike<number>): Vec3 {
  return { x: values[0]!, y: values[1]!, z: values[2]! };
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Rounding room for points that lie the same distance from one corner. */
const EQUIDISTANT = 1e-9;

/** Whether `corner` lies on the axis of the circle `arc` was cut from. */
function isOnArcAxis(kernel: RemusKernel, arc: number, corner: Vec3): boolean {
  const [from, to] = kernel.getEdgeParamSpan(arc);
  if (from === undefined || to === undefined) return false;
  const points = [0, 0.5, 1].map((t) =>
    pointOf(kernel.evaluateEdgeCurve(arc, from + (to - from) * t))
  );
  const radii = points.map((point) => distance(point, corner));
  const room =
    EQUIDISTANT *
    Math.max(
      ...radii,
      ...[corner, ...points].flatMap((p) => [p.x, p.y, p.z].map(Math.abs))
    );
  return (
    // A closed circle is a whole turn, which never had a second corner.
    distance(points[0]!, points[2]!) > room &&
    radii.every((radius) => Math.abs(radius - radii[0]!) <= room)
  );
}

/**
 * The mean of the face's vertices as Remus read it before remus#2906, or
 * null when that change did not touch the face.
 *
 * A partial revolve used to give each of its rings its own copy of a profile
 * corner on the axis. The cone or plane face swept from a straight profile
 * line therefore carried that corner twice, joined by an arc of no length.
 * One corner stands there now, so the vertex mean moved while the surface,
 * the boundary and its length stayed the same. The face is recognized by its
 * shape: a single corner where two of its straight edges meet, on the axis
 * of an arc of its own boundary.
 *
 * It only rebuilds what an older reference recorded. Nothing current is
 * measured from it.
 */
export function formerAxisCornerMean(
  kernel: RemusKernel,
  face: number
): Vec3 | null {
  const surface = surfaceTypeOf(kernel, face);
  if (surface !== 'plane' && surface !== 'cone') return null;
  const lines: number[] = [];
  const arcs: number[] = [];
  for (const edge of kernel.getFaceEdges(face)) {
    const type = kernel.getEdgeCurveType(edge);
    if (type === 'LINE') lines.push(edge);
    else if (type === 'CIRCLE') arcs.push(edge);
  }
  if (lines.length < 2 || arcs.length === 0) return null;
  const straightEdges = new Map<number, number>();
  for (const line of lines)
    for (const vertex of new Set(kernel.getEdgeVertexHandles(line)))
      straightEdges.set(vertex, (straightEdges.get(vertex) ?? 0) + 1);
  const corners = [...straightEdges]
    .filter(([, count]) => count === 2)
    .map(([vertex]) => pointOf(kernel.getVertexPosition(vertex)))
    .filter((corner) => arcs.some((arc) => isOnArcAxis(kernel, arc, corner)));
  if (corners.length !== 1) return null;
  const sum = { ...corners[0]! };
  const vertices = kernel.getFaceVertices(face);
  for (const vertex of vertices) {
    const point = pointOf(kernel.getVertexPosition(vertex));
    sum.x += point.x;
    sum.y += point.y;
    sum.z += point.z;
  }
  const count = vertices.length + 1;
  return { x: sum.x / count, y: sum.y / count, z: sum.z / count };
}
