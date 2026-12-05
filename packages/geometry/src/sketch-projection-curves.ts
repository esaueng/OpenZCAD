import {
  MAX_SKETCH_SPLINE_POINTS,
  type SketchObjectData,
  type SketchProjectionApproximation
} from '@openzcad/shared';
import {
  fitSplineThrough,
  splinePoint,
  type CurvePoint,
  type SplineGeometry
} from './sketch-curves';
import type { PlaneBasis } from './index';
import {
  projectAnalyticEdgeToSketch,
  projectPointToSketch,
  type ProjectableEdgeCurve,
  type SketchProjectionOutcome
} from './sketch-projection';

/**
 * I01 (schema v168): a B-spline edge already projected onto the sketch plane
 * (its control points in sketch coordinates; an orthographic projection is
 * affine, so the projected NURBS with the same knots and weights is the exact
 * projection) turned into a sketch spline.
 *
 * The sketch `spline` holds only clamped uniform control splines of degree 2
 * or 3 and chord-length fit splines. A non-rational, clamped, uniformly
 * knotted degree 2 or 3 curve covering its whole domain is one of the first
 * and is stored exactly. Anything else is stored as a fit spline through
 * samples of the exact projection, labelled with the tolerance it meets and
 * the largest deviation found by dense sampling.
 */

/** Largest deviation, in document units, a projected spline approximation may have. */
export const SKETCH_PROJECTION_APPROXIMATION_TOLERANCE = 1e-3;

/** Fit point counts tried in turn, ending at the sketch spline's maximum. */
const FIT_POINT_COUNTS = [8, 16, 32, MAX_SKETCH_SPLINE_POINTS] as const;
/** Source and fit samples compared per fit span. */
const SAMPLES_PER_SPAN = 16;
/** Polyline segments per fit span a sample is measured against. */
const SEGMENTS_PER_SPAN = 32;
/** Highest source degree whose fit deviation sampling vouches for. */
const MAX_APPROXIMATED_DEGREE = 5;
/** Largest ratio between a curve's weights whose fit is vouched for. */
const MAX_APPROXIMATED_WEIGHT_SPREAD = 100;
/** Relative knot agreement for "uniform". */
const KNOT_RELATIVE = 1e-12;

export interface ProjectedBSpline {
  degree: number;
  knots: readonly number[];
  controls: readonly CurvePoint[];
  weights: readonly number[];
  /** The edge's parameters on the curve, in either order. */
  span: readonly [number, number];
  /** Whether the edge's two ends meet (a closed curve). */
  closed: boolean;
}

export type ProjectedSplineData = Extract<
  SketchObjectData,
  { objectKind: 'spline' }
>;

export type ProjectedBSplineOutcome =
  | {
      status: 'projected';
      data: ProjectedSplineData;
      approximation?: SketchProjectionApproximation;
    }
  | { status: 'refused'; reason: string };

function clean(value: number): number {
  return value === 0 ? 0 : value;
}

function findSpan(degree: number, knots: readonly number[], t: number): number {
  const n = knots.length - degree - 2;
  if (t >= knots[n + 1]!) {
    let span = n;
    while (span > degree && knots[span]! >= knots[span + 1]!) span -= 1;
    return span;
  }
  if (t <= knots[degree]!) {
    let span = degree;
    while (span < n && knots[span + 1]! <= knots[degree]!) span += 1;
    return span;
  }
  let low = degree;
  let high = n + 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (t < knots[mid]!) high = mid;
    else low = mid;
  }
  return low;
}

