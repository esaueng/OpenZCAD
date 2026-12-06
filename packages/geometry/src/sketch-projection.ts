import {
  MAX_PUBLISHED_BSPLINE_CONTROL_POINTS,
  type EdgeTopology,
  type SketchObjectData,
  type SketchProjectionApproximation
} from '@openzcad/shared';
import type { PlaneBasis, Vec3 } from './index';

/**
 * I01 sketch projection: one model edge, orthographically projected along
 * the sketch normal into sketch coordinates, as the sketch object that draws
 * it exactly.
 *
 * Pure and kernel-free so the browser (projecting a pick from the published
 * topology) and the exact build (re-projecting a linked edge at the sketch's
 * history position from kernel handles) produce the same object from the
 * same curve. A straight edge becomes a line; a circle or arc becomes a
 * circle or arc when its plane is parallel to the sketch and an ellipse or
 * elliptical arc otherwise; an ellipse or elliptical arc stays one (or
 * becomes a circle or arc when it projects round). A B-spline edge (schema
 * v169) becomes an exact control spline when the sketch spline can carry its
 * knots, and otherwise a fit spline labelled with its sampled deviation
 * (`sketch-projection-curves.ts`). Any other kind, and any edge that
 * collapses (a line along the normal, a curve seen edge-on), is refused by
 * name.
 */

/** One model edge's exact curve in world coordinates. */
export type ProjectableEdgeCurve =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | {
      kind: 'circle';
      center: Vec3;
      /** Unit normal of the circle's plane; its sign does not matter. */
      axis: Vec3;
      radius: number;
      /**
       * Absent for a full circle. For an arc, its two ends and any point
       * strictly inside it, which says which of the two arcs the ends bound.
       */
      arc?: { start: Vec3; end: Vec3; inside: Vec3 };
    }
  | {
      kind: 'ellipse';
      center: Vec3;
      /** Unit major and minor directions, perpendicular. */
      majorAxis: Vec3;
      minorAxis: Vec3;
      majorRadius: number;
      minorRadius: number;
      /** As for a circle: absent for a full ellipse. */
      arc?: { start: Vec3; end: Vec3; inside: Vec3 };
    }
  | {
      kind: 'bspline';
      degree: number;
      knots: readonly number[];
      controlPoints: readonly Vec3[];
      /** One per control point; all 1 for a non-rational curve. */
      weights: readonly number[];
      /** The edge's parameters on the curve, in either order. */
      span: readonly [number, number];
      /** Whether the edge's two ends meet. */
      closed: boolean;
    }
  | {
      /** A curve kind no projection exists for yet, named for the refusal. */
      kind: 'unsupported';
      curveType: string;
      /** Why it is refused, when the kind alone does not say. */
      reason?: string;
    };

export type SketchProjectionGeometry = Extract<
  SketchObjectData,
  { objectKind: 'line' | 'arc' | 'circle' | 'ellipse' | 'spline' }
>;

export type SketchProjectionOutcome =
  | {
      status: 'projected';
      data: SketchProjectionGeometry;
      /** Present only for an approximation (a fit through a B-spline). */
      approximation?: SketchProjectionApproximation;
    }
  | { status: 'refused'; reason: string };

/** Below this cosine a circle's plane is treated as edge-on to the sketch. */
const EDGE_ON_COSINE = 1e-6;
/** Above this cosine a circle's plane is treated as parallel to the sketch. */
const PARALLEL_COSINE = 1 - 1e-12;
/** Relative length below which a projected line has collapsed to a point. */
const COLLAPSED_RELATIVE = 1e-9;
/** Relative axis difference below which a projected ellipse is a circle. */
const ROUND_RELATIVE = 1e-12;

const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
});
const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

function finiteVec(value: Vec3): boolean {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z)
  );
}

/** Folds -0 into 0 so a stored projection never carries a signed zero. */
function clean(value: number): number {
  return value === 0 ? 0 : value;
}

/** A world point in sketch coordinates, dropping its height off the plane. */
export function projectPointToSketch(
  basis: PlaneBasis,
  point: Vec3
): { x: number; y: number } {
  const offset = sub(point, basis.origin);
  return { x: clean(dot(offset, basis.u)), y: clean(dot(offset, basis.v)) };
}

const RAD_TO_DEG = 180 / Math.PI;

/** The counter-clockwise sweep from `from` to `to`, in [0, 360). */
function ccwSweep(from: number, to: number): number {
  return (((to - from) % 360) + 360) % 360;
}

