/**
 * Read-only B-rep inspection helpers over live Remus handles: analytic
 * surface records, published edge curves, blend-face detection, and the
 * simple-cylinder reader. These functions inspect kernel state but never
 * create or mutate shapes, and they hold no document or adapter state.
 */
import type { RemusKernel } from './remus-runtime';
import { canonicalDirection } from './topology-fingerprint';
import { surfaceTypeOf, syncReadMemoFor } from './exact-sync-memo';
import type { Vec3 } from '@openzcad/geometry';
import {
  MAX_PUBLISHED_BSPLINE_CONTROL_POINTS,
  type EdgeCurve
} from '@openzcad/shared';
import {
  ANALYTIC_MATCH_EPSILON,
  GEOMETRY_EPSILON,
  add,
  cross,
  dot,
  finiteVec3,
  length,
  normalized,
  positiveFinite,
  scale,
  subtract
} from './exact-math';

/** Relative bar for proving a plane runs tangent to a cylindrical band. */
export const BLEND_TANGENCY_TOLERANCE = 1e-6;

export const PERIODIC_SURFACE_TYPES = new Set(['cylinder', 'cone', 'sphere', 'torus']);


export interface AnalyticCylinder {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  axialMin: number;
  axialMax: number;
}

export function analyticSurfaceRecord(
  kernel: RemusKernel,
  face: number
): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(kernel.getAnalyticSurfaceParams(face));
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Exact analytic cylinder data shared by solid and blend-band queries. */
function cylinderSurface(
  record: Record<string, unknown> | null
): Pick<AnalyticCylinder, 'origin' | 'axis' | 'radius'> | null {
  const origin = finiteVec3(record?.origin);
  const rawAxis = finiteVec3(record?.axis);
  const axis = rawAxis ? normalized(rawAxis) : null;
  const radius = positiveFinite(record?.radius);
  return origin && axis && radius !== null ? { origin, axis, radius } : null;
}

/**
 * Rounding a placement coordinate may carry, relative to its magnitude: a few
 * thousand ulps, far above double rounding and far below any modelled offset.
 */
const PLACEMENT_RELATIVE_EPSILON = 1e-12;

/**
 * How far two records of one surface may disagree: `ANALYTIC_MATCH_EPSILON`
 * of the surface's own size (its radii), plus the rounding its placement
 * carries. Deliberately NOT relative to the placement alone: a part modelled
 * far from the origin would otherwise grow a tolerance of whole millimetres
 * and take two different cylinders for one.
 */
function matchTolerance(
  sizes: readonly number[],
  placements: readonly Vec3[]
): number {
  const size = Math.max(1, ...sizes.map(Math.abs));
  const placement = Math.max(
    0,
    ...placements.flatMap((point) => [
      Math.abs(point.x),
      Math.abs(point.y),
      Math.abs(point.z)
    ])
  );
  return (
    size * ANALYTIC_MATCH_EPSILON + placement * PLACEMENT_RELATIVE_EPSILON
  );
}

function samePoint(a: Vec3, b: Vec3, tolerance: number): boolean {
  return length(subtract(a, b)) <= tolerance;
}

/** Unit directions on one line, either way round. */
function parallel(a: Vec3, b: Vec3): boolean {
  return 1 - Math.abs(dot(a, b)) <= ANALYTIC_MATCH_EPSILON;
}

/**
 * Whether two analytic records describe one and the same surface. Each copy
 * of a split surface can carry its own placement — a STEP file gives each half
 * cylinder its own axis origin — so a cylinder is compared by its axis *line*,
 * not by the point the record happens to name on it.
 *
 * A torus record publishes no axis, so its centre and radii are necessary but
 * not sufficient; `brepEdgeDisplayRole` asks the kernel's G1 verdict for it.
 */