/** The rational curve's point at `t` (de Boor on homogeneous points). */
export function evaluateProjectedBSpline(
  curve: Pick<ProjectedBSpline, 'degree' | 'knots' | 'controls' | 'weights'>,
  t: number
): CurvePoint {
  const { degree, knots, controls, weights } = curve;
  const span = findSpan(degree, knots, t);
  const points = Array.from({ length: degree + 1 }, (_, j) => {
    const index = span - degree + j;
    const w = weights[index]!;
    return { x: controls[index]!.x * w, y: controls[index]!.y * w, w };
  });
  for (let r = 1; r <= degree; r += 1) {
    for (let j = degree; j >= r; j -= 1) {
      const index = span - degree + j;
      const left = knots[index]!;
      const right = knots[index + degree + 1 - r]!;
      const alpha = right === left ? 0 : (t - left) / (right - left);
      const a = points[j - 1]!;
      const b = points[j]!;
      points[j] = {
        x: (1 - alpha) * a.x + alpha * b.x,
        y: (1 - alpha) * a.y + alpha * b.y,
        w: (1 - alpha) * a.w + alpha * b.w
      };
    }
  }
  const last = points[degree]!;
  return { x: last.x / last.w, y: last.y / last.w };
}

function validCurve(curve: ProjectedBSpline): string | null {
  const { degree, knots, controls, weights, span } = curve;
  if (!Number.isInteger(degree) || degree < 1) return 'has no valid degree';
  if (controls.length <= degree) return 'has too few control points';
  if (knots.length !== controls.length + degree + 1)
    return 'has a knot vector that does not match its control points';
  if (weights.length !== controls.length)
    return 'has a weight count that does not match its control points';
  for (let index = 1; index < knots.length; index += 1) {
    if (!(knots[index]! >= knots[index - 1]!)) return 'has decreasing knots';
  }
  if (
    !knots.every(Number.isFinite) ||
    !weights.every((w) => Number.isFinite(w) && w > 0) ||
    !controls.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) ||
    !span.every(Number.isFinite) ||
    span[0] === span[1]
  ) {
    return 'has a non-finite or empty curve';
  }
  return null;
}

/**
 * Whether every projected control point lies on one line: a planar curve
 * seen edge-on, which projects onto a segment rather than a curve.
 */
function collinear(controls: readonly CurvePoint[]): boolean {
  let far = controls[0]!;
  let farthest = 0;
  for (const point of controls) {
    const distance = Math.hypot(
      point.x - controls[0]!.x,
      point.y - controls[0]!.y
    );
    if (distance > farthest) {
      farthest = distance;
      far = point;
    }
  }
  if (!(farthest > 0)) return true;
  const dx = (far.x - controls[0]!.x) / farthest;
  const dy = (far.y - controls[0]!.y) / farthest;
  return controls.every(
    (point) =>
      Math.abs(
        (point.x - controls[0]!.x) * dy - (point.y - controls[0]!.y) * dx
      ) <=
      farthest * 1e-9
  );
}

/**
 * The knots `controlSpline` builds for this many points and degree, on
 * [0, 1]: clamped at both ends, interior knots evenly spaced and simple.
 */
function uniformClamped(count: number, degree: number): number[] {
  const spans = count - degree;
  return [
    ...Array<number>(degree + 1).fill(0),
    ...Array.from({ length: spans - 1 }, (_, index) => (index + 1) / spans),
    ...Array<number>(degree + 1).fill(1)
  ];
}

function exactControlSpline(curve: ProjectedBSpline): boolean {
  const { degree, knots, controls, weights, span } = curve;
  if (curve.closed || (degree !== 2 && degree !== 3)) return false;
  if (controls.length < 3 || controls.length > MAX_SKETCH_SPLINE_POINTS) {
    return false;
  }
  if (!weights.every((w) => Math.abs(w - weights[0]!) <= KNOT_RELATIVE * w)) {
    return false;
  }
  const first = knots[0]!;
  const last = knots[knots.length - 1]!;
  const length = last - first;
  const low = Math.min(span[0], span[1]);
  const high = Math.max(span[0], span[1]);
  if (
    Math.abs(low - first) > KNOT_RELATIVE * length ||
    Math.abs(high - last) > KNOT_RELATIVE * length
  ) {
    return false;
  }
  const expected = uniformClamped(controls.length, degree);
  return knots.every(
    (knot, index) =>
      Math.abs((knot - first) / length - expected[index]!) <= KNOT_RELATIVE
  );
}