/**
 * The counter-clockwise range (in degrees) from one end to the other that
 * contains `inside`. Edge direction never decides it, so the result does not
 * change when a rebuild reverses the edge.
 */
function ccwRange(
  startDeg: number,
  endDeg: number,
  insideDeg: number
): [number, number] {
  return ccwSweep(startDeg, insideDeg) <= ccwSweep(startDeg, endDeg)
    ? [startDeg, endDeg]
    : [endDeg, startDeg];
}

/**
 * Project one exact edge curve onto the sketch plane: every kind but a
 * B-spline, which `projectEdgeToSketch` adds.
 */
export function projectAnalyticEdgeToSketch(
  curve: ProjectableEdgeCurve,
  basis: PlaneBasis
): SketchProjectionOutcome {
  const refuse = (reason: string): SketchProjectionOutcome => ({
    status: 'refused',
    reason
  });
  if (curve.kind === 'unsupported') {
    return refuse(
      curve.reason ??
        `a ${curve.curveType.toLowerCase()} edge cannot be projected; only straight, circular, elliptical and B-spline edges project.`
    );
  }
  if (curve.kind === 'ellipse') {
    return projectEllipseEdge(curve, basis);
  }
  if (curve.kind === 'bspline') {
    // B-splines project through `projectEdgeToSketch`
    // (sketch-projection-curves.ts), kept apart so the exact build loads
    // that code only for documents that hold such projections.
    return refuse('the B-spline edge needs the full edge projection.');
  }
  if (curve.kind === 'line') {
    if (!finiteVec(curve.start) || !finiteVec(curve.end)) {
      return refuse('the edge has a non-finite end.');
    }
    const start = projectPointToSketch(basis, curve.start);
    const end = projectPointToSketch(basis, curve.end);
    const span = length(sub(curve.end, curve.start));
    if (
      Math.hypot(end.x - start.x, end.y - start.y) <=
      Math.max(span, 1) * COLLAPSED_RELATIVE
    ) {
      return refuse(
        'the edge runs along the sketch normal, so it projects to a point.'
      );
    }
    return {
      status: 'projected',
      data: {
        objectKind: 'line',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y
      }
    };
  }
  const { radius } = curve;
  const axisLength = length(curve.axis);
  if (
    !finiteVec(curve.center) ||
    !finiteVec(curve.axis) ||
    !(radius > 0) ||
    !Number.isFinite(radius) ||
    !(axisLength > 0)
  ) {
    return refuse('the circular edge has no finite centre, axis or radius.');
  }
  const axis = {
    x: curve.axis.x / axisLength,
    y: curve.axis.y / axisLength,
    z: curve.axis.z / axisLength
  };
  const cosine = Math.abs(dot(axis, basis.normal));
  if (cosine < EDGE_ON_COSINE) {
    return refuse(
      'the circular edge is seen edge-on from the sketch plane, so it projects to a line.'
    );
  }
  const center = projectPointToSketch(basis, curve.center);
  const angleAbout = (
    point: Vec3,
    toParameter: (dx: number, dy: number) => number
  ) => {
    const local = projectPointToSketch(basis, point);
    return toParameter(local.x - center.x, local.y - center.y);
  };
  if (cosine >= PARALLEL_COSINE) {
    if (!curve.arc) {
      return {
        status: 'projected',
        data: {
          objectKind: 'circle',
          centerX: center.x,
          centerY: center.y,
          radius
        }
      };
    }
    const polar = (dx: number, dy: number) => Math.atan2(dy, dx) * RAD_TO_DEG;
    const [startAngleDeg, endAngleDeg] = ccwRange(
      angleAbout(curve.arc.start, polar),
      angleAbout(curve.arc.end, polar),
      angleAbout(curve.arc.inside, polar)
    );
    return {
      status: 'projected',
      data: {
        objectKind: 'arc',
        centerX: center.x,
        centerY: center.y,
        radius,
        startAngleDeg: clean(startAngleDeg),
        endAngleDeg: clean(endAngleDeg)
      }
    };
  }
  // A tilted circle: its in-plane diameter (along axis × normal) keeps the
  // full radius and is the major axis; the perpendicular one shrinks by the
  // cosine between the two planes. The eccentric anomaly of the projected
  // ellipse is the circle's own angle, so arc ends map without fitting.
  const majorWorld = cross(axis, basis.normal);
  const majorLength = length(majorWorld);
  return ellipseOutcome(
    basis,
    center,
    {
      x: dot(majorWorld, basis.u) / majorLength,
      y: dot(majorWorld, basis.v) / majorLength
    },
    radius,
    radius * cosine,
    curve.arc
  );
}