function sameRecordedSurface(
  type: string,
  first: Record<string, unknown> | null,
  second: Record<string, unknown> | null
): boolean {
  if (type === 'cylinder') {
    const a = cylinderSurface(first);
    const b = cylinderSurface(second);
    if (!a || !b) return false;
    const tolerance = matchTolerance([a.radius, b.radius], [a.origin, b.origin]);
    const offset = subtract(b.origin, a.origin);
    const offAxis = length(
      subtract(offset, scale(a.axis, dot(offset, a.axis)))
    );
    return (
      parallel(a.axis, b.axis) &&
      offAxis <= tolerance &&
      Math.abs(a.radius - b.radius) <= tolerance
    );
  }
  if (type === 'cone') {
    const apexes = [finiteVec3(first?.apex), finiteVec3(second?.apex)];
    const rawAxes = [finiteVec3(first?.axis), finiteVec3(second?.axis)];
    const axes = rawAxes.map((axis) => (axis ? normalized(axis) : null));
    const angles = [first?.halfAngle, second?.halfAngle];
    if (
      !apexes[0] ||
      !apexes[1] ||
      !axes[0] ||
      !axes[1] ||
      typeof angles[0] !== 'number' ||
      typeof angles[1] !== 'number'
    ) {
      return false;
    }
    const tolerance = matchTolerance([], [apexes[0], apexes[1]]);
    // Same direction, not merely parallel: the opposite nappe shares the apex.
    return (
      dot(axes[0], axes[1]) >= 1 - ANALYTIC_MATCH_EPSILON &&
      samePoint(apexes[0], apexes[1], tolerance) &&
      Math.abs(angles[0] - angles[1]) <= ANALYTIC_MATCH_EPSILON
    );
  }
  if (type === 'sphere' || type === 'torus') {
    const centers = [finiteVec3(first?.center), finiteVec3(second?.center)];
    const radiusKeys =
      type === 'sphere' ? ['radius'] : ['majorRadius', 'minorRadius'];
    const radii = radiusKeys.map((key) => [first?.[key], second?.[key]]);
    if (
      !centers[0] ||
      !centers[1] ||
      radii.some(([a, b]) => typeof a !== 'number' || typeof b !== 'number')
    ) {
      return false;
    }
    const numbers = radii.flat() as number[];
    const tolerance = matchTolerance(numbers, [centers[0], centers[1]]);
    return (
      samePoint(centers[0], centers[1], tolerance) &&
      radii.every(
        ([a, b]) => Math.abs((a as number) - (b as number)) <= tolerance
      )
    );
  }
  return false;
}

/**
 * True when `faces` are two different faces lying on one round surface, so
 * the edge they share is only where that surface was cut in two.
 *
 * Remus builds a sphere from two hemispheres, and many STEP exporters write
 * every cylinder, cone and torus as two half faces, each on its own copy of
 * the same surface. The edge between two such faces is not a corner of the
 * part: drawn, it is the line down the side of an imported pipe and along its
 * bore, and the place a click on the pipe's saddle stopped short.
 */
export function sameRoundSurface(
  kernel: RemusKernel,
  faces: number[]
): boolean {
  if (faces.length !== 2 || faces[0] === faces[1]) {
    return false;
  }
  const type = surfaceTypeOf(kernel, faces[0]!);
  if (
    !PERIODIC_SURFACE_TYPES.has(type) ||
    surfaceTypeOf(kernel, faces[1]!) !== type
  ) {
    return false;
  }
  return sameRecordedSurface(
    type,
    analyticSurfaceRecord(kernel, faces[0]!),
    analyticSurfaceRecord(kernel, faces[1]!)
  );
}

/**
 * Bar for accepting a candidate circle as the edge's own geometry, as a
 * fraction of how far the edge itself reaches.
 *
 * The sampled polyline is taken off the exact curve, so a true circle's
 * residue is a few multiples of double-precision rounding and anything that
 * clears this bar is a fit rather than a near miss.
 */
export const EDGE_CIRCLE_MISFIT_TOLERANCE = 1e-6;

