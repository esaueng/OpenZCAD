/**
 * Conservative axis-aligned bounds of a trimmed edge, read from its exact
 * curve: a box the edge cannot leave.
 *
 * The kernel's own boxes are not that. Remus boxes a planar face by
 * sampling its edges, so an arc's extreme between two samples escapes: the
 * cap of a 110° sector of radius 10 is boxed to y = 9.936686 although its
 * arc reaches y = 10. A proof that a face stays inside an envelope cannot
 * stand on such a box, so the bounds here come from the curve instead:
 *
 * - a line, from its two ends;
 * - a circular or elliptical arc the kernel stores analytically, from its
 *   centre and two conjugate radii, with the extreme along each axis taken
 *   wherever it falls inside the arc's own angular span;
 * - an edge stored as a NURBS curve, from the extremes of each rational
 *   quadratic Bézier piece (every conic arc the kernel stores this way is
 *   one), padded by a proved bound on their rounding and clamped to the
 *   piece's control points, and from its control points otherwise, or
 *   wherever a piece cannot be read within that bound: a curve with
 *   positive weights lies in the convex hull of the control points that act
 *   on its span.
 *
 * Anything that cannot be read exactly returns null, and the caller must
 * treat the edge as unbounded.
 */

/** The read-only kernel calls an edge's bounds are read with. */
export interface EdgeBoundsKernel {
  getEdgeCurveType(edge: number): string;
  getEdgeNurbsData(edge: number): unknown;
  getEdgeVertices(edge: number): ArrayLike<number>;
  getEdgeParamSpan(edge: number): ArrayLike<number>;
  evaluateEdgeCurve(edge: number, t: number): ArrayLike<number>;
}

/** Whether `kernel` has every call {@link conservativeEdgeBounds} reads. */
export function canReadEdgeBounds(
  kernel: Partial<EdgeBoundsKernel>
): kernel is EdgeBoundsKernel {
  return (
    typeof kernel.getEdgeCurveType === 'function' &&
    typeof kernel.getEdgeNurbsData === 'function' &&
    typeof kernel.getEdgeVertices === 'function' &&
    typeof kernel.getEdgeParamSpan === 'function' &&
    typeof kernel.evaluateEdgeCurve === 'function'
  );
}

/** `[minX, minY, minZ, maxX, maxY, maxZ]`. */
export type Box = [number, number, number, number, number, number];

type Triple = readonly [number, number, number];

/** How far past an arc's end, in radians, an extreme still counts as on it. */
const ANGLE_SLACK = 1e-9;
/** How far past a Bézier piece's end, in its parameter, a root still counts. */
const PARAMETER_SLACK = 1e-9;
/**
 * How closely the fitted conic must reproduce the kernel's own points,
 * relative to the conic's size, to be believed.
 */
const FIT_TOLERANCE = 1e-9;
/** How closely the arc's ends must meet the edge's vertices, likewise. */
const END_TOLERANCE = 1e-7;
/** Rounding allowance on every bound, relative to its magnitude. */
const ROUNDING = 1e-12;
/**
 * The largest ratio between a Bézier piece's weights whose extremes are
 * read from the curve; a piece with weights further apart is bounded by its
 * control points.
 */
const WEIGHT_RANGE = 1e100;
/**
 * The floating-point allowance on a rational quadratic's extremes, in units
 * of `Number.EPSILON` times the piece's largest control coordinate along the
 * axis. The rounding the estimate can carry is at most 9 of these units (see
 * {@link quadraticAxisRange}); 32 leaves more than three times that.
 */
const PAD_UNITS = 32;
/**
 * The smallest scaled derivative coefficient whose digits are all kept: well
 * above the subnormal range, so every rounding in the root is relative.
 */
const SMALLEST_COEFFICIENT = 2 ** -970;
/**
 * Control coordinates all smaller than this could lose digits to underflow
 * in the products of the weighted average; such an axis is bounded by its
 * control points.
 */
