/**
 * Why the kernel refused a Shell, read from the target's exact B-rep.
 *
 * Remus refuses several different shells with one sentence ("a free loop of
 * the shelled body lies in none of the opened faces' planes"): two opened
 * faces that share an edge (#2239), a fillet that runs tangent into an
 * opened face (#1630), and a wall thick enough to close a round section of
 * the body (#2240). The first two hold at every wall thickness and the third
 * goes away below one, so a single sentence for all three has to be wrong
 * about a thinner wall for at least one of them.
 *
 * The cause is read here instead, from the B-rep the kernel was given, and
 * only as far as it can be proved: adjacency and tangency are exact
 * topology and analytic geometry, and a closed section is reported only
 * after a wall just under its radius has actually been built. A refusal none
 * of these explains carries no cause.
 */

/** A refused shell's cause, as `KernelRefusal.kernelReason` carries it. */
export type ShellRefusalCause =
  /** Two opened faces share an edge; no wall thickness builds it. */
  | { readonly reason: 'adjacent_openings' }
  /** A rounded face runs tangent into an opened face; likewise. */
  | { readonly reason: 'rounded_face_at_opening' }
  /**
   * The wall is at least `limit`, the radius of a round section of the body,
   * so that section's inner wall closes; a wall just under `limit` builds.
   */
  | { readonly reason: 'wall_closes_round_section'; readonly limit: number };

/** The read-only kernel calls the cause is read with. */
export interface ShellCauseKernel {
  getSolidFaces(solid: number): Uint32Array;
  getFaceEdges(face: number): Uint32Array;
  getFaceVertices(face: number): Uint32Array;
  getVertexPosition(vertex: number): Float64Array;
  getSurfaceType(face: number): string;
  getFaceNormal(face: number): Float64Array;
  getAnalyticSurfaceParams(face: number): string;
  classifyPoint(
    solid: number,
    x: number,
    y: number,
    z: number,
    tolerance: number
  ): string;
}

/** Whether `kernel` has every call {@link shellRefusalCause} reads. */
export function canReadShellCause(
  kernel: Partial<ShellCauseKernel>
): kernel is ShellCauseKernel {
  return (
    typeof kernel.getSolidFaces === 'function' &&
    typeof kernel.getFaceEdges === 'function' &&
    typeof kernel.getFaceVertices === 'function' &&
    typeof kernel.getVertexPosition === 'function' &&
    typeof kernel.getSurfaceType === 'function' &&
    typeof kernel.getFaceNormal === 'function' &&
    typeof kernel.getAnalyticSurfaceParams === 'function' &&
    typeof kernel.classifyPoint === 'function'
  );
}

type Triple = readonly [number, number, number];

/** Sine of the largest angle still read as tangent or perpendicular. */
const ANGLE_TOLERANCE = 1e-6;
/**
 * How far under a section's radius the proving wall is built. Close enough
 * that the sentence "thinner than the radius" is true of it, and far enough
 * that the bore it leaves (a thousandth of the radius) is not degenerate.
 */
const PROBE_RATIO = 1 - 1e-3;

function triple(value: unknown): Triple | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as unknown[];
  return typeof x === 'number' &&
    typeof y === 'number' &&
    typeof z === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(z)
    ? [x, y, z]
    : null;
}

const dot = (a: Triple, b: Triple): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Cylinder {
  readonly origin: Triple;
  readonly axis: Triple;
  readonly radius: number;
}

function cylinderOf(kernel: ShellCauseKernel, face: number): Cylinder | null {
  if (kernel.getSurfaceType(face) !== 'cylinder') return null;
  let record: unknown;
  try {
    record = JSON.parse(kernel.getAnalyticSurfaceParams(face));
  } catch {
    return null;
  }
  if (!record || typeof record !== 'object') return null;
  const { origin, axis, radius } = record as Record<string, unknown>;
  const at = triple(origin);
  const along = triple(axis);
  if (!at || !along || typeof radius !== 'number') return null;
  const length = Math.hypot(along[0], along[1], along[2]);
  if (!Number.isFinite(radius) || radius <= 0 || !(length > 0)) return null;
  return {
    origin: at,
    axis: [along[0] / length, along[1] / length, along[2] / length],
    radius
  };
}

function faceCentroid(kernel: ShellCauseKernel, face: number): Triple | null {
  const vertices = kernel.getFaceVertices(face);
  if (vertices.length === 0) return null;
  const sum = [0, 0, 0];
  for (const vertex of vertices) {
    const position = kernel.getVertexPosition(vertex);
    for (let axis = 0; axis < 3; axis += 1) sum[axis]! += position[axis]!;
  }
  return [
    sum[0]! / vertices.length,
    sum[1]! / vertices.length,
    sum[2]! / vertices.length
  ];
}

function planeOf(
  kernel: ShellCauseKernel,
  face: number
): { normal: Triple; point: Triple } | null {
  if (kernel.getSurfaceType(face) !== 'plane') return null;
  try {
    const normal = triple(Array.from(kernel.getFaceNormal(face)));
    const point = faceCentroid(kernel, face);
    return normal && point ? { normal, point } : null;
  } catch {
    return null;
  }
}

/** Whether two opened faces share an edge. */
function openingsShareAnEdge(
  kernel: ShellCauseKernel,
  openingFaces: readonly number[]
): boolean {
  const seen = new Set<number>();
  for (const face of openingFaces) {
    const edges = new Set(kernel.getFaceEdges(face));
    for (const edge of edges) {
      if (seen.has(edge)) return true;
    }
    for (const edge of edges) seen.add(edge);
  }
  return false;
}