/**
 * A projected ellipse in sketch coordinates from its centre, major direction
 * (a unit vector, either sign) and radii, with an arc's range read from the
 * projected ends and interior point. Arc ends map through the projected
 * ellipse's own eccentric angle, so no fitting is involved.
 */
function ellipseOutcome(
  basis: PlaneBasis,
  center: { x: number; y: number },
  majorDirection: { x: number; y: number },
  radiusX: number,
  radiusY: number,
  arc: { start: Vec3; end: Vec3; inside: Vec3 } | undefined
): SketchProjectionOutcome {
  // Either direction along the major axis draws the same ellipse; the one
  // within a quarter turn of +u is kept, so the stored rotation does not
  // depend on which way the source curve happened to point.
  const sense =
    majorDirection.x < 0 || (majorDirection.x === 0 && majorDirection.y < 0)
      ? -1
      : 1;
  const major = { x: sense * majorDirection.x, y: sense * majorDirection.y };
  const rotationDeg = clean(Math.atan2(major.y, major.x) * RAD_TO_DEG);
  // `minor` is `major` turned a quarter counter-clockwise, as the sketch
  // ellipse defines its own axes.
  const eccentric = (dx: number, dy: number) =>
    Math.atan2(
      (-major.y * dx + major.x * dy) / radiusY,
      (major.x * dx + major.y * dy) / radiusX
    ) * RAD_TO_DEG;
  const angleAbout = (point: Vec3) => {
    const local = projectPointToSketch(basis, point);
    return eccentric(local.x - center.x, local.y - center.y);
  };
  const ellipse = {
    objectKind: 'ellipse' as const,
    centerX: center.x,
    centerY: center.y,
    radiusX,
    radiusY,
    rotationDeg
  };
  if (!arc) {
    return { status: 'projected', data: ellipse };
  }
  const [startParamDeg, endParamDeg] = ccwRange(
    angleAbout(arc.start),
    angleAbout(arc.end),
    angleAbout(arc.inside)
  );
  return {
    status: 'projected',
    data: {
      ...ellipse,
      startParamDeg: clean(startParamDeg),
      endParamDeg: clean(endParamDeg)
    }
  };
}

/**
 * An elliptical edge projects to an ellipse: its two semi-axes project to a
 * pair of conjugate semi-diameters of the image, whose principal axes come
 * in closed form (the extremes of |A cos t + B sin t|). It is a circle when
 * those come out equal and refused when the image collapses to a segment.
 */
function projectEllipseEdge(
  curve: Extract<ProjectableEdgeCurve, { kind: 'ellipse' }>,
  basis: PlaneBasis
): SketchProjectionOutcome {
  const { majorRadius, minorRadius } = curve;
  if (
    !finiteVec(curve.center) ||
    !finiteVec(curve.majorAxis) ||
    !finiteVec(curve.minorAxis) ||
    !(majorRadius > 0) ||
    !(minorRadius > 0) ||
    !Number.isFinite(majorRadius) ||
    !Number.isFinite(minorRadius)
  ) {
    return {
      status: 'refused',
      reason: 'the elliptical edge has no finite centre, axes or radii.'
    };
  }
  const a = {
    x: majorRadius * dot(curve.majorAxis, basis.u),
    y: majorRadius * dot(curve.majorAxis, basis.v)
  };
  const b = {
    x: minorRadius * dot(curve.minorAxis, basis.u),
    y: minorRadius * dot(curve.minorAxis, basis.v)
  };
  const aa = a.x * a.x + a.y * a.y;
  const bb = b.x * b.x + b.y * b.y;
  const ab = a.x * b.x + a.y * b.y;
  const t0 = 0.5 * Math.atan2(2 * ab, aa - bb);
  const p = {
    x: a.x * Math.cos(t0) + b.x * Math.sin(t0),
    y: a.y * Math.cos(t0) + b.y * Math.sin(t0)
  };
  const q = {
    x: -a.x * Math.sin(t0) + b.x * Math.cos(t0),
    y: -a.y * Math.sin(t0) + b.y * Math.cos(t0)
  };
  const lengthP = Math.hypot(p.x, p.y);
  const lengthQ = Math.hypot(q.x, q.y);
  const [major, radiusX, radiusY] =
    lengthP >= lengthQ ? [p, lengthP, lengthQ] : [q, lengthQ, lengthP];
  if (!(radiusX > 0) || radiusY < radiusX * EDGE_ON_COSINE) {
    return {
      status: 'refused',
      reason:
        'the elliptical edge is seen edge-on from the sketch plane, so it projects to a line.'
    };
  }
  const center = projectPointToSketch(basis, curve.center);
  if (radiusX - radiusY <= radiusX * ROUND_RELATIVE) {
    // Seen so that it projects round: a circle or arc, read like one.
    const radius = (radiusX + radiusY) / 2;
    if (!curve.arc) {
      return {
        status: 'projected',
        data: {
          objectKind: 'circle',
          centerX: center.x,
          centerY: center.y,
          radius
        }
      };
    }
    const polar = (point: Vec3) => {
      const local = projectPointToSketch(basis, point);
      return Math.atan2(local.y - center.y, local.x - center.x) * RAD_TO_DEG;
    };
    const [startAngleDeg, endAngleDeg] = ccwRange(
      polar(curve.arc.start),
      polar(curve.arc.end),
      polar(curve.arc.inside)
    );
    return {
      status: 'projected',
      data: {
        objectKind: 'arc',
        centerX: center.x,
        centerY: center.y,
        radius,
        startAngleDeg: clean(startAngleDeg),
        endAngleDeg: clean(endAngleDeg)
      }
    };
  }
  return ellipseOutcome(
    basis,
    center,
    { x: major.x / radiusX, y: major.y / radiusX },
    radiusX,
    radiusY,
    curve.arc
  );
}

