import type {
  DerivedBodyRepresentation,
  EdgeTopology,
  FaceTopology
} from '@openzcad/shared';
import type { PlaneBasis, Vec3 } from './index';
import {
  projectAnalyticEdgeToSketch,
  projectPointToSketch,
  projectableCurveFromTopology,
  type ProjectableEdgeCurve,
  type SketchProjectionGeometry
} from './sketch-projection';

/**
 * I01 (schema v169): the outline (silhouette) of a curved face seen along
 * the sketch normal, as sketch objects.
 *
 * Pure and kernel-free like edge projection, so the browser (from published
 * topology) and the exact build (from kernel handles) trace the same outline
 * from the same face. Every outline is exact:
 *
 * - A cylinder seen from the side: its two generator lines at ±r from the
 *   axis, across the face's height. Seen along its axis: its circle (or arc,
 *   for a partial cylinder), not lines.
 * - A cone seen from the side: its two tangent generator lines. A cone seen
 *   along a direction inside its half-angle has no outline lines and is
 *   refused by name (its rims are the outline: project those edges).
 * - A sphere: the circle of radius r about its centre, clipped to the face
 *   when the face is bounded by circles on the sphere (an arc or two arcs).
 *
 * A face is read only when the outline can be clipped to it exactly: a
 * cylinder or cone bounded by its own rims and straight sides, a sphere by
 * circles on itself. Seams (including the join between two patches of one
 * sphere) do not bound an outline. Any other boundary, and any other surface
 * (torus, B-spline), is refused by name.
 */

export type SilhouetteSurface =
  | { kind: 'cylinder'; origin: Vec3; axis: Vec3; radius: number }
  | {
      kind: 'cone';
      apex: Vec3;
      axis: Vec3;
      /**
       * As Remus publishes it, in radians: from the radial plane to the
       * generator, the complement of the angle to the axis.
       */
      halfAngle: number;
    }
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'unsupported'; surfaceType: string };

export interface SilhouetteFace {
  surface: SilhouetteSurface;
  /** The face's boundary edges, leaving out seams inside the traced region. */
  boundary: readonly ProjectableEdgeCurve[];
  /**
   * Points on the face (its mesh triangles' centroids): which side of a
   * sphere's boundary circle the face lies on. Only spheres read them.
   */
  interior: readonly Vec3[];
  /**
   * The face's exact area, which tells a sphere cap from its complement
   * exactly; the mesh decides only a hemisphere, whose two caps are equal.
   */
  area?: number;
}

export interface SilhouettePart {
  /** Which outline piece: see `SketchSilhouetteProjectionSource`. */
  part: number;
  data: SketchProjectionGeometry;
}

export type SilhouetteOutcome =
  | { status: 'projected'; parts: SilhouettePart[] }
  | { status: 'refused'; reason: string };

/** At or above this |cos| an axis counts as along the sketch normal. */
const ALONG_NORMAL_COSINE = 1 - 1e-12;
/** Relative distance agreement for "lies on the surface". */
const ON_SURFACE_RELATIVE = 1e-6;
/**
 * How far below 1 two boundary circles' |cos| may be and still count as one
 * plane (about 1.4e-6 rad): arcs of one circle agree to rounding, and two
 * different planes this close leave an outline error under 1.4e-6·r.
 */
const COPLANAR_COSINE_GAP = 1e-12;
/** Angular agreement, in radians, for arc ranges and parallel axes. */
const ANGLE_TOLERANCE = 1e-9;
const TWO_PI = Math.PI * 2;
const RAD_TO_DEG = 180 / Math.PI;

const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const add = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z
});
const scale = (a: Vec3, k: number): Vec3 => ({
  x: a.x * k,
  y: a.y * k,
  z: a.z * k
});
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
});
const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

function unit(a: Vec3): Vec3 | null {
  const size = length(a);
  return size > 0 && Number.isFinite(size) ? scale(a, 1 / size) : null;
}

function finiteVec(value: Vec3): boolean {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z)
  );
}

function wrap(angle: number): number {
  const wrapped = angle % TWO_PI;
  return wrapped < 0 ? wrapped + TWO_PI : wrapped;
}

// ---------------------------------------------------------------------------
// Angular ranges: an arc set on a circle is 'all', or disjoint ranges, each
// a counter-clockwise start and sweep in radians.
// ---------------------------------------------------------------------------

type Range = { start: number; sweep: number };
type Ranges = 'all' | Range[];