const SMALLEST_COORDINATE = 1e-200;

export function emptyBox(): Box {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

export function growBox(box: Box, point: ArrayLike<number>): void {
  for (let axis = 0; axis < 3; axis += 1) {
    const value = point[axis]!;
    if (value < box[axis]!) box[axis] = value;
    if (value > box[axis + 3]!) box[axis + 3] = value;
  }
}

function finiteTriple(
  values: ArrayLike<number>,
  offset = 0
): [number, number, number] | null {
  const x = values[offset];
  const y = values[offset + 1];
  const z = values[offset + 2];
  return typeof x === 'number' &&
    typeof y === 'number' &&
    typeof z === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(z)
    ? [x, y, z]
    : null;
}

function padded(box: Box): Box | null {
  if (box.some((value) => !Number.isFinite(value))) return null;
  return box.map((value, side) => {
    const pad = ROUNDING * Math.max(1, Math.abs(value));
    return side < 3 ? value - pad : value + pad;
  }) as Box;
}

/** The edge's two vertex positions. */
function edgeEnds(
  kernel: EdgeBoundsKernel,
  edge: number
): [Triple, Triple] | null {
  const ends = kernel.getEdgeVertices(edge);
  if (ends.length !== 6) return null;
  const start = finiteTriple(ends, 0);
  const end = finiteTriple(ends, 3);
  return start && end ? [start, end] : null;
}

/** The edge's parameter span, ascending. */
function edgeSpan(
  kernel: EdgeBoundsKernel,
  edge: number
): [number, number] | null {
  const span = kernel.getEdgeParamSpan(edge);
  const from = span[0];
  const to = span[1];
  if (
    span.length !== 2 ||
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isFinite(from) ||
    !Number.isFinite(to)
  )
    return null;
  return from <= to ? [from, to] : [to, from];
}

const distance = (a: Triple, b: Triple): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * An analytic circle or ellipse arc: `centre + a cos t + b sin t` over the
 * edge's span, which is how Remus parameterises both.
 *
 * The centre and the two radii are read off three of the kernel's own
 * points, and the fit is then held against the kernel at four more
 * parameters of the span and against the edge's vertices, so a curve that
 * is not parameterised this way, or a span that does not describe the edge,
 * yields no bounds rather than wrong ones.
 */
function conicArcBounds(kernel: EdgeBoundsKernel, edge: number): Box | null {
  const span = edgeSpan(kernel, edge);
  const ends = edgeEnds(kernel, edge);
  if (!span || !ends) return null;
  const at = (t: number) => finiteTriple(kernel.evaluateEdgeCurve(edge, t));
  const zero = at(0);
  const quarter = at(Math.PI / 2);
  const half = at(Math.PI);
  if (!zero || !quarter || !half) return null;
  const centre: Triple = [
    (zero[0] + half[0]) / 2,
    (zero[1] + half[1]) / 2,
    (zero[2] + half[2]) / 2
  ];
  const a: Triple = [
    (zero[0] - half[0]) / 2,
    (zero[1] - half[1]) / 2,
    (zero[2] - half[2]) / 2
  ];
  const b: Triple = [
    quarter[0] - centre[0],
    quarter[1] - centre[1],
    quarter[2] - centre[2]
  ];
  const model = (t: number): Triple => {
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    return [
      centre[0] + a[0] * cos + b[0] * sin,
      centre[1] + a[1] * cos + b[1] * sin,
      centre[2] + a[2] * cos + b[2] * sin
    ];
  };
  const size = Math.max(
    1,
    Math.hypot(...centre),
    Math.hypot(...a),
    Math.hypot(...b)
  );
  const [from, to] = span;
  for (const fraction of [0, 0.3, 0.5, 1]) {
    const t = from + (to - from) * fraction;
    const point = at(t);
    if (!point || distance(point, model(t)) > FIT_TOLERANCE * size) return null;
  }
  const first = model(from);
  const last = model(to);
  const meets = (p: Triple, q: Triple) =>
    distance(p, q) <= END_TOLERANCE * size;
  if (
    !(meets(first, ends[0]) && meets(last, ends[1])) &&
    !(meets(first, ends[1]) && meets(last, ends[0]))
  )
    return null;

  const box = emptyBox();
  growBox(box, first);
  growBox(box, last);
  growBox(box, ends[0]);
  growBox(box, ends[1]);
  const turn = 2 * Math.PI;
  const whole = to - from >= turn - ANGLE_SLACK;
  /** Whether the angle `peak` (any turn of it) lies on the arc. */
  const onArc = (peak: number): boolean =>
    whole ||
    peak + turn * Math.ceil((from - ANGLE_SLACK - peak) / turn) <=
      to + ANGLE_SLACK;
  for (let axis = 0; axis < 3; axis += 1) {
    // a cos t + b sin t = reach · cos(t − peak): highest at `peak`, lowest
    // half a turn on. Either is the arc's extreme only where it is on it.
    const reach = Math.hypot(a[axis]!, b[axis]!);
    if (reach === 0) continue;
    const peak = Math.atan2(b[axis]!, a[axis]!);
    if (onArc(peak)) {
      box[axis + 3] = Math.max(box[axis + 3]!, centre[axis]! + reach);
    }
    if (onArc(peak + Math.PI)) {
      box[axis] = Math.min(box[axis]!, centre[axis]! - reach);
    }
  }
  return padded(box);
}

interface NurbsCurve {
  readonly degree: number;
  readonly knots: readonly number[];
  /** Flat `[x, y, z, …]`. */
  readonly points: readonly number[];
  readonly weights: readonly number[];
}

function numbers(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const flat = (value as unknown[]).flat();
  return flat.every(
    (entry): entry is number =>
      typeof entry === 'number' && Number.isFinite(entry)
  )
    ? flat
    : null;
}

function nurbsCurveOf(data: unknown): NurbsCurve | null {
  let record: unknown = data;
  if (typeof record === 'string') {
    try {
      record = JSON.parse(record);
    } catch {
      return null;
    }
  }
  if (!record || typeof record !== 'object') return null;
  const { degree, knots, controlPoints, weights } = record as Record<
    string,
    unknown
  >;
  const points = numbers(controlPoints);
  const knotVector = numbers(knots);
  if (
    typeof degree !== 'number' ||
    !Number.isInteger(degree) ||
    degree < 1 ||
    !points ||
    !knotVector ||
    points.length === 0 ||
    points.length % 3 !== 0
  )
    return null;
  const count = points.length / 3;
  // A curve without weights is polynomial: every weight is one.
  const given =
    weights === undefined || weights === null ? [] : numbers(weights);
  const weightVector =
    given && given.length === 0 ? new Array<number>(count).fill(1) : given;
  if (
    !weightVector ||
    weightVector.length !== count ||
    count < degree + 1 ||
    knotVector.length !== count + degree + 1 ||
    // A non-positive weight takes the curve out of its control hull.
    weightVector.some((weight) => !(weight > 0)) ||
    knotVector.some((knot, index) => index > 0 && knot < knotVector[index - 1]!)
  )
    return null;
  return { degree, knots: knotVector, points, weights: weightVector };
}

/**
 * The range one rational quadratic Bézier piece covers along one axis over
 * `[from, to]` of its own parameter s (0 to 1, u = 1 − s): a range the
 * piece cannot leave, and never wider than its control points.
 *
 * In the homogeneous parameter r = s / u a point of the piece is
 *
 *   f(r) = (w0 p0 + 2 w1 p1 r + w2 p2 r²) / D(r),  D(r) = w0 + 2 w1 r + w2 r²,
 *
 * the weighted average of the control coordinates with the positive weights
 * w0 u², 2 w1 s u, w2 s², read without the cancellation the power form
 * suffers near an end, where extreme weights put the whole bulge. Its
 * derivative is f'(r) = 2 Q(r) / D(r)², with
 *
 *   Q(r) = w1 w2 (p2 − p1) r² + w0 w2 (p2 − p0) r + w0 w1 (p1 − p0).
 *
 * Where p1 − p0 and p2 − p1 have one sign (or either is zero) every
 * coefficient of Q has that sign, so the piece is monotone along the axis
 * and its extremes are at the ends. Otherwise the outer coefficients have
 * opposite signs: Q has one positive root and one negative, its
 * discriminant b² − 4ac is a sum of two positive terms, and the stable
 * quadratic formula reads the positive root r* (the one interior extreme)
 * with no cancellation anywhere.
 *
 * The estimate is the larger (smaller) of the values at the two ends and at
 * the computed root. Its error against the true extreme, with M the largest
 * |p_i| along the axis and unit roundoff 𝐮 = ε / 2 (ε = Number.EPSILON):
 *
 * - Evaluating the average: normalising a weight and forming each basis
 *   weight are three roundings, a relative perturbation of the weights that
 *   moves the average by at most 3𝐮 · max |p_i − f| ≤ 6𝐮 M; the three-term
 *   sum of products, the positive denominator and the division add at most
 *   3𝐮 M, 2𝐮 M and 𝐮 M. Together ≤ 12𝐮 M = 6 ε M.
 * - An end s carries u = 1 − s, rounded (exact for s ≥ 1/2): a relative
 *   change of at most 𝐮 in r. D(r)² ≥ 4 w1 w2 r³ + 2 w0 w2 r² + 4 w0 w1 r,
 *   so |r Q(r)| ≤ 2M D(r)² and |r f'(r)| ≤ 4M: the value moves by at most
 *   4𝐮 M = 2 ε M.
 * - The root: each coefficient of Q carries at most five relative roundings
 *   (a weight, the difference, two products, the scaling), the root's
 *   relative condition number is at most 2 when the outer coefficients have
 *   opposite signs, and the formula and the conversion to (s, u) add about
 *   seven more: about 20𝐮 relative in r in all. As r* is an extreme,
 *   f'(r*) = 0, and |d²f / d(ln r)²| ≤ 24M by the same bounds on D, so the
 *   value at the computed root falls short by at most 12M (20𝐮)², far below
 *   ε M.
 * - Adding the pad rounds once more: at most 𝐮 (M + pad) < ε M.
 *
 * So the estimate is within 9 ε M of the true extreme, and the bound pads it
 * by {@link PAD_UNITS} ε M, then clamps it to the control points, which hold
 * the whole piece for positive weights. The ends are taken as the computed
 * parameters; the edge's own vertices are added by the caller.
 *
 * Where that analysis does not hold, the control points are the range:
 * weights further apart than {@link WEIGHT_RANGE}, coordinates so small that
 * products could underflow, a scaled coefficient of Q in or near the
 * subnormal range, or anything non-finite along the way (a difference, a
 * coefficient, the root or a value).
 */
function quadraticAxisRange(
  p0: number,
  p1: number,
  p2: number,
  w0: number,
  w1: number,
  w2: number,
  from: number,
  to: number
): [number, number] {
  const hull: [number, number] = [Math.min(p0, p1, p2), Math.max(p0, p1, p2)];
  const size = Math.max(Math.abs(p0), Math.abs(p1), Math.abs(p2));
  if (!(size >= SMALLEST_COORDINATE)) return hull;
  // A span the kernel's knots overflow (0 / Inf, Inf / Inf) is no span to
  // read the interior from.
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(from <= to)) {
    return hull;
  }
  /** The point at `s / u`, from two non-negative parts of the parameter. */
  const value = (s: number, u: number): number => {
    const b0 = w0 * u * u;
    const b1 = 2 * w1 * s * u;
    const b2 = w2 * s * s;
    return (b0 * p0 + b1 * p1 + b2 * p2) / (b0 + b1 + b2);
  };
  let low = Infinity;
  let high = -Infinity;
  const take = (reached: number): void => {
    // NaN fails both comparisons below; make it fail the final check.
    if (Number.isNaN(reached)) low = NaN;
    if (reached < low) low = reached;
    if (reached > high) high = reached;
  };
  take(value(from, 1 - from));
  take(value(to, 1 - to));
  const near = p1 - p0;
  const far = p2 - p1;
  const across = p2 - p0;
  if (
    !Number.isFinite(near) ||
    !Number.isFinite(far) ||
    !Number.isFinite(across)
  )
    return hull;
  if ((near < 0 && far > 0) || (near > 0 && far < 0)) {
    // a r² + b r + c, scaled so the largest coefficient is ±1.
    const rawA = w1 * w2 * far;
    const rawB = w0 * w2 * across;
    const rawC = w0 * w1 * near;
    const scale = Math.max(Math.abs(rawA), Math.abs(rawB), Math.abs(rawC));
    if (!Number.isFinite(scale) || scale === 0) return hull;
    const a = rawA / scale;
    const b = rawB / scale;
    const c = rawC / scale;
    if (
      !(Math.abs(a) >= SMALLEST_COEFFICIENT) ||
      !(Math.abs(c) >= SMALLEST_COEFFICIENT) ||
      (b !== 0 && !(Math.abs(b) >= SMALLEST_COEFFICIENT))
    )
      return hull;
    // a c < 0: both terms are positive, so nothing cancels.
    const discriminant = b * b - 4 * a * c;
    const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant)) / 2;
    // The roots' product c / a is negative: exactly one is positive.
    const r = q / a > 0 ? q / a : c / q;
    if (!(r > 0) || !Number.isFinite(r)) return hull;
    const s = r / (1 + r);
    // A root just past an end lies on the piece extended, which is still
    // inside the control points: reading it only widens the range.
    if (s >= from - PARAMETER_SLACK && s <= to + PARAMETER_SLACK) {
      take(value(s, 1 / (1 + r)));
    }
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return hull;
  const pad = PAD_UNITS * Number.EPSILON * size;
  return [Math.max(low - pad, hull[0]), Math.min(high + pad, hull[1])];
}

