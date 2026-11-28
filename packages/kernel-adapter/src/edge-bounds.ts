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
 * - an edge stored as a NURBS curve, from the exact extremes of each
 *   rational quadratic Bézier piece (every conic arc the kernel stores this
 *   way is one), and from its control points otherwise, or wherever a
 *   piece's weights lie too far apart to read its extremes reliably: a
 *   curve with positive weights lies in the convex hull of the control
 *   points that act on its span.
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
 * read from the roots; a piece with weights further apart is bounded by its
 * control points.
 */
const WEIGHT_RANGE = 1e100;
/** The smallest coefficient, beside the largest, still trusted. */
const UNDERFLOW = 1e-150;
/**
 * A discriminant this small beside its terms is read as a double root:
 * rounding of at most a few units in the last place could move such roots
 * by more than a part in 1e10.
 */
const DOUBLE_ROOT = 1e-6;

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
 * The extremes of one rational quadratic Bézier piece over `[from, to]` of
 * its own parameter (0 to 1), added to `box`.
 *
 * The piece is read in its homogeneous parameter `r = s / (1 − s)`, where a
 * point is the weighted average of the control points with weights
 * `w0 u², 2 w1 s u, w2 s²` (u = 1 − s). All three are positive, so a point
 * is read without the cancellation the power form suffers near an end of
 * the piece, where a small end weight puts the whole bulge of the curve
 * within a millionth of the parameter of that end. Along an axis the
 * derivative's numerator is, in the same basis,
 *
 *   w0 w1 (P1 − P0) u² + w0 w2 (P2 − P0) s u + w1 w2 (P2 − P1) s²,
 *
 * a quadratic in r whose coefficients carry no cancellation of their own,
 * so its positive roots (the interior extremes) are found to a few units in
 * the last place by the stable quadratic formula: exact for every conic.
 *
 * Where the roots cannot be trusted that far (weights further apart than
 * {@link WEIGHT_RANGE}, coefficients lost to underflow, or two roots so
 * close that rounding can move them apart) the axis is bounded by the
 * piece's control points instead, which hold the whole piece for positive
 * weights: looser, never short.
 */
function growByQuadraticPiece(
  box: Box,
  points: readonly Triple[],
  weights: readonly number[],
  from: number,
  to: number
): void {
  const top = Math.max(weights[0]!, weights[1]!, weights[2]!);
  const w0 = weights[0]! / top;
  const w1 = weights[1]! / top;
  const w2 = weights[2]! / top;
  const extremeWeights = Math.min(w0, w1, w2) < 1 / WEIGHT_RANGE;
  const reach = (axis: number, value: number): void => {
    if (value < box[axis]!) box[axis] = value;
    if (value > box[axis + 3]!) box[axis + 3] = value;
  };
  for (let axis = 0; axis < 3; axis += 1) {
    const p0 = points[0]![axis]!;
    const p1 = points[1]![axis]!;
    const p2 = points[2]![axis]!;
    const hull = (): void => {
      reach(axis, p0);
      reach(axis, p1);
      reach(axis, p2);
    };
    if (extremeWeights) {
      hull();
      continue;
    }
    /** The point at `s / u`, from two positive parts of the parameter. */
    const value = (s: number, u: number): number => {
      const b0 = w0 * u * u;
      const b1 = 2 * w1 * s * u;
      const b2 = w2 * s * s;
      return (b0 * p0 + b1 * p1 + b2 * p2) / (b0 + b1 + b2);
    };
    const ends = [from, to].map((s) => value(s, 1 - s));
    if (!ends.every(Number.isFinite)) {
      hull();
      continue;
    }
    ends.forEach((end) => reach(axis, end));
    const near = p1 - p0;
    const across = p2 - p0;
    const far = p2 - p1;
    // a r² + b r + c, with r = s / u.
    const rawA = w1 * w2 * far;
    const rawB = w0 * w2 * across;
    const rawC = w0 * w1 * near;
    const scale = Math.max(Math.abs(rawA), Math.abs(rawB), Math.abs(rawC));
    /** A coefficient too small beside the others to keep its digits. */
    const lost = (coefficient: number, difference: number): boolean =>
      difference !== 0 && !(Math.abs(coefficient) >= UNDERFLOW * scale);
    if (scale === 0) {
      // Constant along this axis, unless underflow emptied every term.
      if (near !== 0 || across !== 0 || far !== 0) hull();
      continue;
    }
    if (lost(rawA, far) || lost(rawB, across) || lost(rawC, near)) {
      hull();
      continue;
    }
    const a = rawA / scale;
    const b = rawB / scale;
    const c = rawC / scale;
    const roots: number[] = [];
    if (a === 0) {
      if (b !== 0) roots.push(-c / b);
    } else {
      const discriminant = b * b - 4 * a * c;
      if (
        Math.abs(discriminant) <=
        DOUBLE_ROOT * (b * b + 4 * Math.abs(a * c))
      ) {
        // Two roots rounding cannot tell apart. Where they lie on the piece
        // the extreme between them is not read: the hull holds it.
        if (b === 0 || -b / a > 0) {
          hull();
          continue;
        }
      } else if (discriminant > 0) {
        // The form that does not cancel, whichever sign b has.
        const root = Math.sqrt(discriminant);
        const q = -(b + (b < 0 ? -root : root)) / 2;
        roots.push(q / a, c / q);
      }
    }
    for (const r of roots) {
      if (!(r > 0)) continue;
      const s = r === Infinity ? 1 : r / (1 + r);
      const u = r === Infinity ? 0 : 1 / (1 + r);
      if (!(s >= from - PARAMETER_SLACK && s <= to + PARAMETER_SLACK)) continue;
      // Read at the root itself, not clamped to the span: a root just past
      // an end lies on the curve extended, which only widens the box.
      const reached = value(s, u);
      if (Number.isFinite(reached)) reach(axis, reached);
      else hull();
    }
  }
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
      growByQuadraticPiece(
        box,
        [point(2 * piece), point(2 * piece + 1), point(2 * piece + 2)],
        weights.slice(2 * piece, 2 * piece + 3),
        (from - start) / (end - start),
        (to - start) / (end - start)
      );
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