/** Linear pieces on [0, 2π) of a range set. */
function pieces(ranges: Ranges): [number, number][] {
  if (ranges === 'all') return [[0, TWO_PI]];
  return ranges.flatMap(({ start, sweep }) => {
    const from = wrap(start);
    const to = from + sweep;
    return to <= TWO_PI
      ? [[from, to] as [number, number]]
      : [
          [from, TWO_PI] as [number, number],
          [0, to - TWO_PI] as [number, number]
        ];
  });
}

/** Back from linear pieces, joining the two that meet at 0 / 2π. */
function fromPieces(input: [number, number][]): Ranges {
  const sorted = input
    .filter(([from, to]) => to - from > ANGLE_TOLERANCE)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const piece of sorted) {
    const last = merged.at(-1);
    if (last && piece[0] <= last[1] + ANGLE_TOLERANCE) {
      last[1] = Math.max(last[1], piece[1]);
    } else {
      merged.push([...piece]);
    }
  }
  if (merged.length === 0) return [];
  if (
    merged.length === 1 &&
    merged[0]![0] <= ANGLE_TOLERANCE &&
    merged[0]![1] >= TWO_PI - ANGLE_TOLERANCE
  ) {
    return 'all';
  }
  const first = merged[0]!;
  const last = merged.at(-1)!;
  if (
    merged.length > 1 &&
    first[0] <= ANGLE_TOLERANCE &&
    last[1] >= TWO_PI - ANGLE_TOLERANCE
  ) {
    merged.pop();
    first[0] = last[0] - TWO_PI;
  }
  return merged.map(([from, to]) => ({ start: from, sweep: to - from }));
}

function union(a: Ranges, b: Ranges): Ranges {
  return fromPieces([...pieces(a), ...pieces(b)]);
}

function intersect(a: Ranges, b: Ranges): Ranges {
  const result: [number, number][] = [];
  for (const [a0, a1] of pieces(a)) {
    for (const [b0, b1] of pieces(b)) {
      const from = Math.max(a0, b0);
      const to = Math.min(a1, b1);
      if (to > from) result.push([from, to]);
    }
  }
  return fromPieces(result);
}

function contains(ranges: Ranges, angle: number): boolean {
  if (ranges === 'all') return true;
  return ranges.some(
    ({ start, sweep }) =>
      wrap(angle - start) <= sweep + ANGLE_TOLERANCE ||
      wrap(angle - start) >= TWO_PI - ANGLE_TOLERANCE
  );
}

/** The counter-clockwise range from one end to the other through `inside`. */
function rangeThrough(start: number, end: number, inside: number): Range {
  const toEnd = wrap(end - start);
  return wrap(inside - start) <= toEnd
    ? { start, sweep: toEnd }
    : { start: end, sweep: wrap(start - end) };
}

// ---------------------------------------------------------------------------
// Faces of revolution: rims and straight sides about an axis.
// ---------------------------------------------------------------------------

interface AxisFrame {
  origin: Vec3;
  axis: Vec3;
  e1: Vec3;
  e2: Vec3;
}

function axisFrame(origin: Vec3, axis: Vec3): AxisFrame {
  const helper =
    Math.abs(axis.x) <= Math.abs(axis.y) && Math.abs(axis.x) <= Math.abs(axis.z)
      ? { x: 1, y: 0, z: 0 }
      : Math.abs(axis.y) <= Math.abs(axis.z)
        ? { x: 0, y: 1, z: 0 }
        : { x: 0, y: 0, z: 1 };
  const e1 = unit(cross(axis, helper))!;
  return { origin, axis, e1, e2: cross(axis, e1) };
}

function heightOf(frame: AxisFrame, point: Vec3): number {
  return dot(sub(point, frame.origin), frame.axis);
}

function radialOf(frame: AxisFrame, point: Vec3): Vec3 {
  const offset = sub(point, frame.origin);
  return sub(offset, scale(frame.axis, dot(offset, frame.axis)));
}

function angleOf(frame: AxisFrame, point: Vec3): number {
  const radial = radialOf(frame, point);
  return Math.atan2(dot(radial, frame.e2), dot(radial, frame.e1));
}

function pointAt(
  frame: AxisFrame,
  height: number,
  radius: number,
  angle: number
): Vec3 {
  return add(
    add(frame.origin, scale(frame.axis, height)),
    add(
      scale(frame.e1, radius * Math.cos(angle)),
      scale(frame.e2, radius * Math.sin(angle))
    )
  );
}

/** Whether two range sets cover the same angles, to `tolerance` radians. */
function sameRanges(a: Ranges, b: Ranges, tolerance: number): boolean {
  const left = pieces(a);
  const right = pieces(b);
  return (
    left.length === right.length &&
    left.every(
      ([from, to], index) =>
        Math.abs(from - right[index]![0]) <= tolerance &&
        Math.abs(to - right[index]![1]) <= tolerance
    )
  );
}

