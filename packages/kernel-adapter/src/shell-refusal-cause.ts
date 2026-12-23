/**
 * Why the kernel refused a Shell, read from the target's exact B-rep.
 *
 * Remus refuses several different shells with one sentence ("a free loop of
 * the shelled body lies in none of the opened faces' planes"): opened faces
 * that share an edge beside something it cannot trim (#2239), a fillet that
 * runs tangent into an opened face (#1630), and a wall thick enough to close
 * a round section of the body (#2240). A thinner wall never helps the second
 * and always the third, so a single sentence for all three has to be wrong
 * about a thinner wall for at least one of them.
 *
 * Since 2026.3.52 the kernel builds many of the first two. Openings that
 * share an edge come out exact. A fillet at the opening does too where the
 * wall is at least as thick as its radius; a thinner wall it runs straight
 * up through the fillet, which leaves less than the asked thickness there
 * and nothing at the rim. {@link wallThinnedByRound} finds that shell before
 * the kernel is asked, and it stays refused as it always was.
 *
 * The cause is read here instead, from the B-rep the kernel was given, and
 * only as far as it can be proved: adjacency and tangency are exact
 * topology and analytic geometry, and a closed section is reported only
 * after a wall just under its radius has actually been built and its cavity
 * found inside that section. A trial that builds without reaching the
 * section proves only that the thinner wall builds, and that is all it is
 * reported as. A refusal none of these explains carries no cause.
 */

/** A refused shell's cause, as `KernelRefusal.kernelReason` carries it. */
export type ShellRefusalCause =
  /**
   * Two opened faces that are not one flat opening share an edge, and half
   * the wall did not build with them either.
   */
  | { readonly reason: 'adjacent_openings' }
  /**
   * A rounded face runs tangent into an opened face. A thinner wall never
   * helps; `builds` is the round's radius, where a wall that thick has been
   * built with the same openings.
   */
  | { readonly reason: 'rounded_face_at_opening'; readonly builds?: number }
  /**
   * The wall is at least `limit`, the radius of a round section of the body,
   * so that section's inner wall closes; a wall just under `limit` builds.
   */
  | { readonly reason: 'wall_closes_round_section'; readonly limit: number }
  /**
   * A wall of `builds` builds with the same openings, and nothing more is
   * known: the openings share an edge, or the trial's cavity stops short of
   * the round section the refused wall could have closed, so that section is
   * not shown to be the cause.
   */
  | { readonly reason: 'thinner_wall_builds'; readonly builds: number };

/**
 * A trial of the same shell at another wall thickness, through every
 * acceptance rule the real one passes, leaving the kernel as it found it.
 * Null when the trial is refused; otherwise whether `probe` lies in the
 * trial's cavity or opening (outside its material) rather than in its wall.
 */
export type ShellTrial = (
  thickness: number,
  probe: readonly [number, number, number]
) => { readonly probeInCavity: boolean } | null;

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