/** Absolute agreement, in document units or degrees, for "unchanged". */
export const SKETCH_PROJECTION_TOLERANCE = 1e-6;

function near(a: unknown, b: unknown): boolean {
  return (
    typeof a === 'number' &&
    typeof b === 'number' &&
    Math.abs(a - b) <= SKETCH_PROJECTION_TOLERANCE
  );
}

function nearAngle(a: unknown, b: unknown): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  const turn = ccwSweep(b, a);
  return Math.min(turn, 360 - turn) <= SKETCH_PROJECTION_TOLERANCE;
}

/**
 * Whether stored projection geometry already matches a fresh projection, so
 * a rebuild leaves it alone. Stored values are literal numbers; an
 * expression (never written by projection) never matches.
 */
export function sameProjectedGeometry(
  stored: SketchObjectData,
  fresh: SketchProjectionGeometry
): boolean {
  if (stored.objectKind !== fresh.objectKind) return false;
  switch (fresh.objectKind) {
    case 'line': {
      const line = stored as typeof fresh;
      return (
        near(line.x1, fresh.x1) &&
        near(line.y1, fresh.y1) &&
        near(line.x2, fresh.x2) &&
        near(line.y2, fresh.y2)
      );
    }
    case 'circle': {
      const circle = stored as typeof fresh;
      return (
        near(circle.centerX, fresh.centerX) &&
        near(circle.centerY, fresh.centerY) &&
        near(circle.radius, fresh.radius)
      );
    }
    case 'arc': {
      const arc = stored as typeof fresh;
      return (
        near(arc.centerX, fresh.centerX) &&
        near(arc.centerY, fresh.centerY) &&
        near(arc.radius, fresh.radius) &&
        nearAngle(arc.startAngleDeg, fresh.startAngleDeg) &&
        nearAngle(arc.endAngleDeg, fresh.endAngleDeg)
      );
    }
    case 'ellipse': {
      const ellipse = stored as typeof fresh;
      const ranged = fresh.startParamDeg !== undefined;
      return (
        near(ellipse.centerX, fresh.centerX) &&
        near(ellipse.centerY, fresh.centerY) &&
        near(ellipse.radiusX, fresh.radiusX) &&
        near(ellipse.radiusY, fresh.radiusY) &&
        nearAngle(ellipse.rotationDeg, fresh.rotationDeg) &&
        (ellipse.startParamDeg !== undefined) === ranged &&
        (!ranged ||
          (nearAngle(ellipse.startParamDeg, fresh.startParamDeg) &&
            nearAngle(ellipse.endParamDeg, fresh.endParamDeg)))
      );
    }
    case 'spline': {
      const spline = stored as typeof fresh;
      return (
        spline.method === fresh.method &&
        (spline.method === 'fit' || spline.degree === fresh.degree) &&
        (spline.closed === true) === (fresh.closed === true) &&
        Array.isArray(spline.points) &&
        spline.points.length === fresh.points.length &&
        spline.points.every(
          (point, index) =>
            near(point.x, fresh.points[index]!.x) &&
            near(point.y, fresh.points[index]!.y)
        )
      );
    }
  }
}