/**
 * How badly a candidate circle misses the edge's own sampled polyline: the
 * larger of the radial and the out-of-plane error over every sample, divided by
 * the extent of the polyline.
 *
 * Divided by the EDGE's size, never the circle's, and that is the whole point.
 * Scaling the residue by the candidate radius hands a wrong answer a tolerance
 * budget proportional to how wrong it is: the kernel's elliptical misreading is
 * a radius of 7.5e11 for a curve six units across, so against its own radius a
 * miss of several whole units scores about 4e-12 and sails through. Against the
 * edge's own six units the same miss scores 1 and is thrown out. Every
 * mismeasurement worth catching is one where the two scales disagree, which is
 * exactly the case a self-relative test cannot see.
 *
 * This is the only thing standing between a wrong analytic radius and the
 * published payload, so it fails closed: fewer than two samples, or samples
 * with no extent, is unverifiable rather than acceptable and returns infinity.
 * Exported because no fixture in the corpus is an ellipse or a spline, so
 * nothing in CI otherwise exercises the rejection path this exists for.
 */
export function edgeCircleMisfit(
  circle: { center: Vec3; axis: Vec3; radius: number },
  points: readonly number[]
): number {
  const { center, axis, radius } = circle;
  if (!Number.isFinite(radius) || radius <= GEOMETRY_EPSILON) {
    return Number.POSITIVE_INFINITY;
  }
  const samples: Vec3[] = [];
  for (let offset = 0; offset + 2 < points.length; offset += 3) {
    samples.push({
      x: points[offset] ?? 0,
      y: points[offset + 1] ?? 0,
      z: points[offset + 2] ?? 0
    });
  }
  const first = samples[0];
  if (samples.length < 2 || !first) {
    return Number.POSITIVE_INFINITY;
  }
  const extent = samples.reduce(
    (widest, sample) => Math.max(widest, length(subtract(sample, first))),
    0
  );
  if (extent <= GEOMETRY_EPSILON) {
    return Number.POSITIVE_INFINITY;
  }
  let worst = 0;
  for (const sample of samples) {
    const toSample = subtract(sample, center);
    const axial = dot(toSample, axis);
    const radial = length(subtract(toSample, scale(axis, axial)));
    worst = Math.max(
      worst,
      Math.abs(radial - radius) / extent,
      Math.abs(axial) / extent
    );
  }
  return worst;
}

/**
 * Read the circle a circular edge lies on, or `undefined` when it cannot be
 * proven.
 *
 * Curvature rather than the curve's parameters, deliberately. The obvious
 * source — `getEdgeCurveParameters` plus `evaluateEdgeCurve` across that range
 * — reports the UNDERLYING curve's domain rather than the edge's trim of it, so
 * a quarter fillet arc reads as a full turn. Curvature is constant along a
 * circle, so an untrimmed parameter cannot contaminate it: the radius is right
 * whichever point on the circle is asked, and so is the centre, because every
 * point of the underlying circle is the same distance from it.
 *
 * The caller has already gated on the kernel calling this edge a CIRCLE. That
 * gate matters — the same curvature call is silently wrong for ellipses by
 * about 1e12 — but it is not trusted on its own: the candidate is accepted only
 * once it has been checked against the edge's own sampled polyline, which no
 * mismeasured radius can fit.
 */
export function brepEdgeCircle(
  kernel: RemusKernel,
  edge: number,
  points: readonly number[]
): { center: Vec3; axis: Vec3; radius: number } | undefined {
  let curvature: number[];
  let position: number[];
  try {
    // Any parameter on the underlying circle gives the same circle. The domain
    // start is simply one the kernel is certain to accept; nothing about the
    // range itself is used, and nothing about it is published.
    const parameter = kernel.getEdgeCurveParameters(edge)[0] ?? 0;
    curvature = Array.from(kernel.measureCurvatureAtEdge(edge, parameter));
    position = Array.from(kernel.evaluateEdgeCurve(edge, parameter));
  } catch {
    // Matching `analyticSurfaceRecord`: an invalid handle throws out of the
    // WASM boundary, and an edge the kernel will not describe is an edge with
    // no published curve rather than a failed rebuild.
    return undefined;
  }
  const curvatureValue = positiveFinite(curvature[0]);
  const measuredTangent = finiteVec3(curvature.slice(1, 4));
  // Points at the centre of curvature, which is what turns a point on the
  // circle into the circle's centre.
  const measuredInward = finiteVec3(curvature.slice(4, 7));
  const anchor = finiteVec3(position.slice(0, 3));
  if (
    curvatureValue === null ||
    !measuredTangent ||
    !measuredInward ||
    !anchor
  ) {
    return undefined;
  }
  const tangent = normalized(measuredTangent);
  const inward = normalized(measuredInward);
  if (!tangent || !inward) {
    return undefined;
  }
  const axis = normalized(cross(tangent, inward));
  if (!axis) {
    return undefined;
  }
  const radius = 1 / curvatureValue;
  const circle = {
    center: add(anchor, scale(inward, radius)),
    // The Frenet frame's sign follows the parameterization phase, which is not
    // stable across rebuilds; the published axis is the plane's unoriented
    // normal, so it is canonicalized like every other direction in a payload.
    axis: canonicalDirection(axis),
    radius
  };
  return edgeCircleMisfit(circle, points) <= EDGE_CIRCLE_MISFIT_TOLERANCE
    ? circle
    : undefined;
}