/**
 * Whether a kept cylinder runs tangent into an opened face along an edge
 * they share: its axis lies parallel to the opened plane, one radius off it.
 * That is a fillet along a straight edge of the opened face (#1630). Only a
 * cylinder is read: the kernel refuses a torus or a spline beside an opening
 * in other words, before it reaches the rim.
 */
function roundedFaceAtOpening(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[]
): boolean {
  const opened = new Set(openingFaces);
  for (const opening of openingFaces) {
    const plane = planeOf(kernel, opening);
    if (!plane) continue;
    const rim = new Set(kernel.getFaceEdges(opening));
    for (const face of kernel.getSolidFaces(solid)) {
      if (
        opened.has(face) ||
        !kernel.getFaceEdges(face).some((edge) => rim.has(edge))
      ) {
        continue;
      }
      const cylinder = cylinderOf(kernel, face);
      if (!cylinder) continue;
      const offset: Triple = [
        cylinder.origin[0] - plane.point[0],
        cylinder.origin[1] - plane.point[1],
        cylinder.origin[2] - plane.point[2]
      ];
      if (
        Math.abs(dot(plane.normal, cylinder.axis)) <= ANGLE_TOLERANCE &&
        Math.abs(Math.abs(dot(offset, plane.normal)) - cylinder.radius) <=
          ANGLE_TOLERANCE * Math.max(1, cylinder.radius)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The smallest radius among the kept cylinders the wall reaches the axis of:
 * round sections with material on their axis and a radius no larger than the
 * wall. Null when there is none.
 */
function closedSectionRadius(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[],
  thickness: number,
  tolerance: number
): number | null {
  const opened = new Set(openingFaces);
  let smallest: number | null = null;
  for (const face of kernel.getSolidFaces(solid)) {
    if (opened.has(face)) continue;
    const cylinder = cylinderOf(kernel, face);
    if (!cylinder || cylinder.radius > thickness + tolerance) continue;
    if (smallest !== null && cylinder.radius >= smallest) continue;
    const centroid = faceCentroid(kernel, face);
    if (!centroid) continue;
    // The point of the axis level with the face: inside the body for a
    // section the wall can close, outside it for the wall of a hole.
    const along = dot(
      [
        centroid[0] - cylinder.origin[0],
        centroid[1] - cylinder.origin[1],
        centroid[2] - cylinder.origin[2]
      ],
      cylinder.axis
    );
    let where: string;
    try {
      where = kernel.classifyPoint(
        solid,
        cylinder.origin[0] + along * cylinder.axis[0],
        cylinder.origin[1] + along * cylinder.axis[1],
        cylinder.origin[2] + along * cylinder.axis[2],
        tolerance
      );
    } catch {
      continue;
    }
    if (where === 'inside') smallest = cylinder.radius;
  }
  return smallest;
}

/**
 * The cause of a refused shell, or null when none can be proved.
 *
 * `noFlatRim` says the kernel refused for want of a flat rim, the one
 * refusal adjacent openings and a tangent fillet produce; neither is read
 * into any other refusal. `builds` runs the same shell at another wall
 * thickness, through every acceptance rule the real one passes, and must
 * leave the kernel as it found it. It is asked at most once, and only where
 * a round section the wall closes could explain the refusal; a null `builds`
 * skips that cause.
 */
export function shellRefusalCause(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[],
  thickness: number,
  tolerance: number,
  noFlatRim: boolean,
  builds: ((thickness: number) => boolean) | null
): ShellRefusalCause | null {
  try {
    if (noFlatRim && openingsShareAnEdge(kernel, openingFaces)) {
      return { reason: 'adjacent_openings' };
    }
    if (noFlatRim && roundedFaceAtOpening(kernel, solid, openingFaces)) {
      return { reason: 'rounded_face_at_opening' };
    }
    if (!builds) return null;
    const radius = closedSectionRadius(
      kernel,
      solid,
      openingFaces,
      thickness,
      tolerance
    );
    if (radius === null) return null;
    const probe = radius * PROBE_RATIO;
    return probe > tolerance && builds(probe)
      ? { reason: 'wall_closes_round_section', limit: radius }
      : null;
  } catch {
    // A cause that cannot be read is no cause; the refusal stands as it was.
    return null;
  }
}

/**
 * Which of the six axis directions (−x, −y, −z, +x, +y, +z) leave the body
 * through an opened face, so that no wall stands on that side.
 *
 * A straight path out of the body along a direction leaves through a face
 * whose outward normal has a positive component along it. Where no opened
 * face has one, every such path ends on a kept face, and a point of the
 * cavity must stand more than one wall from it. A planar opening opens the
 * directions its normal leans into; an opening that is not a readable plane
 * opens all six, which only ever lets the kernel decide.
 */
export function openDirections(
  kernel: Pick<ShellCauseKernel, 'getSurfaceType' | 'getFaceNormal'>,
  openingFaces: readonly number[],
  tolerance: number
): boolean[] {
  const open = [false, false, false, false, false, false];
  for (const face of openingFaces) {
    let normal: Triple | null;
    try {
      normal =
        kernel.getSurfaceType(face) === 'plane'
          ? triple(Array.from(kernel.getFaceNormal(face)))
          : null;
    } catch {
      normal = null;
    }
    if (!normal) return [true, true, true, true, true, true];
    for (let axis = 0; axis < 3; axis += 1) {
      if (normal[axis]! < -tolerance) open[axis] = true;
      if (normal[axis]! > tolerance) open[axis + 3] = true;
    }
  }
  return open;
}