/**
 * The heights and angular coverage of a face of revolution trimmed square:
 * rims (circles about the axis, radius from `radiusAt`) at no more than two
 * heights, covering the same angles at both, and straight sides (lines on
 * the surface along a generator) running the whole height between them; or
 * one rim height and the apex. Anything else — a stepped or oblique trim —
 * is refused, since the outline's extent could not be read off the rims.
 */
function revolutionExtent(
  frame: AxisFrame,
  boundary: readonly ProjectableEdgeCurve[],
  radiusAt: (height: number) => number,
  size: number,
  name: string,
  /** A cone's apex height on the frame's axis; absent for a cylinder. */
  apexHeight?: number
): { heights: [number, number]; coverage: Ranges } | { reason: string } {
  const tolerance = size * ON_SURFACE_RELATIVE;
  const onSurface = (point: Vec3) =>
    Math.abs(
      length(radialOf(frame, point)) - radiusAt(heightOf(frame, point))
    ) <= tolerance;
  const refuse = {
    reason: `the ${name} face is bounded by more than its rims and straight sides (an oblique cut, a hole or a blend), so its outline is not traced.`
  };
  let low = Infinity;
  let high = -Infinity;
  const levels: { height: number; coverage: Ranges }[] = [];
  const sides: { angle: number; from: number; to: number }[] = [];
  for (const curve of boundary) {
    if (curve.kind === 'line') {
      if (!onSurface(curve.start) || !onSurface(curve.end)) return refuse;
      // Along a generator: both ends at one angle (or one end on the apex).
      const a0 = angleOf(frame, curve.start);
      const a1 = angleOf(frame, curve.end);
      const atApex = (point: Vec3) =>
        length(radialOf(frame, point)) <= tolerance;
      if (
        !atApex(curve.start) &&
        !atApex(curve.end) &&
        Math.min(wrap(a0 - a1), wrap(a1 - a0)) > 1e-7
      ) {
        return refuse;
      }
      const heights = [
        heightOf(frame, curve.start),
        heightOf(frame, curve.end)
      ];
      sides.push({
        angle: atApex(curve.start) ? a1 : a0,
        from: Math.min(...heights),
        to: Math.max(...heights)
      });
      low = Math.min(low, ...heights);
      high = Math.max(high, ...heights);
      continue;
    }
    if (curve.kind !== 'circle') return refuse;
    const axis = unit(curve.axis);
    const height = heightOf(frame, curve.center);
    if (
      !axis ||
      Math.abs(dot(axis, frame.axis)) < 1 - 1e-9 ||
      length(radialOf(frame, curve.center)) > tolerance ||
      Math.abs(curve.radius - radiusAt(height)) > tolerance
    ) {
      return refuse;
    }
    low = Math.min(low, height);
    high = Math.max(high, height);
    const covered: Ranges = curve.arc
      ? [
          rangeThrough(
            angleOf(frame, curve.arc.start),
            angleOf(frame, curve.arc.end),
            angleOf(frame, curve.arc.inside)
          )
        ]
      : 'all';
    const level = levels.find(
      (candidate) => Math.abs(candidate.height - height) <= tolerance
    );
    if (level) level.coverage = union(level.coverage, covered);
    else levels.push({ height, coverage: covered });
  }
  // A cone closing at its apex has one rim; the apex is its other end (the
  // rim-to-apex line is a seam, already left out).
  if (levels.length === 1 && apexHeight !== undefined) {
    low = Math.min(low, apexHeight);
    high = Math.max(high, apexHeight);
  }
  if (levels.length === 0 || levels.length > 2 || !(high - low > tolerance)) {
    return refuse;
  }
  const atExtreme = (height: number) =>
    Math.abs(height - low) <= tolerance || Math.abs(height - high) <= tolerance;
  if (!levels.every((level) => atExtreme(level.height))) return refuse;
  // Straight sides along one generator, however they are split, must
  // together run the whole height.
  const generators: { angle: number; spans: [number, number][] }[] = [];
  for (const side of sides) {
    const generator = generators.find(
      (candidate) =>
        Math.min(
          wrap(candidate.angle - side.angle),
          wrap(side.angle - candidate.angle)
        ) <= 1e-7
    );
    if (generator) generator.spans.push([side.from, side.to]);
    else generators.push({ angle: side.angle, spans: [[side.from, side.to]] });
  }
  for (const { spans } of generators) {
    spans.sort((a, b) => a[0] - b[0]);
    let reached = low;
    for (const [from, to] of spans) {
      if (from > reached + tolerance) return refuse;
      reached = Math.max(reached, to);
    }
    if (reached < high - tolerance) return refuse;
  }
  if (levels.length === 2) {
    if (!sameRanges(levels[0]!.coverage, levels[1]!.coverage, 1e-7)) {
      return refuse;
    }
  } else {
    // One rim: the other end must be the apex, where the face closes.
    const other = Math.abs(levels[0]!.height - low) <= tolerance ? high : low;
    if (radiusAt(other) > tolerance) return refuse;
  }
  return { heights: [low, high], coverage: levels[0]!.coverage };
}