/** Largest relative misfit at which an edge's samples lie on its ellipse. */
const EDGE_ELLIPSE_MISFIT_TOLERANCE = 1e-6;

/**
 * I01: the ellipse an `ELLIPSE` edge lies on, by its principal axes, or
 * `undefined` when it cannot be proven.
 *
 * Read from the underlying curve's own points rather than its curvature
 * (which is wrong for ellipses, see `brepEdgeCurve`): the curve at 0 and π/2
 * gives two conjugate semi-diameters about the centre midway between 0 and
 * π, whatever axis the kernel started its parameter on, and their principal
 * axes come in closed form. The result is accepted only once the edge's own
 * samples lie on it.
 */
export function brepEdgeEllipse(
  kernel: RemusKernel,
  edge: number,
  points: readonly number[]
): NonNullable<EdgeCurve['ellipse']> | undefined {
  let at: Vec3[];
  try {
    at = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((t) => {
      const [x, y, z] = kernel.evaluateEdgeCurve(edge, t);
      return { x: x!, y: y!, z: z! };
    });
  } catch {
    return undefined;
  }
  if (!at.every((p) => [p.x, p.y, p.z].every(Number.isFinite))) {
    return undefined;
  }
  const center = scale(add(at[0]!, at[2]!), 0.5);
  const a = subtract(at[0]!, center);
  const b = subtract(at[1]!, center);
  const aa = dot(a, a);
  const bb = dot(b, b);
  const t0 = 0.5 * Math.atan2(2 * dot(a, b), aa - bb);
  const p = add(scale(a, Math.cos(t0)), scale(b, Math.sin(t0)));
  const q = add(scale(a, -Math.sin(t0)), scale(b, Math.cos(t0)));
  const [major, minor] = length(p) >= length(q) ? [p, q] : [q, p];
  const majorRadius = length(major);
  const minorRadius = length(minor);
  if (!(minorRadius > GEOMETRY_EPSILON) || !(majorRadius > 0)) {
    return undefined;
  }
  const majorAxis = scale(major, 1 / majorRadius);
  const minorAxis = scale(minor, 1 / minorRadius);
  const normal = cross(majorAxis, minorAxis);
  const samples: Vec3[] = [];
  for (let index = 0; index + 2 < points.length; index += 3) {
    samples.push({ x: points[index]!, y: points[index + 1]!, z: points[index + 2]! });
  }
  if (samples.length < 2) return undefined;
  for (const sample of [...samples, at[3]!]) {
    const offset = subtract(sample, center);
    const u = dot(offset, majorAxis) / majorRadius;
    const v = dot(offset, minorAxis) / minorRadius;
    if (
      Math.abs(Math.hypot(u, v) - 1) > EDGE_ELLIPSE_MISFIT_TOLERANCE ||
      Math.abs(dot(offset, normal)) > EDGE_ELLIPSE_MISFIT_TOLERANCE * majorRadius
    ) {
      return undefined;
    }
  }
  return {
    center,
    majorAxis: canonicalDirection(majorAxis),
    minorAxis: canonicalDirection(minorAxis),
    majorRadius,
    minorRadius
  };
}

/**
 * I01: the exact NURBS of a `BSPLINE_CURVE` edge and the span the edge
 * covers, or `undefined` when the kernel will not describe it or it has more
 * than {@link MAX_PUBLISHED_BSPLINE_CONTROL_POINTS} control points.
 */