/** Cumulative chord lengths normalized to [0, 1], as `fitSplineThrough` uses. */
function chordParameters(points: readonly CurvePoint[], closed: boolean) {
  const count = closed ? points.length + 1 : points.length;
  const lengths = [0];
  for (let index = 1; index < count; index += 1) {
    const a = points[index - 1]!;
    const b = points[index % points.length]!;
    lengths.push(lengths[index - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = lengths[lengths.length - 1]!;
  return lengths.map((length) => length / total);
}

function distanceToPolyline(
  point: CurvePoint,
  polyline: readonly CurvePoint[]
): number {
  let best = Infinity;
  for (let index = 1; index < polyline.length; index += 1) {
    const a = polyline[index - 1]!;
    const b = polyline[index]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              1,
              ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared
            )
          );
    best = Math.min(
      best,
      Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
    );
  }
  return best;
}

/**
 * Parameters across `[t0, t1]`: `perPiece` intervals in each polynomial
 * piece the source's knots cut it into, so no knot span — however narrow —
 * falls between two samples.
 */
function pieceSamples(
  knots: readonly number[],
  t0: number,
  t1: number,
  perPiece: number
): number[] {
  const breaks = [
    t0,
    ...[...new Set(knots)].filter((knot) => knot > t0 && knot < t1),
    t1
  ];
  const samples: number[] = [t0];
  for (let index = 0; index + 1 < breaks.length; index += 1) {
    const a = breaks[index]!;
    const b = breaks[index + 1]!;
    for (let step = 1; step <= perPiece; step += 1) {
      samples.push(a + ((b - a) * step) / perPiece);
    }
  }
  return samples;
}

/**
 * The sampled two-way deviation between the exact curve and a fit through
 * its points at `params`, span by span: both pass through every fit point,
 * so each span of one is measured against the same span of the other. The
 * exact curve is sampled in every piece its knots cut the span into, so a
 * feature narrower than the fit's spacing is still seen. A point is
 * measured against a fine polyline of the other curve, which can only
 * overstate the true distance.
 */
function fitDeviation(
  exact: (t: number) => CurvePoint,
  knots: readonly number[],
  params: readonly number[],
  fit: SplineGeometry,
  closed: boolean
): number {
  const points = params.map(exact);
  const chord = chordParameters(closed ? points.slice(0, -1) : points, closed);
  let worst = 0;
  for (let index = 0; index + 1 < params.length; index += 1) {
    const t0 = params[index]!;
    const t1 = params[index + 1]!;
    const u0 = chord[index]!;
    const u1 = chord[index + 1]!;
    const exactLine = pieceSamples(knots, t0, t1, SEGMENTS_PER_SPAN).map(exact);
    const fitLine = Array.from({ length: SEGMENTS_PER_SPAN + 1 }, (_, k) =>
      splinePoint(fit, u0 + ((u1 - u0) * k) / SEGMENTS_PER_SPAN)
    );
    for (const t of pieceSamples(knots, t0, t1, SAMPLES_PER_SPAN)) {
      worst = Math.max(worst, distanceToPolyline(exact(t), fitLine));
    }
    for (let k = 1; k < SAMPLES_PER_SPAN; k += 1) {
      const s = k / SAMPLES_PER_SPAN;
      worst = Math.max(
        worst,
        distanceToPolyline(splinePoint(fit, u0 + (u1 - u0) * s), exactLine)
      );
    }
  }
  return worst;
}

/** One projected B-spline as a sketch spline: exact, or a labelled fit. */
export function projectedBSplineToSketch(
  curve: ProjectedBSpline
): ProjectedBSplineOutcome {
  const invalid = validCurve(curve);
  if (invalid) {
    return { status: 'refused', reason: `the B-spline edge ${invalid}.` };
  }
  if (collinear(curve.controls)) {
    return {
      status: 'refused',
      reason:
        'the B-spline edge is seen edge-on from the sketch plane, so it projects to a line.'
    };
  }
  if (exactControlSpline(curve)) {
    return {
      status: 'projected',
      data: {
        objectKind: 'spline',
        method: 'control',
        degree: curve.degree as 2 | 3,
        points: curve.controls.map((point) => ({
          x: clean(point.x),
          y: clean(point.y)
        }))
      }
    };
  }
  // The deviation is sampled piece by piece. On a polynomial piece of low
  // degree a fixed number of samples bounds what lies between them, but a
  // high degree or widely spread weights can hide a spike between any fixed
  // samples, so such a curve is refused rather than labelled wrongly.
  let heaviest = 0;
  let lightest = Infinity;
  for (const weight of curve.weights) {
    heaviest = Math.max(heaviest, weight);
    lightest = Math.min(lightest, weight);
  }
  const weightSpread = heaviest / lightest;
  if (
    curve.degree > MAX_APPROXIMATED_DEGREE ||
    weightSpread > MAX_APPROXIMATED_WEIGHT_SPREAD
  ) {
    return {
      status: 'refused',
      reason: `the B-spline edge (degree ${curve.degree}, weights spread ${Number(weightSpread.toPrecision(3))}×) cannot be approximated with a deviation that sampling can vouch for; only degree ${MAX_APPROXIMATED_DEGREE} or lower with weights within ${MAX_APPROXIMATED_WEIGHT_SPREAD}× of each other are fitted.`
    };
  }
  const low = Math.min(curve.span[0], curve.span[1]);
  const high = Math.max(curve.span[0], curve.span[1]);
  const exact = (t: number) => evaluateProjectedBSpline(curve, t);
  for (const count of FIT_POINT_COUNTS) {
    // A closed fit is periodic through `count` distinct points; its seam
    // closes back onto the first, so the last node repeats it.
    const params = Array.from(
      { length: curve.closed ? count + 1 : count },
      (_, index) =>
        index === (curve.closed ? count : count - 1)
          ? high
          : low + ((high - low) * index) / (curve.closed ? count : count - 1)
    );
    const points = (curve.closed ? params.slice(0, -1) : params).map((t) => {
      const point = exact(t);
      return { x: clean(point.x), y: clean(point.y) };
    });
    let fit: SplineGeometry;
    try {
      fit = fitSplineThrough(points, curve.closed);
    } catch {
      continue;
    }
    const deviation = fitDeviation(
      exact,
      curve.knots,
      params,
      fit,
      curve.closed
    );
    // The sampled maximum can fall a little short of the true one, so a fit
    // is taken only with half the tolerance to spare.
    if (deviation <= SKETCH_PROJECTION_APPROXIMATION_TOLERANCE / 2) {
      return {
        status: 'projected',
        data: {
          objectKind: 'spline',
          method: 'fit',
          points,
          ...(curve.closed ? { closed: true } : {})
        },
        approximation: {
          tolerance: SKETCH_PROJECTION_APPROXIMATION_TOLERANCE,
          maxDeviation: deviation
        }
      };
    }
  }
  return {
    status: 'refused',
    reason: `the B-spline edge cannot be approximated within ${SKETCH_PROJECTION_APPROXIMATION_TOLERANCE} by a fit spline of at most ${MAX_SKETCH_SPLINE_POINTS} points.`
  };
}

/**
 * Project one exact edge curve onto the sketch plane, B-splines included:
 * see `projectAnalyticEdgeToSketch` for every other kind.
 */
export function projectEdgeToSketch(
  curve: ProjectableEdgeCurve,
  basis: PlaneBasis
): SketchProjectionOutcome {
  if (curve.kind !== 'bspline') {
    return projectAnalyticEdgeToSketch(curve, basis);
  }
  const finite = (point: { x: number; y: number; z: number }) =>
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    Number.isFinite(point.z);
  if (
    !curve.controlPoints.every(finite) ||
    curve.weights.length !== curve.controlPoints.length
  ) {
    return {
      status: 'refused',
      reason: 'the B-spline edge has a non-finite control point.'
    };
  }
  return projectedBSplineToSketch({
    degree: curve.degree,
    knots: curve.knots,
    controls: curve.controlPoints.map((point) =>
      projectPointToSketch(basis, point)
    ),
    weights: curve.weights,
    span: curve.span,
    closed: curve.closed
  });
}