/**
 * The in-plane direction across the outline (perpendicular to the axis and
 * the normal), signed to lie within a quarter turn of +u, as the projected
 * ellipse's major axis is: part 0 lies on its side.
 */
function acrossDirection(axis: Vec3, basis: PlaneBasis): Vec3 {
  const across = unit(cross(axis, basis.normal))!;
  const u = dot(across, basis.u);
  const v = dot(across, basis.v);
  return u < 0 || (u === 0 && v < 0) ? scale(across, -1) : across;
}

function line(
  basis: PlaneBasis,
  from: Vec3,
  to: Vec3
): SketchProjectionGeometry {
  const start = projectPointToSketch(basis, from);
  const end = projectPointToSketch(basis, to);
  return { objectKind: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y };
}

/** The rims seen along the axis: one circle, or one arc of the coverage. */
function roundOutline(
  frame: AxisFrame,
  height: number,
  radius: number,
  coverage: Ranges,
  basis: PlaneBasis,
  name: string
): SilhouetteOutcome {
  const center = add(frame.origin, scale(frame.axis, height));
  if (coverage !== 'all' && coverage.length !== 1) {
    return {
      status: 'refused',
      reason: `the ${name} face covers more than one arc about its axis, so its outline is not one curve.`
    };
  }
  const circle: ProjectableEdgeCurve =
    coverage === 'all'
      ? { kind: 'circle', center, axis: frame.axis, radius }
      : {
          kind: 'circle',
          center,
          axis: frame.axis,
          radius,
          arc: {
            start: pointAt(frame, height, radius, coverage[0]!.start),
            end: pointAt(
              frame,
              height,
              radius,
              coverage[0]!.start + coverage[0]!.sweep
            ),
            inside: pointAt(
              frame,
              height,
              radius,
              coverage[0]!.start + coverage[0]!.sweep / 2
            )
          }
        };
  const outcome = projectAnalyticEdgeToSketch(circle, basis);
  return outcome.status === 'projected'
    ? { status: 'projected', parts: [{ part: 0, data: outcome.data }] }
    : outcome;
}

function cylinderOutline(
  surface: Extract<SilhouetteSurface, { kind: 'cylinder' }>,
  boundary: readonly ProjectableEdgeCurve[],
  basis: PlaneBasis
): SilhouetteOutcome {
  const axis = unit(surface.axis);
  const { radius } = surface;
  if (!axis || !finiteVec(surface.origin) || !(radius > 0)) {
    return {
      status: 'refused',
      reason: 'the cylinder face has no finite axis or radius.'
    };
  }
  const frame = axisFrame(surface.origin, axis);
  const extent = revolutionExtent(
    frame,
    boundary,
    () => radius,
    radius,
    'cylinder'
  );
  if ('reason' in extent) return { status: 'refused', reason: extent.reason };
  const [low, high] = extent.heights;
  if (Math.abs(dot(axis, basis.normal)) >= ALONG_NORMAL_COSINE) {
    // Seen along its axis the wall collapses onto its circle: that circle
    // (or arc) is the outline, not lines.
    return roundOutline(frame, low, radius, extent.coverage, basis, 'cylinder');
  }
  const across = acrossDirection(axis, basis);
  const parts: SilhouettePart[] = [];
  for (const [part, sign] of [
    [0, 1],
    [1, -1]
  ] as const) {
    const side = scale(across, sign);
    const angle = Math.atan2(dot(side, frame.e2), dot(side, frame.e1));
    if (!contains(extent.coverage, angle)) continue;
    const foot = add(frame.origin, scale(side, radius));
    parts.push({
      part,
      data: line(
        basis,
        add(foot, scale(axis, low)),
        add(foot, scale(axis, high))
      )
    });
  }
  return parts.length > 0
    ? { status: 'projected', parts }
    : {
        status: 'refused',
        reason:
          'the cylinder face does not reach its outline from this direction (it covers only the near or far side).'
      };
}