export function brepEdgeBSpline(
  kernel: RemusKernel,
  edge: number
): NonNullable<EdgeCurve['bspline']> | undefined {
  let record: unknown;
  let span: number[];
  try {
    const raw: unknown = kernel.getEdgeNurbsData(edge);
    record = typeof raw === 'string' ? JSON.parse(raw) : raw;
    span = Array.from(kernel.getEdgeParamSpan(edge));
  } catch {
    return undefined;
  }
  if (typeof record !== 'object' || record === null) return undefined;
  const { degree, knots, controlPoints, weights } = record as Record<
    string,
    unknown
  >;
  const numbers = (value: unknown): value is number[] =>
    Array.isArray(value) && value.every((item) => Number.isFinite(item));
  if (
    !Number.isInteger(degree) ||
    !numbers(knots) ||
    !numbers(controlPoints) ||
    controlPoints.length % 3 !== 0 ||
    controlPoints.length / 3 > MAX_PUBLISHED_BSPLINE_CONTROL_POINTS ||
    knots.length !== controlPoints.length / 3 + (degree as number) + 1 ||
    (weights !== undefined &&
      (!numbers(weights) || weights.length !== controlPoints.length / 3)) ||
    span.length !== 2 ||
    !span.every(Number.isFinite)
  ) {
    return undefined;
  }
  const rational =
    weights !== undefined && (weights).some((w) => w !== 1);
  return {
    degree: degree as number,
    knots,
    controlPoints,
    ...(rational ? { weights: weights } : {}),
    span: [span[0]!, span[1]!]
  };
}

/**
 * Describe the exact curve under an edge: always its type, plus analytic data
 * for circles.
 *
 * Circles only because they are what the viewport needs and what the kernel
 * can be held to. The type alone is still worth publishing for the rest — it
 * is how a consumer tells a straight edge from a curved one without measuring
 * chords.
 *
 * Exported for the same reason `edgeCircleMisfit` is: no document primitive
 * produces an elliptical edge, so the only way to hold the CIRCLE gate against
 * a real ellipse is to build one on a bare kernel and hand it to this.
 */
export function brepEdgeCurve(
  kernel: RemusKernel,
  edge: number,
  points: readonly number[]
): EdgeCurve | undefined {
  let type: string;
  try {
    type = kernel.getEdgeCurveType(edge);
  } catch {
    return undefined;
  }
  if (typeof type !== 'string' || type.length === 0) {
    return undefined;
  }
  if (type === 'ELLIPSE') {
    const ellipse = brepEdgeEllipse(kernel, edge, points);
    return ellipse ? { type, ellipse } : { type };
  }
  if (type === 'BSPLINE_CURVE') {
    const bspline = brepEdgeBSpline(kernel, edge);
    return bspline ? { type, bspline } : { type };
  }
  if (type !== 'CIRCLE') {
    return { type };
  }
  const circle = brepEdgeCircle(kernel, edge, points);
  // A circle that could not be proven still publishes its type. The field
  // narrows; it never lies.
  return circle ? { type, circle } : { type };
}

/**
 * Translate the kernel's edge-to-face map into the face hashes the topology
 * payload publishes, sorted ascending.
 *
 * Sorted because `edgeToFaceMap`'s order is kernel-determined: the parity
 * corpus digests hashes only after sorting, so an unsorted array would pass
 * every existing test while making rebuild output non-reproducible.
 *
 * Multiplicity is preserved — a seam edge lists its one face twice. Returns
 * `undefined` rather than an empty array when the kernel reports no owners, so
 * the field is simply absent instead of asserting an edge bounds nothing.
 */
export function brepAdjacentFaceHashes(
  edge: number,
  edgeToFaces: Record<string, number[]>,
  faceHashByHandle: ReadonlyMap<number, number>
): number[] | undefined {
  const owners = edgeToFaces[String(edge)];
  if (!Array.isArray(owners) || owners.length === 0) {
    return undefined;
  }
  const hashes = owners.map((handle) => {
    const hash = faceHashByHandle.get(handle);
    if (hash === undefined) {
      // Guarded like the face/tessellation coupling above: an owner outside
      // this solid's own face set means the two kernel calls disagree about
      // what the solid contains, and publishing a partial array would hide it.
      throw new Error(
        `Edge ${edge} names face handle ${handle}, which is not among this solid's faces.`
      );
    }
    return hash;
  });
  return hashes.sort((left, right) => left - right);
}