/**
 * A fresh line projection oriented like the stored line it replaces: when
 * the edge's ends came back in the other order (a rebuild may reverse an
 * edge), the ends swap back so `start` and `end` keep naming the same end
 * for every relation that holds them. Other kinds have no end order.
 */
export function orientLikeStored(
  stored: SketchObjectData,
  fresh: SketchProjectionGeometry
): SketchProjectionGeometry {
  if (fresh.objectKind !== 'line' || stored.objectKind !== 'line') {
    return fresh;
  }
  const number = (value: unknown) => (typeof value === 'number' ? value : NaN);
  const [x1, y1, x2, y2] = [
    number(stored.x1),
    number(stored.y1),
    number(stored.x2),
    number(stored.y2)
  ];
  const [a1, b1, a2, b2] = [
    number(fresh.x1),
    number(fresh.y1),
    number(fresh.x2),
    number(fresh.y2)
  ];
  const kept = Math.hypot(a1 - x1, b1 - y1) + Math.hypot(a2 - x2, b2 - y2);
  const swapped = Math.hypot(a2 - x1, b2 - y1) + Math.hypot(a1 - x2, b1 - y2);
  return swapped < kept
    ? { ...fresh, x1: fresh.x2, y1: fresh.y2, x2: fresh.x1, y2: fresh.y1 }
    : fresh;
}

/** An angle in degrees, folded into (-180, 180] as `atan2` reports one. */
function foldDeg(value: number): number {
  const folded = ((((value + 180) % 360) + 360) % 360) - 180;
  return clean(folded === -180 ? 180 : folded);
}

/**
 * #2249: a fresh conic projection in a form the stored object can follow,
 * or null when the two are different curves.
 *
 * A circle or circular arc seen square-on and an ellipse or elliptical arc
 * seen at a slant are one conic seen from two directions, so a linked
 * projection that turns face-on, or away from it, still follows its source:
 *
 * - A stored ellipse whose source now projects round stays an ellipse, with
 *   equal radii (an ellipse at the parallel limit, exactly the circle). Its
 *   rotation is kept, and an elliptical arc's range is the fresh arc's
 *   polar range measured from that rotation: with equal radii the
 *   parameter `t` is the polar angle less the rotation. The object's kind,
 *   and so every relation and profile that names it, is unchanged.
 * - A stored circle or arc whose source now projects to an ellipse becomes
 *   that ellipse (`conicKindChange` says so): a circle cannot be stretched.
 *
 * A closed curve only ever follows a closed one, and a trimmed one a
 * trimmed one. Every other change of kind is null. Same kinds are returned
 * as they are.
 */
export function followingConic(
  stored: SketchObjectData,
  fresh: SketchProjectionGeometry
): SketchProjectionGeometry | null {
  if (stored.objectKind === fresh.objectKind) return fresh;
  if (stored.objectKind === 'ellipse') {
    const trimmed = stored.startParamDeg !== undefined;
    const rotationDeg =
      typeof stored.rotationDeg === 'number' &&
      Number.isFinite(stored.rotationDeg)
        ? stored.rotationDeg
        : 0;
    if (fresh.objectKind === 'circle' && !trimmed)
      return {
        objectKind: 'ellipse',
        centerX: fresh.centerX,
        centerY: fresh.centerY,
        radiusX: fresh.radius,
        radiusY: fresh.radius,
        rotationDeg
      };
    if (
      fresh.objectKind === 'arc' &&
      trimmed &&
      typeof fresh.startAngleDeg === 'number' &&
      typeof fresh.endAngleDeg === 'number'
    )
      return {
        objectKind: 'ellipse',
        centerX: fresh.centerX,
        centerY: fresh.centerY,
        radiusX: fresh.radius,
        radiusY: fresh.radius,
        rotationDeg,
        startParamDeg: foldDeg(fresh.startAngleDeg - rotationDeg),
        endParamDeg: foldDeg(fresh.endAngleDeg - rotationDeg)
      };
    return null;
  }
  if (fresh.objectKind === 'ellipse') {
    const trimmed = fresh.startParamDeg !== undefined;
    if (stored.objectKind === 'circle' && !trimmed) return fresh;
    if (stored.objectKind === 'arc' && trimmed) return fresh;
  }
  return null;
}