function coneOutline(
  surface: Extract<SilhouetteSurface, { kind: 'cone' }>,
  boundary: readonly ProjectableEdgeCurve[],
  basis: PlaneBasis
): SilhouetteOutcome {
  let axis = unit(surface.axis);
  const { halfAngle } = surface;
  if (
    !axis ||
    !finiteVec(surface.apex) ||
    !(halfAngle > 0) ||
    !(halfAngle < Math.PI / 2)
  ) {
    return {
      status: 'refused',
      reason: 'the cone face has no finite apex, axis or half-angle.'
    };
  }
  // Radius per unit of height: the tangent of the angle to the axis, which
  // is the complement of halfAngle (#3162).
  const slope = 1 / Math.tan(halfAngle);
  // Orient the axis into the face, so every height on it is positive.
  const probe = boundary.find(
    (curve) => curve.kind === 'circle' || curve.kind === 'line'
  );
  const probePoint =
    probe?.kind === 'circle'
      ? probe.center
      : probe?.kind === 'line'
        ? length(sub(probe.start, surface.apex)) >=
          length(sub(probe.end, surface.apex))
          ? probe.start
          : probe.end
        : null;
  if (probePoint && dot(sub(probePoint, surface.apex), axis) < 0) {
    axis = scale(axis, -1);
  }
  const frame = axisFrame(surface.apex, axis);
  const size = boundary.reduce(
    (largest, curve) =>
      curve.kind === 'circle'
        ? Math.max(largest, curve.radius)
        : curve.kind === 'line'
          ? Math.max(largest, length(sub(curve.end, curve.start)))
          : largest,
    1e-9
  );
  const extent = revolutionExtent(
    frame,
    boundary,
    (height) => Math.abs(height) * slope,
    size,
    'cone',
    0
  );
  if ('reason' in extent) return { status: 'refused', reason: extent.reason };
  const [low, high] = extent.heights;
  if (low < -size * ON_SURFACE_RELATIVE) {
    return {
      status: 'refused',
      reason: 'the cone face reaches both sides of its apex.'
    };
  }
  const along = dot(basis.normal, axis);
  const across = sub(basis.normal, scale(axis, along));
  const acrossLength = length(across);
  const cosine = acrossLength > 0 ? (slope * along) / acrossLength : Infinity;
  if (!(Math.abs(cosine) <= 1)) {
    return {
      status: 'refused',
      reason:
        'the cone face has no outline lines from this direction: the sketch normal lies within its half-angle, so its rims are its outline (project those edges instead).'
    };
  }
  const toward = scale(across, 1 / acrossLength);
  const sideways = cross(axis, toward);
  const canonical = acrossDirection(axis, basis);
  const sign = dot(sideways, canonical) >= 0 ? 1 : -1;
  const spread = Math.acos(cosine);
  const sides =
    spread <= ANGLE_TOLERANCE
      ? [{ part: 0, phi: 0 }]
      : [
          { part: 0, phi: sign * spread },
          { part: 1, phi: -sign * spread }
        ];
  const parts: SilhouettePart[] = [];
  for (const { part, phi } of sides) {
    const radial = add(
      scale(toward, Math.cos(phi)),
      scale(sideways, Math.sin(phi))
    );
    const angle = Math.atan2(dot(radial, frame.e2), dot(radial, frame.e1));
    if (!contains(extent.coverage, angle)) continue;
    const at = (height: number) =>
      add(
        add(surface.apex, scale(axis, height)),
        scale(radial, height * slope)
      );
    parts.push({ part, data: line(basis, at(Math.max(low, 0)), at(high)) });
  }
  return parts.length > 0
    ? { status: 'projected', parts }
    : {
        status: 'refused',
        reason:
          'the cone face does not reach its outline from this direction (it covers only the near or far side).'
      };
}