/**
 * The box of one rational quadratic Bézier piece over `[from, to]` of its
 * own parameter (0 to 1): each axis from {@link quadraticAxisRange}, or the
 * control points where the weights lie too far apart to read.
 */
export function rationalQuadraticBounds(
  points: readonly Triple[],
  weights: readonly number[],
  from = 0,
  to = 1
): Box {
  const top = Math.max(weights[0]!, weights[1]!, weights[2]!);
  const w0 = weights[0]! / top;
  const w1 = weights[1]! / top;
  const w2 = weights[2]! / top;
  const extremeWeights = !(Math.min(w0, w1, w2) >= 1 / WEIGHT_RANGE);
  const box = emptyBox();
  for (let axis = 0; axis < 3; axis += 1) {
    const p0 = points[0]![axis]!;
    const p1 = points[1]![axis]!;
    const p2 = points[2]![axis]!;
    const [low, high] = extremeWeights
      ? [Math.min(p0, p1, p2), Math.max(p0, p1, p2)]
      : quadraticAxisRange(p0, p1, p2, w0, w1, w2, from, to);
    box[axis] = low;
    box[axis + 3] = high;
  }
  return box;
}

/**
 * Whether a degree 2 curve is a chain of Bézier pieces: clamped ends and
 * every interior knot doubled, so piece `i` owns control points 2i to 2i+2.
 * That is how the kernel stores every arc and full conic.
 */