/**
 * The two vertices an edge runs between, renumbered into the body-scoped ids
 * `EdgeTopology.vertexIds` publishes.
 *
 * Read straight from the kernel rather than derived from positions. Quantizing
 * endpoints at the ADR-011 quantum was measured against these handles and does
 * not work — `test/vertex-identity.test.ts` carries the numbers, the decisive
 * one being that a closed edge's display polyline begins a quarter turn away
 * from its own vertex.
 *
 * NOT sorted, unlike the face hashes above. The order is the edge's own
 * start-then-end, which is the direction `points` is sampled in and is
 * reproducible for that reason; sorting would discard which end is which. A
 * closed edge names one vertex twice and keeps both entries.
 */
export function brepVertexIds(
  edge: number,
  handles: Uint32Array,
  vertexIdByHandle: ReadonlyMap<number, number>
): [number, number] | undefined {
  if (handles.length !== 2) {
    return undefined;
  }
  const ids = Array.from(handles, (handle) => {
    const id = vertexIdByHandle.get(handle);
    if (id === undefined) {
      // Same guard as the face owners above: a vertex outside this solid's own
      // vertex set means two kernel calls disagree about what the solid
      // contains, and publishing a half-resolved pair would hide it.
      throw new Error(
        `Edge ${edge} names vertex handle ${handle}, which is not among this solid's vertices.`
      );
    }
    return id;
  });
  return [ids[0]!, ids[1]!];
}

/** Read continuity once per solid; an unavailable verdict keeps edges selectable. */
export function brepSmoothEdges(
  kernel: RemusKernel,
  solid: number
): ReadonlySet<number> | undefined {
  try {
    return new Set(kernel.getSolidSmoothEdges(solid));
  } catch {
    return undefined;
  }
}

/**
 * A periodic face references its UV-closing seam twice. A round surface can
 * also be held as two faces on one surface — Remus's sphere is two
 * hemispheres, and STEP exporters commonly write cylinders, cones and tori as
 * two halves — and the edge between those halves is a seam too (see
 * `sameRoundSurface`). None of these is a physical feature edge.
 * Spline self-seams require RemusKernel.getSolidSmoothEdges's G1 verdict:
 * smooth self-owned edges are seams; creases and unavailable verdicts stay
 * features. Spline closure flags alone cannot rule out a real crease. A
 * split cylinder or cone is refused by a measured crease, and a torus split,
 * whose record names no axis, needs an affirmative verdict.
 */
export function brepEdgeDisplayRole(
  kernel: RemusKernel,
  edge: number,
  edgeToFaces: Record<string, number[]>,
  isSmooth?: boolean
): 'feature' | 'seam' {
  const owners = edgeToFaces[String(edge)];
  if (!Array.isArray(owners) || owners.length < 2) {
    return 'feature';
  }
  const uniqueOwners = [...new Set(owners)];
  if (uniqueOwners.length === 1) {
    const surfaceType = surfaceTypeOf(kernel, uniqueOwners[0]!);
    if (
      PERIODIC_SURFACE_TYPES.has(surfaceType) ||
      ((surfaceType === 'bspline' || surfaceType === 'nurbs') && isSmooth === true)
    ) {
      return 'seam';
    }
  }
  if (!sameRoundSurface(kernel, uniqueOwners)) {
    return 'feature';
  }
  // Two faces of one surface meet smoothly by construction, so a crease the
  // kernel measured means the records only look alike: keep it drawn. The
  // sphere rule predates this and is kept as it was.
  const surfaceType = surfaceTypeOf(kernel, uniqueOwners[0]!);
  if (surfaceType === 'sphere') return 'seam';
  if (surfaceType === 'torus') return isSmooth === true ? 'seam' : 'feature';
  return isSmooth === false ? 'feature' : 'seam';
}