function sphereOutline(
  surface: Extract<SilhouetteSurface, { kind: 'sphere' }>,
  face: SilhouetteFace,
  basis: PlaneBasis
): SilhouetteOutcome {
  const { center, radius } = surface;
  if (!finiteVec(center) || !(radius > 0) || !Number.isFinite(radius)) {
    return {
      status: 'refused',
      reason: 'the sphere face has no finite centre or radius.'
    };
  }
  const tolerance = radius * ON_SURFACE_RELATIVE;
  // Each boundary circle on the sphere is where a plane cuts it. Only faces
  // whose region those planes decide exactly are read: a whole sphere (no
  // boundary), a cap (one full circle) or a zone between two parallel full
  // circles. A connected face bounded by one full circle is one of its two
  // caps, and by two disjoint parallel circles is the zone between them, so
  // no sampled point decides where the face is — only, for a cap, which of
  // the two caps it is, which every point of the face agrees on.
  const refuseShape: SilhouetteOutcome = {
    status: 'refused',
    reason:
      'only a whole sphere, a cap or a zone between two parallel circles traces its outline; this sphere face is bounded otherwise.'
  };
  const planes: {
    point: Vec3;
    normal: Vec3;
    frame: AxisFrame;
    covered: Ranges;
  }[] = [];
  for (const curve of face.boundary) {
    const axis = curve.kind === 'circle' ? unit(curve.axis) : null;
    if (
      curve.kind !== 'circle' ||
      !axis ||
      Math.abs(
        Math.hypot(length(sub(curve.center, center)), curve.radius) - radius
      ) > tolerance
    ) {
      return {
        status: 'refused',
        reason:
          'the sphere face is bounded by more than circles on the sphere, so its outline is not traced.'
      };
    }
    let plane = planes.find(
      (candidate) =>
        Math.abs(dot(candidate.normal, axis)) >= 1 - COPLANAR_COSINE_GAP &&
        Math.abs(dot(sub(curve.center, candidate.point), candidate.normal)) <=
          tolerance
    );
    if (!plane) {
      plane = {
        point: curve.center,
        normal: axis,
        frame: axisFrame(curve.center, axis),
        covered: []
      };
      planes.push(plane);
    }
    plane.covered = union(
      plane.covered,
      curve.arc
        ? [
            rangeThrough(
              angleOf(plane.frame, curve.arc.start),
              angleOf(plane.frame, curve.arc.end),
              angleOf(plane.frame, curve.arc.inside)
            )
          ]
        : 'all'
    );
  }
  if (
    planes.length > 2 ||
    planes.some((plane) => plane.covered !== 'all') ||
    (planes.length === 2 &&
      Math.abs(dot(planes[0]!.normal, planes[1]!.normal)) <
        1 - COPLANAR_COSINE_GAP)
  ) {
    return refuseShape;
  }
  let coverage: Ranges = 'all';
  const sketchCenter = projectPointToSketch(basis, center);
  for (const plane of planes) {
    const other = planes.find((candidate) => candidate !== plane);
    // A zone lies toward the other circle; a cap on the side its points are.
    const side = other
      ? dot(sub(other.point, plane.point), plane.normal)
      : capSide(face, center, radius, plane);
    if (!(Math.abs(side) > 0)) {
      return {
        status: 'refused',
        reason:
          'which side of its boundary circle the sphere face lies on is not known, so its outline is not traced.'
      };
    }
    const normal = side > 0 ? plane.normal : scale(plane.normal, -1);
    // On the outline p(θ) = C + R(cos θ u + sin θ v), the face side is
    // k + m cos(θ − β) ≥ 0.
    const k = dot(sub(center, plane.point), normal);
    const nu = dot(normal, basis.u);
    const nv = dot(normal, basis.v);
    const m = radius * Math.hypot(nu, nv);
    let kept: Ranges;
    if (m <= tolerance) {
      kept = k >= -tolerance ? 'all' : [];
    } else {
      const threshold = -k / m;
      if (threshold <= -1) kept = 'all';
      else if (threshold >= 1) kept = [];
      else {
        const half = Math.acos(threshold);
        kept = [{ start: Math.atan2(nv, nu) - half, sweep: 2 * half }];
      }
    }
    coverage = intersect(coverage, kept);
  }
  if (coverage === 'all') {
    return {
      status: 'projected',
      parts: [
        {
          part: 0,
          data: {
            objectKind: 'circle',
            centerX: sketchCenter.x,
            centerY: sketchCenter.y,
            radius
          }
        }
      ]
    };
  }
  if (coverage.length === 0 || coverage.length > 2) {
    return {
      status: 'refused',
      reason:
        coverage.length === 0
          ? 'the sphere face does not reach its outline from this direction.'
          : 'the sphere face meets its outline in more than two arcs.'
    };
  }
  const arcs = coverage
    .map(({ start, sweep }) => ({ start: wrap(start), sweep }))
    .sort((a, b) => a.start - b.start);
  return {
    status: 'projected',
    parts: arcs.map(({ start, sweep }, part) => ({
      part,
      data: {
        objectKind: 'arc',
        centerX: sketchCenter.x,
        centerY: sketchCenter.y,
        radius,
        startAngleDeg: start * RAD_TO_DEG,
        endAngleDeg: wrap(start + sweep) * RAD_TO_DEG
      }
    }))
  };
}

/**
 * Which side of its one boundary plane a sphere cap lies on, as a signed
 * number (positive along the plane's normal), or 0 when it is not known.
 * The two caps' areas are 2πR(R ∓ s) for the plane at signed offset s from
 * the centre, so the face's exact area names its cap; a hemisphere, whose
 * caps are equal, and a patch of a split sphere are read from their mesh.
 */