function quadraticPieces(curve: NurbsCurve): [number, number][] | null {
  if (curve.degree !== 2) return null;
  const { knots } = curve;
  const count = curve.points.length / 3;
  if ((count - 1) % 2 !== 0) return null;
  const pieces: [number, number][] = [];
  for (let piece = 0; piece < (count - 1) / 2; piece += 1) {
    // Piece i runs from knot 2i+1 (= 2i+2) to knot 2i+3 (= 2i+4); the first
    // and the last knot repeat a third time to clamp the ends.
    const start = knots[2 * piece + 1]!;
    const end = knots[2 * piece + 3]!;
    if (
      knots[2 * piece + 2] !== start ||
      knots[2 * piece + 4] !== end ||
      !(end > start)
    )
      return null;
    pieces.push([start, end]);
  }
  return knots[0] === pieces[0]![0] && knots.at(-1) === pieces.at(-1)![1]
    ? pieces
    : null;
}

/** A NURBS-stored edge, over the part of the curve its span covers. */
function nurbsEdgeBounds(
  kernel: EdgeBoundsKernel,
  edge: number,
  curve: NurbsCurve
): Box | null {
  const { degree, knots, points, weights } = curve;
  const count = points.length / 3;
  const domain: [number, number] = [knots[degree]!, knots[count]!];
  // The span the edge covers, or the whole curve where the span is not a
  // plain sub-range of the domain (a closed edge that wraps, or no span).
  const read = edgeSpan(kernel, edge);
  const span: [number, number] =
    read && read[0] >= domain[0] && read[1] <= domain[1] && read[0] < read[1]
      ? read
      : domain;
  const box = emptyBox();
  const point = (index: number): Triple => [
    points[3 * index]!,
    points[3 * index + 1]!,
    points[3 * index + 2]!
  ];
  const pieces = quadraticPieces(curve);
  if (pieces) {
    pieces.forEach(([start, end], piece) => {
      const from = Math.max(span[0], start);
      const to = Math.min(span[1], end);
      if (!(from <= to)) return;
      // A piece too wide for a double (knots near ±1e308) gives no span to
      // read the interior from: NaN makes the piece read its control points.
      const width = end - start;
      const readable = Number.isFinite(width) && width > 0;
      const bounds = rationalQuadraticBounds(
        [point(2 * piece), point(2 * piece + 1), point(2 * piece + 2)],
        weights.slice(2 * piece, 2 * piece + 3),
        readable ? (from - start) / width : NaN,
        readable ? (to - start) / width : NaN
      );
      growBox(box, bounds.slice(0, 3));
      growBox(box, bounds.slice(3));
    });
  } else {
    // Control point i acts on [knot i, knot i+degree+1]; the curve over the
    // span lies in the hull of the points that act on some of it.
    for (let index = 0; index < count; index += 1) {
      if (knots[index]! <= span[1] && knots[index + degree + 1]! >= span[0]) {
        growBox(box, point(index));
      }
    }
  }
  // The vertices are on the edge whatever the curve says of its ends.
  const ends = edgeEnds(kernel, edge);
  if (!ends) return null;
  growBox(box, ends[0]);
  growBox(box, ends[1]);
  return padded(box);
}

/**
 * A box the trimmed edge cannot leave, or null when its curve cannot be
 * read exactly (see the module comment).
 */
export function conservativeEdgeBounds(
  kernel: EdgeBoundsKernel,
  edge: number
): Box | null {
  try {
    const stored = kernel.getEdgeNurbsData(edge);
    if (stored !== null && stored !== undefined) {
      const curve = nurbsCurveOf(stored);
      return curve ? nurbsEdgeBounds(kernel, edge, curve) : null;
    }
    switch (kernel.getEdgeCurveType(edge)) {
      case 'LINE': {
        const ends = edgeEnds(kernel, edge);
        if (!ends) return null;
        const box = emptyBox();
        growBox(box, ends[0]);
        growBox(box, ends[1]);
        return padded(box);
      }
      case 'CIRCLE':
      case 'ELLIPSE':
        return conicArcBounds(kernel, edge);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