/**
 * Whether `next` replaces `current` with the other form of the same conic
 * ({@link followingConic}): a circle or arc becoming an ellipse of the same
 * closed or trimmed extent. Every other change of kind is not one.
 */
export function conicKindChange(
  current: SketchObjectData,
  next: SketchObjectData
): boolean {
  return (
    next.objectKind === 'ellipse' &&
    ((current.objectKind === 'circle' && next.startParamDeg === undefined) ||
      (current.objectKind === 'arc' && next.startParamDeg !== undefined))
  );
}

/**
 * A published topology edge's exact curve, for projecting a pick: the
 * polyline's ends are the edge's vertices, and an arc's middle sample says
 * which side of its ends it runs. A circle is used only where the adapter
 * proved one (`curve.circle`); any other kind is named for the refusal.
 */
export function projectableCurveFromTopology(
  edge: Pick<EdgeTopology, 'curve' | 'points' | 'vertexIds'>
): ProjectableEdgeCurve {
  const { points } = edge;
  const count = Math.floor(points.length / 3);
  const at = (index: number): Vec3 => ({
    x: points[index * 3] ?? Number.NaN,
    y: points[index * 3 + 1] ?? Number.NaN,
    z: points[index * 3 + 2] ?? Number.NaN
  });
  const type = edge.curve?.type ?? 'unknown';
  if (count < 2) {
    return { kind: 'unsupported', curveType: type };
  }
  const start = at(0);
  const end = at(count - 1);
  if (type === 'LINE') {
    return { kind: 'line', start, end };
  }
  if (type === 'BSPLINE_CURVE') {
    const bspline = edge.curve?.bspline;
    if (!bspline) {
      return {
        kind: 'unsupported',
        curveType: type,
        reason: `the B-spline edge's exact curve is not published (it has more than ${MAX_PUBLISHED_BSPLINE_CONTROL_POINTS} control points), so it cannot be projected.`
      };
    }
    return bsplineFromPublished(bspline, start, end);
  }
  const ellipse = type === 'ELLIPSE' ? edge.curve?.ellipse : undefined;
  const circle = type === 'CIRCLE' ? edge.curve?.circle : undefined;
  if (!circle && !ellipse) {
    return {
      kind: 'unsupported',
      curveType:
        type === 'CIRCLE'
          ? 'unproven circle'
          : type === 'ELLIPSE'
            ? 'unproven ellipse'
            : type
    };
  }
  const scale = circle ? circle.radius : ellipse!.majorRadius;
  const closed =
    edge.vertexIds !== undefined
      ? edge.vertexIds[0] === edge.vertexIds[1]
      : length(sub(start, end)) <= scale * 1e-9;
  const exact: Extract<ProjectableEdgeCurve, { kind: 'circle' | 'ellipse' }> =
    circle ? { kind: 'circle', ...circle } : { kind: 'ellipse', ...ellipse! };
  if (closed) {
    return exact;
  }
  if (count < 3) {
    return {
      kind: 'unsupported',
      curveType: `${circle ? 'circular' : 'elliptical'} arc without an interior sample`
    };
  }
  return {
    ...exact,
    arc: { start, end, inside: at(Math.floor((count - 1) / 2)) }
  };
}

/**
 * A published B-spline as a projectable curve: control points regrouped,
 * absent weights read as 1, closed when the edge's ends meet.
 */
export function bsplineFromPublished(
  bspline: NonNullable<NonNullable<EdgeTopology['curve']>['bspline']>,
  start: Vec3,
  end: Vec3
): ProjectableEdgeCurve {
  const flat = bspline.controlPoints;
  const controlPoints = Array.from(
    { length: Math.floor(flat.length / 3) },
    (_, index) => ({
      x: flat[index * 3]!,
      y: flat[index * 3 + 1]!,
      z: flat[index * 3 + 2]!
    })
  );
  const extent = controlPoints.reduce(
    (largest, point) =>
      Math.max(largest, length(sub(point, controlPoints[0]!))),
    0
  );
  return {
    kind: 'bspline',
    degree: bspline.degree,
    knots: bspline.knots,
    controlPoints,
    weights: bspline.weights ?? controlPoints.map(() => 1),
    span: bspline.span,
    closed: length(sub(start, end)) <= Math.max(extent, 1) * 1e-9
  };
}