function capSide(
  face: SilhouetteFace,
  center: Vec3,
  radius: number,
  plane: { point: Vec3; normal: Vec3 }
): number {
  const offset = dot(sub(plane.point, center), plane.normal);
  const sphere = 4 * Math.PI * radius * radius;
  const along = 2 * Math.PI * radius * (radius - offset);
  const against = 2 * Math.PI * radius * (radius + offset);
  if (
    face.area !== undefined &&
    Number.isFinite(face.area) &&
    Math.abs(along - against) > sphere * 1e-6
  ) {
    const toAlong = Math.abs(face.area - along);
    const toAgainst = Math.abs(face.area - against);
    // When the area is one cap's, to well within the caps' difference, it
    // names the cap. A patch of a sphere split along a seam has only part of
    // its cap's area; the mesh, below, tells its side.
    if (Math.min(toAlong, toAgainst) <= Math.abs(along - against) / 4) {
      return toAlong < toAgainst ? 1 : -1;
    }
  }
  return face.interior.reduce(
    (sum, point) => sum + dot(sub(point, plane.point), plane.normal),
    0
  );
}

/** Trace one curved face's outline along the sketch normal. */
export function projectFaceSilhouette(
  face: SilhouetteFace,
  basis: PlaneBasis
): SilhouetteOutcome {
  const { surface } = face;
  switch (surface.kind) {
    case 'cylinder':
      return cylinderOutline(surface, face.boundary, basis);
    case 'cone':
      return coneOutline(surface, face.boundary, basis);
    case 'sphere':
      return sphereOutline(surface, face, basis);
    default:
      return {
        status: 'refused',
        reason: `a ${surface.surfaceType.toLowerCase()} face's outline cannot be traced yet; only cylinder, cone and sphere faces project their outline.`
      };
  }
}

/** Whether a picked face is one whose outline (not boundary) projects. */
export function isSilhouetteSurfaceType(
  surfaceType: string | undefined
): boolean {
  const type = surfaceType?.toLowerCase();
  return type === 'cylinder' || type === 'cone' || type === 'sphere';
}

/**
 * A published face as a silhouette input: its surface from the exact face
 * measurements, its non-seam boundary edges, and its display triangles'
 * centroids.
 */
/**
 * Whether `edge` is part of the outline of the region made of the faces in
 * `region`. A seam bounds nothing when every face it touches is in the
 * region (a closed face's own seam, the seam between two traced sphere
 * patches), but a seam to a face outside the region is still where the
 * region ends: a gear tip flush on its collar, an exporter's half cylinder.
 * A seam that names no faces is taken to bound nothing, as before.
 */
export function edgeBoundsRegion(
  edge: Pick<EdgeTopology, 'displayRole' | 'adjacentFaceHashes'>,
  region: ReadonlySet<number>
): boolean {
  if (edge.displayRole !== 'seam') return true;
  const owners = edge.adjacentFaceHashes ?? [];
  return owners.some((owner) => !region.has(owner));
}

export function silhouetteFaceFromTopology(
  face: Pick<FaceTopology, 'geometry' | 'triangleStart' | 'triangleCount'> &
    Partial<Pick<FaceTopology, 'hash'>>,
  edges: readonly EdgeTopology[],
  mesh: Pick<DerivedBodyRepresentation, 'mesh'>['mesh'] | undefined,
  /**
   * For a sphere: every patch of the same sphere in the body, the face
   * included (`sphereSiblingFaces`), whose region the outline traces, since
   * the seams joining them bound nothing. `edges` are then all of theirs.
   */
  patches: readonly (Pick<
    FaceTopology,
    'geometry' | 'triangleStart' | 'triangleCount'
  > &
    Partial<Pick<FaceTopology, 'hash'>>)[] = [face]
): SilhouetteFace {
  // The traced region by hash, when every face in it names one; without
  // hashes every seam is left out, as it always was.
  const regionFaces = [face, ...patches];
  const region = regionFaces.every((entry) => entry.hash !== undefined)
    ? new Set(regionFaces.map((entry) => entry.hash!))
    : null;
  const geometry = face.geometry;
  const type = geometry?.surfaceType.toLowerCase() ?? 'unknown';
  let surface: SilhouetteSurface = { kind: 'unsupported', surfaceType: type };
  if (
    type === 'cylinder' &&
    geometry?.axisStart &&
    geometry.axisEnd &&
    geometry.radius !== undefined
  ) {
    surface = {
      kind: 'cylinder',
      origin: geometry.axisStart,
      axis: sub(geometry.axisEnd, geometry.axisStart),
      radius: geometry.radius
    };
  } else if (
    type === 'cone' &&
    geometry?.apex &&
    geometry.axis &&
    geometry.halfAngle !== undefined
  ) {
    surface = {
      kind: 'cone',
      apex: geometry.apex,
      axis: geometry.axis,
      halfAngle: geometry.halfAngle
    };
  } else if (
    type === 'sphere' &&
    geometry?.sphereCenter &&
    geometry.radius !== undefined
  ) {
    surface = {
      kind: 'sphere',
      center: geometry.sphereCenter,
      radius: geometry.radius
    };
  } else if (isSilhouetteSurfaceType(type)) {
    surface = { kind: 'unsupported', surfaceType: `unmeasured ${type}` };
  }
  return {
    surface,
    boundary: edges
      .filter((edge) =>
        region ? edgeBoundsRegion(edge, region) : edge.displayRole !== 'seam'
      )
      .map((edge) => projectableCurveFromTopology(edge)),
    interior:
      surface.kind === 'sphere'
        ? patches.flatMap((patch) => meshCentroids(patch, mesh))
        : [],
    ...(surface.kind === 'sphere' &&
    patches.every((patch) => patch.geometry?.area !== undefined)
      ? {
          area: patches.reduce((sum, patch) => sum + patch.geometry!.area, 0)
        }
      : {})
  };
}