/** A face's analytic record, or null for one the kernel gives none for. */
function surfaceRecord(
  kernel: ShellCauseKernel,
  face: number
): Record<string, unknown> | null {
  try {
    const record: unknown = JSON.parse(kernel.getAnalyticSurfaceParams(face));
    return record && typeof record === 'object'
      ? (record as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function cylinderOf(kernel: ShellCauseKernel, face: number): Cylinder | null {
  if (kernel.getSurfaceType(face) !== 'cylinder') return null;
  const record = surfaceRecord(kernel, face);
  if (!record) return null;
  const { origin, axis, radius } = record;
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

/**
 * Whether two planar faces lie in one plane, facing the same way: parallel
 * normals that agree in sense, and each face's point within `tolerance` of
 * the other's plane. Both separations are read, so the answer does not
 * depend on which face is named first: two faces a hair off parallel can
 * have the first one's point on the second's plane but not the other way
 * round, and those are not one plane.
 */
function coplanar(
  kernel: ShellCauseKernel,
  first: number,
  second: number,
  tolerance: number
): boolean {
  const a = planeOf(kernel, first);
  const b = planeOf(kernel, second);
  if (!a || !b) return false;
  const cross = Math.hypot(
    a.normal[1] * b.normal[2] - a.normal[2] * b.normal[1],
    a.normal[2] * b.normal[0] - a.normal[0] * b.normal[2],
    a.normal[0] * b.normal[1] - a.normal[1] * b.normal[0]
  );
  const offset: Triple = [
    b.point[0] - a.point[0],
    b.point[1] - a.point[1],
    b.point[2] - a.point[2]
  ];
  return (
    cross <= ANGLE_TOLERANCE &&
    dot(a.normal, b.normal) > 0 &&
    Math.abs(dot(offset, a.normal)) <= tolerance &&
    Math.abs(dot(offset, b.normal)) <= tolerance
  );
}

/**
 * Whether two opened faces share an edge the rim would have to turn.
 *
 * An edge between two opened faces of one plane is a seam inside a single
 * flat opening (an imprint, or a face a boolean left split): the rim never
 * meets it, and such a body shells like the one without the seam. Only an
 * edge between openings in different planes, or with a curved one, counts.
 */
function openingsShareAnEdge(
  kernel: ShellCauseKernel,
  openingFaces: readonly number[],
  tolerance: number
): boolean {
  const owners = new Map<number, number[]>();
  for (const face of openingFaces) {
    for (const edge of new Set(kernel.getFaceEdges(face))) {
      const others = owners.get(edge);
      if (!others) {
        owners.set(edge, [face]);
        continue;
      }
      if (others.some((other) => !coplanar(kernel, other, face, tolerance))) {
        return true;
      }
      others.push(face);
    }
  }
  return false;
}

/** A kept round that runs tangent into an opened plane. */
interface RoundAtOpening {
  readonly radius: number;
  /** Its centre lies under the opened plane: a fillet, not the foot of a boss. */
  readonly outside: boolean;
}

/**
 * The round a kept face makes with the plane of an opened face it is tangent
 * to, or null when it is not one: a cylinder whose axis lies parallel to the
 * plane one radius off it (a fillet along a straight edge), or a torus whose
 * centre lies one tube radius off it (a fillet along a round one).
 *
 * The pin reports no axis for a torus, so its tangency is read where the two
 * faces meet: a torus point has the axis for its normal exactly when it
 * is √(R² + r²) from the centre.
 */
function roundOnPlane(
  kernel: ShellCauseKernel,
  face: number,
  opening: number,
  plane: { readonly normal: Triple; readonly point: Triple }
): RoundAtOpening | null {
  let centre: Triple;
  let radius: number;
  const cylinder = cylinderOf(kernel, face);
  if (cylinder) {
    if (Math.abs(dot(plane.normal, cylinder.axis)) > ANGLE_TOLERANCE)
      return null;
    centre = cylinder.origin;
    radius = cylinder.radius;
  } else {
    if (kernel.getSurfaceType(face) !== 'torus') return null;
    const record = surfaceRecord(kernel, face);
    const at = triple(record?.['center']);
    const ring = record?.['majorRadius'];
    const tube = record?.['minorRadius'];
    if (!at || typeof ring !== 'number' || typeof tube !== 'number')
      return null;
    if (!(ring > 0) || !(tube > 0)) return null;
    const own = new Set(kernel.getFaceVertices(face));
    const shared = Array.from(kernel.getFaceVertices(opening)).filter(
      (vertex) => own.has(vertex)
    );
    const reach = Math.hypot(ring, tube);
    const tangent = shared.every((vertex) => {
      const position = kernel.getVertexPosition(vertex);
      const distance = Math.hypot(
        position[0]! - at[0],
        position[1]! - at[1],
        position[2]! - at[2]
      );
      return Math.abs(distance - reach) <= ANGLE_TOLERANCE * Math.max(1, reach);
    });
    if (shared.length === 0 || !tangent) return null;
    centre = at;
    radius = tube;
  }
  const height = dot(
    [
      centre[0] - plane.point[0],
      centre[1] - plane.point[1],
      centre[2] - plane.point[2]
    ],
    plane.normal
  );
  return Math.abs(Math.abs(height) - radius) <=
    ANGLE_TOLERANCE * Math.max(1, radius)
    ? { radius, outside: height < 0 }
    : null;
}

/**
 * Every kept round that runs tangent into an opened plane along an edge they
 * share (#1630).
 */
function roundsAtOpening(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[]
): RoundAtOpening[] {
  const opened = new Set(openingFaces);
  const rounds: RoundAtOpening[] = [];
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
      const round = roundOnPlane(kernel, face, opening, plane);
      if (round) rounds.push(round);
    }
  }
  return rounds;
}

/**
 * Whether a fillet that runs into an opened face is rounder than the wall is
 * thick, by more than `tolerance`. The kernel then takes the wall straight
 * up through the fillet: beside an R2 fillet a 0.5 mm wall ends 0.68 mm short
 * of the opened face, on a knife edge, with 0.92 mm² of its section missing.
 * From the fillet's radius up, every wall has its asked thickness.
 */
export function wallThinnedByRound(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[],
  thickness: number,
  tolerance: number
): boolean {
  return roundsAtOpening(kernel, solid, openingFaces).some(
    (round) => round.outside && round.radius > thickness + tolerance
  );
}

/** A round section of the body, and the point of its axis level with it. */
interface RoundSection {
  readonly radius: number;
  readonly axisPoint: Triple;
}

/**
 * The narrowest of the kept cylinders the wall reaches the axis of: round
 * sections with material on their axis and a radius no larger than the
 * wall. Null when there is none.
 */
function closedSection(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[],
  thickness: number,
  tolerance: number
): RoundSection | null {
  const opened = new Set(openingFaces);
  let smallest: RoundSection | null = null;
  for (const face of kernel.getSolidFaces(solid)) {
    if (opened.has(face)) continue;
    const cylinder = cylinderOf(kernel, face);
    if (!cylinder || cylinder.radius > thickness + tolerance) continue;
    if (smallest !== null && cylinder.radius >= smallest.radius) continue;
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
    const axisPoint: Triple = [
      cylinder.origin[0] + along * cylinder.axis[0],
      cylinder.origin[1] + along * cylinder.axis[1],
      cylinder.origin[2] + along * cylinder.axis[2]
    ];
    let where: string;
    try {
      where = kernel.classifyPoint(
        solid,
        axisPoint[0],
        axisPoint[1],
        axisPoint[2],
        tolerance
      );
    } catch {
      continue;
    }
    if (where === 'inside') smallest = { radius: cylinder.radius, axisPoint };
  }
  return smallest;
}

/**
 * The cause of a refused shell, or null when none can be proved.
 *
 * `rim` says what refused it: `no-flat-rim`, the kernel's one refusal for
 * adjacent openings and a tangent fillet; `thinned-by-round`, the adapter's
 * own for {@link wallThinnedByRound}; or null, which reads neither cause into
 * it. `trial` ({@link ShellTrial}) is asked at most once: for half the wall
 * where openings share an edge, for a wall as thick as the fillet where one
 * runs into the opening, or where a round section the wall closes could
 * explain the refusal. A null `trial` proves none of these.
 *
 * The trial wall stands just under the section's radius. Where it builds
 * and the section's axis lies in its cavity, the cavity runs through the
 * section as a bore a thousandth of the radius wide, which the refused wall
 * closes: that is the cause. Where it builds and the axis is still in
 * material, the cavity never came near the section (a blind pocket opened
 * from the far end), and the trial shows only that this wall builds.
 */
export function shellRefusalCause(
  kernel: ShellCauseKernel,
  solid: number,
  openingFaces: readonly number[],
  thickness: number,
  tolerance: number,
  rim: 'no-flat-rim' | 'thinned-by-round' | null,
  trial: ShellTrial | null
): ShellRefusalCause | null {
  try {
    if (
      rim === 'no-flat-rim' &&
      openingsShareAnEdge(kernel, openingFaces, tolerance)
    ) {
      const half = thickness / 2;
      return half > tolerance && trial?.(half, [0, 0, 0])
        ? { reason: 'thinner_wall_builds', builds: half }
        : { reason: 'adjacent_openings' };
    }
    const rounds =
      rim === null ? [] : roundsAtOpening(kernel, solid, openingFaces);
    if (rounds.length > 0) {
      const radius = Math.max(...rounds.map((round) => round.radius));
      const builds =
        rounds.every((round) => round.outside) &&
        Math.abs(radius - thickness) > tolerance &&
        trial?.(radius, [0, 0, 0]);
      if (!builds) return { reason: 'rounded_face_at_opening' };
      return radius > thickness
        ? { reason: 'rounded_face_at_opening', builds: radius }
        : { reason: 'thinner_wall_builds', builds: radius };
    }
    if (!trial) return null;
    const section = closedSection(
      kernel,
      solid,
      openingFaces,
      thickness,
      tolerance
    );
    if (section === null) return null;
    const wall = section.radius * PROBE_RATIO;
    if (!(wall > tolerance) || !(wall < thickness)) return null;
    const built = trial(wall, section.axisPoint);
    if (!built) return null;
    return built.probeInCavity
      ? { reason: 'wall_closes_round_section', limit: section.radius }
      : { reason: 'thinner_wall_builds', builds: wall };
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