/**
 * Read a simple analytic cylinder (one cylindrical wall and two planar caps).
 * More complex solids deliberately fall through to Remus's general boolean.
 */
export function readAnalyticCylinder(
  kernel: RemusKernel,
  solid: number
): AnalyticCylinder | null {
  const faces = kernel.getSolidFaces(solid);
  const cylinderFaces = faces.filter(
    (face) => surfaceTypeOf(kernel, face) === 'cylinder'
  );
  if (
    faces.length !== 3 ||
    cylinderFaces.length !== 1 ||
    faces.filter((face) => surfaceTypeOf(kernel, face) === 'plane').length !== 2
  ) {
    return null;
  }

  const face = cylinderFaces[0]!;
  const record = analyticSurfaceRecord(kernel, face);
  if (!record) return null;
  const cylinder = cylinderSurface(record);
  const domain = kernel.getSurfaceDomain(face);
  if (
    !cylinder ||
    domain.length !== 4 ||
    !domain.every(Number.isFinite)
  ) {
    return null;
  }

  return {
    ...cylinder,
    axialMin: Math.min(domain[2]!, domain[3]!),
    axialMax: Math.max(domain[2]!, domain[3]!)
  };
}

/**
 * True when `face` is a rolling-ball blend band rather than a modelled wall.
 *
 * Surface type alone used to answer this: every fillet Remus produced was
 * fitted as a `bspline`, so a free-form face WAS a blend. The kernel now
 * returns an exact `cylinder` for a fillet along a straight edge between two
 * planes, which makes a blend band and a drilled bore wall the same surface
 * type. They are still distinguishable by tangency, which is what a blend
 * IS: a band runs tangent into the face it meets along their shared edge,
 * where a bore wall meets its caps at a right angle. So a cylinder counts as
 * a blend only when some adjacent planar face is parallel to its axis and
 * stands exactly one radius off it.
 */
export function isBlendFace(
  kernel: RemusKernel,
  solid: number,
  face: number
): boolean {
  const surfaceType = surfaceTypeOf(kernel, face);
  if (surfaceType === 'bspline') {
    return true;
  }
  if (surfaceType === 'torus') {
    return true;
  }
  if (surfaceType !== 'cylinder') {
    return false;
  }
  return tangentPlanarNeighbours(kernel, solid, face).length > 0;
}

/**
 * The planar faces a cylindrical `face` runs tangent into, in kernel handle
 * order. This is the witness {@link isBlendFace} answers with for a cylinder:
 * a plane parallel to the band's axis, standing exactly one radius off it,
 * sharing an edge with the band. A rolling-ball band between two walls proves
 * two of them; a bore wall meeting its caps at a right angle proves none.
 */
export function tangentPlanarNeighbours(
  kernel: RemusKernel,
  solid: number,
  face: number
): number[] {
  if (surfaceTypeOf(kernel, face) !== 'cylinder') {
    return [];
  }
  const cylinder = cylinderSurface(analyticSurfaceRecord(kernel, face));
  if (!cylinder) {
    return [];
  }
  const { origin, axis, radius } = cylinder;
  const bandEdges = new Set(kernel.getFaceEdges(face));
  const tolerance = Math.max(
    BLEND_TANGENCY_TOLERANCE * radius,
    GEOMETRY_EPSILON
  );
  const tangent: number[] = [];
  // A cylindrical band has only a few incident faces. During a sync the
  // shared incidence map avoids reading every unrelated planar boundary for
  // every cylinder; the original edge and tangency proofs remain below.
  const neighbours =
    syncReadMemoFor(kernel)?.facesAdjacentToEdges(solid, bandEdges) ??
    kernel.getSolidFaces(solid);
  for (const neighbour of neighbours) {
    if (
      neighbour === face ||
      surfaceTypeOf(kernel, neighbour) !== 'plane' ||
      !kernel.getFaceEdges(neighbour).some((edge) => bandEdges.has(edge))
    ) {
      continue;
    }
    const onPlane = faceVertexCentroid(kernel, neighbour);
    let normal: Vec3 | null;
    try {
      const raw = kernel.getFaceNormal(neighbour);
      normal = normalized({ x: raw[0]!, y: raw[1]!, z: raw[2]! });
    } catch {
      // NURBS-backed planes have no analytic normal; they cannot be proven
      // tangent, so they do not make their neighbour a blend.
      normal = null;
    }
    if (!onPlane || !normal) {
      continue;
    }
    if (Math.abs(dot(normal, axis)) > BLEND_TANGENCY_TOLERANCE) {
      continue;
    }
    if (
      Math.abs(Math.abs(dot(subtract(origin, onPlane), normal)) - radius) <=
      tolerance
    ) {
      tangent.push(neighbour);
    }
  }
  return tangent;
}