/**
 * The patches of one sphere joined to `face` through seams, the face
 * included: `sphereSiblingFaces` narrowed to those a chain of seam edges
 * reaches. Patches of one sphere that no seam joins (two caps left by
 * cutting a band away) are separate faces, each with its own outline.
 */
export function seamConnectedPatches<
  T extends Pick<FaceTopology, 'geometry' | 'hash'>
>(
  face: T,
  faces: readonly T[],
  edges: readonly Pick<EdgeTopology, 'displayRole' | 'adjacentFaceHashes'>[]
): T[] {
  const siblings = sphereSiblingFaces(face, faces);
  if (siblings.length <= 1) return siblings;
  const siblingHashes = new Set(siblings.map((sibling) => sibling.hash));
  const reached = new Set([face.hash]);
  for (let grew = true; grew;) {
    grew = false;
    for (const edge of edges) {
      const owners = edge.adjacentFaceHashes ?? [];
      if (
        edge.displayRole !== 'seam' ||
        !owners.some((owner) => reached.has(owner))
      ) {
        continue;
      }
      for (const owner of owners) {
        if (siblingHashes.has(owner) && !reached.has(owner)) {
          reached.add(owner);
          grew = true;
        }
      }
    }
  }
  return siblings.filter(
    (sibling) => sibling === face || reached.has(sibling.hash)
  );
}

/**
 * The patches of one sphere in a body (the face included): faces whose
 * exact sphere has the same centre and radius. A seam joins them and bounds
 * nothing, so a sphere outline is traced over their region together.
 */
export function sphereSiblingFaces<T extends Pick<FaceTopology, 'geometry'>>(
  face: T,
  faces: readonly T[]
): T[] {
  const center = face.geometry?.sphereCenter;
  const radius = face.geometry?.radius;
  if (
    face.geometry?.surfaceType.toLowerCase() !== 'sphere' ||
    !center ||
    radius === undefined
  ) {
    return [face];
  }
  const tolerance = radius * ON_SURFACE_RELATIVE;
  return faces.filter(
    (candidate) =>
      candidate === face ||
      (candidate.geometry?.surfaceType.toLowerCase() === 'sphere' &&
        candidate.geometry.sphereCenter !== undefined &&
        candidate.geometry.radius !== undefined &&
        Math.abs(candidate.geometry.radius - radius) <= tolerance &&
        length(sub(candidate.geometry.sphereCenter, center)) <= tolerance)
  );
}

function meshCentroids(
  face: Pick<FaceTopology, 'triangleStart' | 'triangleCount'>,
  mesh: { vertices: ArrayLike<number>; indices: ArrayLike<number> } | undefined
): Vec3[] {
  if (!mesh) return [];
  const centroids: Vec3[] = [];
  for (
    let triangle = face.triangleStart;
    triangle < face.triangleStart + face.triangleCount;
    triangle += 1
  ) {
    const corners = [0, 1, 2].map((corner) => {
      const vertex = mesh.indices[triangle * 3 + corner];
      return vertex === undefined
        ? null
        : {
            x: mesh.vertices[vertex * 3]!,
            y: mesh.vertices[vertex * 3 + 1]!,
            z: mesh.vertices[vertex * 3 + 2]!
          };
    });
    if (corners.some((corner) => !corner || !finiteVec(corner))) continue;
    centroids.push(
      scale(add(add(corners[0]!, corners[1]!), corners[2]!), 1 / 3)
    );
  }
  return centroids;
}