/**
 * How many faces of `solid` are rolling-ball blend bands.
 *
 * Counted rather than merely detected because the question a fillet has to
 * answer is whether the operation ADDED a band: a body can already carry
 * blends from an earlier feature, so "the result has a blend face" proves
 * nothing on its own.
 */
export function countBlendFaces(kernel: RemusKernel, solid: number): number {
  let count = 0;
  for (const face of kernel.getSolidFaces(solid)) {
    if (isBlendFace(kernel, solid, face)) {
      count += 1;
    }
  }
  return count;
}

/**
 * True when a selected edge touches a blend face of the target — either
 * bordering it directly or ending on one of its boundary vertices.
 */
export function selectionTouchesBlendFace(
  kernel: RemusKernel,
  solid: number,
  selectedEdges: number[],
  /** Narrows which blend-shaped faces count (see `priorBlendFaceTest`). */
  counts: (face: number) => boolean = () => true
): boolean {
  const blendVertices = new Set<number>();
  for (const face of kernel.getSolidFaces(solid)) {
    if (!isBlendFace(kernel, solid, face) || !counts(face)) {
      continue;
    }
    for (const edge of kernel.getFaceEdges(face)) {
      for (const vertex of kernel.getEdgeVertexHandles(edge)) {
        blendVertices.add(vertex);
      }
    }
  }
  if (blendVertices.size === 0) {
    return false;
  }
  return selectedEdges.some((edge) =>
    kernel.getEdgeVertexHandles(edge).some((vertex) =>
      blendVertices.has(vertex)
    )
  );
}

/**
 * The radii of the body's round blend faces (cylinders and tori), distinct
 * and largest first.
 *
 * A fillet whose tangent chain runs onto an earlier round can roll no larger
 * ball than that round's own, and the chain can reach a round several edges
 * away, so after a refusal these are the sizes worth asking the kernel
 * about: the plain ladder's halves and eighths step right past them.
 */
export function blendFaceRadii(
  kernel: RemusKernel,
  solid: number,
  counts: (face: number) => boolean = () => true
): number[] {
  const radii: number[] = [];
  for (const face of kernel.getSolidFaces(solid)) {
    const surfaceType = surfaceTypeOf(kernel, face);
    if (surfaceType !== 'cylinder' && surfaceType !== 'torus') {
      continue;
    }
    if (!isBlendFace(kernel, solid, face) || !counts(face)) {
      continue;
    }
    // Exact on analytic faces: a cylinder's radius, a torus's tube radius.
    const radius = kernel.getFaceMinRadius(face);
    if (
      Number.isFinite(radius) &&
      radius > GEOMETRY_EPSILON &&
      !radii.some((known) => Math.abs(known - radius) <= GEOMETRY_EPSILON)
    ) {
      radii.push(radius);
    }
  }
  return radii.sort((left, right) => right - left);
}

export function faceVertexCentroid(kernel: RemusKernel, face: number): Vec3 | null {
  const vertices = kernel.getFaceVertices(face);
  if (vertices.length === 0) {
    return null;
  }
  const centroid = { x: 0, y: 0, z: 0 };
  for (const vertex of vertices) {
    const position = kernel.getVertexPosition(vertex);
    centroid.x += position[0]!;
    centroid.y += position[1]!;
    centroid.z += position[2]!;
  }
  return {
    x: centroid.x / vertices.length,
    y: centroid.y / vertices.length,
    z: centroid.z / vertices.length
  };
}
