/**
 * Whether the turns of an in-place helical sweep clear one another, decided
 * from the profile's own curves.
 *
 * A screw about an axis carries the point at radius `r`, height `z` and
 * angle `φ` to `r`, `z + pitch·θ/2π`, `φ + θ`. In the coordinates
 * `(r, h = z − pitch·φ/2π)` every point of the profile keeps its place as it
 * turns, and one full turn moves it by exactly one pitch in `h`: after a
 * turn the profile is back in the half-plane it started in, a pitch further
 * along the axis. So a coil of a full turn or more runs into itself exactly
 * when the profile, drawn in `(r, h)`, meets its own copy moved one pitch
 * along `h`. For a profile in a plane through the axis `φ` is constant and
 * `(r, h)` is simply that plane.
 *
 * Two copies of one region cannot sit one inside the other, so they meet
 * exactly when their boundaries do. The test below is therefore a distance
 * between curves: every boundary curve against every boundary curve moved
 * one pitch. Copies that only touch are refused too, since two turns meeting
 * along a curve are not a solid.
 *
 * It is not the profile's height that a turn must clear. A slanted ellipse
 * 5.5 mm from its lowest point to its highest, but with no line along the
 * axis running more than 1.45 mm inside it, clears itself at a 1.5 mm pitch;
 * and a profile's height read from points sampled on its curves comes up
 * short wherever the highest point falls between them. The kernel's own
 * check (`helicalSweepInPlace` refuses "coils would overlap") reads the
 * height that way, and on a Ø3 mm circle it made 2.9938 mm, so a one-turn
 * coil at a 2.997 mm pitch was built with its end caps overlapping in one
 * plane (issue #2188). The builder asks here before it asks the kernel.
 *
 * Nothing here is bounded from sampled points. Every curve is read as the
 * kernel's exact NURBS form (a line, a circle and an ellipse included) and
 * cut at its knots into Bézier pieces, and a piece with positive weights
 * lies inside the convex hull of its control points. All that is said of a
 * piece (the box it lies in, how far it stands off its chord, the arc it
 * covers about the axis) is said of that hull, so a peak however narrow is
 * inside the bound that discards a pair. A curve read at a fixed number of
 * points to each knot span instead passed a 0.02 mm peak between two of
 * them.
 */
import { geometryTolerance } from '@openzcad/geometry';
import type { RemusKernel } from './remus-runtime';

type Triple = readonly [number, number, number];
/** A point of the profile in `(r, h)`. */
type Point = readonly [number, number];

/** The part of the kernel this module reads, so a test can supply a double. */
export type HelicalClearanceKernel = Pick<
  RemusKernel,
  | 'getFaceEdges'
  | 'getEdgeParamSpan'
  | 'evaluateEdgeCurve'
  | 'getNurbsCurveData'
>;

export interface HelicalClearanceOptions {
  /** Steps allowed before the check gives up and refuses. */
  maxWork?: number;
  /** Filled with the steps the check took, whatever it answered. */
  stats?: { work: number };
}

const TAU = 2 * Math.PI;
/**
 * Steps the whole check may take: every curve piece made, from the first
 * read of an edge on, every grouping of pieces and every pair compared. A
 * profile not settled within it is refused, never passed. Curves that cross
 * or clear are settled in a few hundred steps; only curves running alongside
 * one another within a hair of the tolerance over a long stretch come near.
 */
const MAX_WORK = 2_000_000;
/** A piece this close to its chord, as a share of the tolerance, is its chord. */
const FLAT_SHARE = 1e-3;
/** No piece of a Bézier span is halved more often than this. */
const MAX_HALVINGS = 40;
/** Halvings allowed in finding pieces that keep off the axis. */
const MAX_FIRST_HALVINGS = 30;
/** The least arc round the axis a profile must leave empty, in radians. */
const MIN_EMPTY_ARC = 1e-3;
/** The widest arc round the axis one first piece's control points may span. */
const MAX_SECTOR = Math.PI / 4;
/** How far that arc may reach beyond the piece's own two ends. */
const MAX_SECTOR_EXCESS = 1e-4;
const MAX_DEGREE = 64;

/** The check ran out of the work it is allowed. */
class WorkExceeded extends Error {}

interface Budget {
  work: number;
  limit: number;
}

function spend(budget: Budget, steps = 1): void {
  budget.work += steps;
  if (budget.work > budget.limit) throw new WorkExceeded();
}

function dot(a: Triple, b: Triple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Triple, b: Triple): Triple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

/** An angle difference brought into (−π, π]. */
function wrapped(angle: number): number {
  const turned = angle - TAU * Math.round(angle / TAU);
  return turned <= -Math.PI ? turned + TAU : turned;
}

/** From the point `p` to the nearest point of the segment `a`–`b`. */
function pointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const along =
    length2 > 0
      ? Math.min(
          1,
          Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)
        )
      : 0;
  return Math.hypot(p[0] - (a[0] + dx * along), p[1] - (a[1] + dy * along));
}

/** The same in space. */
function pointToSegment3(p: Triple, a: Triple, b: Triple): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const length2 = dx * dx + dy * dy + dz * dz;
  const along =
    length2 > 0
      ? Math.min(
          1,
          Math.max(
            0,
            ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) /
              length2
          )
        )
      : 0;
  return Math.hypot(
    p[0] - (a[0] + dx * along),
    p[1] - (a[1] + dy * along),
    p[2] - (a[2] + dz * along)
  );
}

/** Which side of the line `a`→`b` the point `p` lies on. */
function side(a: Point, b: Point, p: Point): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

/** Between the segments `a0`–`a1` and `b0`–`b1`: zero where they cross. */
function segmentDistance(a0: Point, a1: Point, b0: Point, b1: Point): number {
  const b0Side = side(a0, a1, b0);
  const b1Side = side(a0, a1, b1);
  const a0Side = side(b0, b1, a0);
  const a1Side = side(b0, b1, a1);
  if (
    ((b0Side > 0 && b1Side < 0) || (b0Side < 0 && b1Side > 0)) &&
    ((a0Side > 0 && a1Side < 0) || (a0Side < 0 && a1Side > 0))
  ) {
    return 0;
  }
  // Segments that do not cross are nearest at an end of one of them; ends
  // that only graze the other segment come out here as a distance near zero.
  return Math.min(
    pointToSegment(a0, b0, b1),
    pointToSegment(a1, b0, b1),
    pointToSegment(b0, a0, a1),
    pointToSegment(b1, a0, a1)
  );
}

/**
 * The control points of one Bézier piece, four numbers each: the point about
 * the axis (`x` and `y` square to it, `z` along it) times its weight, then
 * the weight. Every weight is positive, so the piece lies in the convex hull
 * of the points themselves.
 */
type Poles = Float64Array;

/** The point at control point `index`. */
function poleAt(poles: Poles, index: number): Triple {
  const w = poles[4 * index + 3]!;
  return [
    poles[4 * index]! / w,
    poles[4 * index + 1]! / w,
    poles[4 * index + 2]! / w
  ];
}

/** The piece's two halves, by de Casteljau's construction at the middle. */
function halved(poles: Poles): [Poles, Poles] {
  const count = poles.length / 4;
  const left = new Float64Array(poles.length);
  const right = new Float64Array(poles.length);
  const level = Float64Array.from(poles);
  for (let step = 0; step < count; step += 1) {
    const last = count - 1 - step;
    left.set(level.subarray(0, 4), 4 * step);
    right.set(level.subarray(4 * last, 4 * last + 4), 4 * last);
    for (let index = 0; index < 4 * last; index += 1) {
      level[index] = (level[index]! + level[index + 4]!) / 2;
    }
  }
  return [left, right];
}

/** How far the control points stand off the chord between the two ends. */
function chordDeviation(poles: Poles): number {
  const count = poles.length / 4;
  const from = poleAt(poles, 0);
  const to = poleAt(poles, count - 1);
  let deviation = 0;
  for (let index = 1; index + 1 < count; index += 1) {
    deviation = Math.max(
      deviation,
      pointToSegment3(poleAt(poles, index), from, to)
    );
  }
  return deviation;
}

/** An edge's curve as the kernel holds it, about the axis. */
interface EdgeCurve {
  degree: number;
  knots: number[];
  /** Every control point, as in {@link Poles}. */
  poles: Float64Array;
}

/**
 * The Bézier pieces of the curve between the parameters `low` and `high`,
 * one to each knot span. A control point of a piece is the curve's polar
 * form at the span's two ends, each taken some number of times, which de
 * Boor's construction evaluates from the span's own control points.
 */
function bezierPieces(
  curve: EdgeCurve,
  low: number,
  high: number,
  budget: Budget
): Poles[] {
  const { degree, knots, poles } = curve;
  const count = poles.length / 4;
  const pieces: Poles[] = [];
  const local = new Float64Array(4 * (degree + 1));
  for (let span = degree; span < count; span += 1) {
    const from = Math.max(knots[span]!, low);
    const to = Math.min(knots[span + 1]!, high);
    if (!(to > from)) continue;
    spend(budget, degree + 1);
    const piece = new Float64Array(4 * (degree + 1));
    for (let point = 0; point <= degree; point += 1) {
      local.set(poles.subarray(4 * (span - degree), 4 * (span + 1)));
      for (let round = 1; round <= degree; round += 1) {
        const at = round <= degree - point ? from : to;
        for (let index = degree; index >= round; index -= 1) {
          const knot = span - degree + index;
          const alpha =
            (at - knots[knot]!) /
            (knots[knot + degree - round + 1]! - knots[knot]!);
          for (let part = 0; part < 4; part += 1) {
            local[4 * index + part] =
              (1 - alpha) * local[4 * (index - 1) + part]! +
              alpha * local[4 * index + part]!;
          }
        }
      }
      piece.set(local.subarray(4 * degree, 4 * degree + 4), 4 * point);
    }
    pieces.push(piece);
  }
  return pieces;
}

/**
 * Whether the curve made of `pieces` passes within `tolerance` of the point.
 * A piece is no nearer than its chord less what its control points stand
 * off that chord, and reaches every point of the chord to within as much.
 */
function onCurve(
  pieces: readonly Poles[],
  point: Triple,
  tolerance: number,
  budget: Budget
): boolean {
  const stack = pieces.map((poles) => ({ poles, halvings: 0 }));
  for (let piece = stack.pop(); piece; piece = stack.pop()) {
    spend(budget);
    const { poles, halvings } = piece;
    const deviation = chordDeviation(poles);
    const chord = pointToSegment3(
      point,
      poleAt(poles, 0),
      poleAt(poles, poles.length / 4 - 1)
    );
    if (!(chord - deviation <= tolerance)) continue;
    if (deviation <= tolerance || halvings >= MAX_HALVINGS) return true;
    for (const half of halved(poles)) {
      stack.push({ poles: half, halvings: halvings + 1 });
    }
  }
  return false;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The edge's curve as the kernel wrote it, in the model's coordinates. */
function parsedCurve(text: string): {
  degree: number;
  knots: number[];
  points: Triple[];
  weights: number[];
} {
  const data = JSON.parse(text) as {
    degree?: unknown;
    knots?: unknown;
    controlPoints?: unknown;
    weights?: unknown;
  };
  const { degree, knots, controlPoints, weights } = data;
  if (
    typeof degree !== 'number' ||
    !Number.isInteger(degree) ||
    degree < 1 ||
    degree > MAX_DEGREE ||
    !Array.isArray(knots) ||
    !Array.isArray(controlPoints) ||
    !Array.isArray(weights) ||
    controlPoints.length <= degree ||
    weights.length !== controlPoints.length ||
    knots.length !== controlPoints.length + degree + 1 ||
    !knots.every(finite) ||
    knots.some((knot, index) => index > 0 && knot < knots[index - 1]!) ||
    // The hull of the control points holds the curve only for weights
    // above zero.
    !weights.every((weight) => finite(weight) && weight > 0) ||
    !controlPoints.every(
      (point) =>
        Array.isArray(point) && point.length === 3 && point.every(finite)
    )
  ) {
    throw new Error('unreadable curve');
  }
  return {
    degree,
    knots,
    points: controlPoints as Triple[],
    weights: weights as number[]
  };
}

/**
 * The profile face's boundary about `axis` (a unit vector) through `origin`,
 * as Bézier pieces, with the tolerance its own size sets.
 *
 * `getNurbsCurveData` gives the exact curve of the edge alone: a trimmed arc
 * comes as that arc. That is checked, not taken on trust. The pieces are
 * kept only if they run between the two ends the kernel evaluates the edge
 * at and pass through its middle; a B-spline given whole for an edge that
 * covers part of it is cut to the edge's own parameter span. An edge that
 * agrees neither way is not read.
 */
function profilePieces(
  kernel: HelicalClearanceKernel,
  face: number,
  origin: Triple,
  axis: Triple,
  budget: Budget
): { pieces: Poles[]; tolerance: number } {
  const edges = [...new Set(Array.from(kernel.getFaceEdges(face)))];
  if (edges.length === 0) throw new Error('no boundary');

  // Any frame square to the axis serves; the angle is read from `u` toward
  // `v`, the way the kernel turns (right-handed about the axis).
  const least = [0, 1, 2].reduce((a, b) =>
    Math.abs(axis[a]!) <= Math.abs(axis[b]!) ? a : b
  );
  const square = cross(axis, [
    least === 0 ? 1 : 0,
    least === 1 ? 1 : 0,
    least === 2 ? 1 : 0
  ]);
  const length = Math.hypot(square[0], square[1], square[2]);
  if (!(length > 0)) throw new Error('unreadable axis');
  const u: Triple = [
    square[0] / length,
    square[1] / length,
    square[2] / length
  ];
  const v = cross(axis, u);

  spend(budget, edges.length);
  const curves = edges.map((edge) => ({
    edge,
    ...parsedCurve(kernel.getNurbsCurveData(edge))
  }));

  // Points are counted from one of the profile's own, so that a profile far
  // along the axis from `origin` keeps every place of its shape. Where that
  // point stands from the axis is added back whole; how high it stands is
  // not, since a height common to the whole profile moves nothing against
  // anything else.
  const anchor = curves[0]!.points[0]!;
  const out: Triple = [
    anchor[0] - origin[0],
    anchor[1] - origin[1],
    anchor[2] - origin[2]
  ];
  const outU = dot(out, u);
  const outV = dot(out, v);
  const placed = (point: ArrayLike<number>): Triple => {
    const offset: Triple = [
      point[0]! - anchor[0],
      point[1]! - anchor[1],
      point[2]! - anchor[2]
    ];
    return [dot(offset, u) + outU, dot(offset, v) + outV, dot(offset, axis)];
  };

  // The profile's own size sets the tolerance: wherever the axis is taken
  // from, and however far from the model's origin the profile sits, two
  // turns of it are as near or as far apart.
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  let reach = 0;
  for (const curve of curves) {
    spend(budget, curve.points.length);
    for (const point of curve.points) {
      for (let part = 0; part < 3; part += 1) {
        low[part] = Math.min(low[part]!, point[part]!);
        high[part] = Math.max(high[part]!, point[part]!);
        reach = Math.max(
          reach,
          Math.abs(point[part]!),
          Math.abs(point[part]! - origin[part]!)
        );
      }
    }
  }
  const tolerance = geometryTolerance(
    Math.hypot(high[0]! - low[0]!, high[1]! - low[1]!, high[2]! - low[2]!)
  );
  // Whether two readings of one curve agree is a matter of the numbers they
  // are written in, which do lose places far from where they are counted
  // from.
  const agreement = geometryTolerance(reach);

  const pieces: Poles[] = [];
  for (const curve of curves) {
    const { edge, degree, knots, points, weights } = curve;
    const poles = new Float64Array(4 * points.length);
    points.forEach((point, index) => {
      const [x, y, z] = placed(point);
      const weight = weights[index]!;
      poles.set([x * weight, y * weight, z * weight, weight], 4 * index);
    });
    const [t0, t1] = Array.from(kernel.getEdgeParamSpan(edge));
    if (!finite(t0) || !finite(t1) || t0 === t1) {
      throw new Error('unreadable edge');
    }
    const ends = [t0, t1].map((t) => placed(kernel.evaluateEdgeCurve(edge, t)));
    const middle = placed(kernel.evaluateEdgeCurve(edge, (t0 + t1) / 2));
    if (![...ends, middle].every((point) => point.every(finite))) {
      throw new Error('unreadable edge');
    }
    const apart = (a: Triple, b: Triple) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const domain: [number, number] = [knots[degree]!, knots[points.length]!];
    const span: [number, number] = [Math.min(t0, t1), Math.max(t0, t1)];
    const ranges =
      span[0] >= domain[0] &&
      span[1] <= domain[1] &&
      (span[0] > domain[0] || span[1] < domain[1])
        ? [domain, span]
        : [domain];
    const own = ranges
      .map((range) =>
        bezierPieces({ degree, knots, poles }, range[0], range[1], budget)
      )
      .find((cut) => {
        if (cut.length === 0) return false;
        const first = poleAt(cut[0]!, 0);
        const last = poleAt(cut.at(-1)!, degree);
        return (
          ((apart(first, ends[0]!) <= agreement &&
            apart(last, ends[1]!) <= agreement) ||
            (apart(first, ends[1]!) <= agreement &&
              apart(last, ends[0]!) <= agreement)) &&
          onCurve(cut, middle, agreement, budget)
        );
      });
    if (!own) throw new Error('unreadable edge');
    pieces.push(...own);
  }
  return { pieces, tolerance };
}

/**
 * The arc about the axis a piece's control points span, in radians from the
 * frame's `u`, read on from the first of them; or null when they do not lie
 * within a half turn of one another clear of the axis, so that their hull
 * might hold it. `excess` is how far the arc reaches beyond the piece's own
 * two ends.
 */
function sectorOf(
  poles: Poles,
  onAxis: number
): { low: number; high: number; excess: number } | null {
  const count = poles.length / 4;
  let first = 0;
  let last = 0;
  let low = Infinity;
  let high = -Infinity;
  for (let index = 0; index < count; index += 1) {
    const [x, y] = poleAt(poles, index);
    if (!(Math.hypot(x, y) > onAxis)) return null;
    const raw = Math.atan2(y, x);
    const angle = index === 0 ? raw : first + wrapped(raw - first);
    if (index === 0) first = angle;
    last = angle;
    low = Math.min(low, angle);
    high = Math.max(high, angle);
  }
  if (!(high - low < Math.PI)) return null;
  return {
    low,
    high,
    excess: high - Math.max(first, last) + (Math.min(first, last) - low)
  };
}

/** The box in `(r, h)` a stretch of the boundary lies in. */
interface Box {
  rMin: number;
  rMax: number;
  hMin: number;
  hMax: number;
}

/**
 * One Bézier piece of a boundary curve in `(r, h)`, both ends included: its
 * chord, and a bound on how far the curve stands off that chord.
 */
interface Piece extends Box {
  poles: Poles;
  halvings: number;
  from: Point;
  to: Point;
  deviation: number;
  halves: [Piece, Piece] | null;
}

/** Several pieces, in two parts. */
interface Group extends Box {
  poles: null;
  parts: [Node, Node];
}

type Node = Piece | Group;

/**
 * The piece in `(r, h = z − lead·φ)`, the angle `φ` read within half a turn
 * of `centre`.
 *
 * The curve lies in the hull `H` of its control points `P`, which spans an
 * arc of width `W` about the axis and keeps `ρ = min|P|·cos(W/2)` or more
 * from it. A point `X` of `H` is within `d = max dist(P, chord)` of some
 * point `Y` of the chord in space, and along the straight line from `Y` to
 * `X` the point's place in `(r, h)` moves by no more than `d + |lead|·T/ρ`,
 * `T` bounding the part of `X − Y` that runs round the axis: no more than
 * `d`, and no more than the hull's width across its middle half-plane plus
 * `d·sin(W/2)`. The chord, a straight line in space, bows in `(r, h)` by an
 * eighth of its second derivative there, which its own turning about the
 * axis `τ = |v × A|/ρ` (for the chord `v` from the end `A`, both taken
 * square to the axis) bounds as `τ²/ρ + 2|lead|·|v|·τ/ρ²`. The curve stands
 * off the chord between its two ends in `(r, h)` by no more than the sum.
 *
 * In a plane through the axis `W`, `T` and `τ` vanish and the bound is `d`,
 * that of the plane curve itself; a straight side there has none.
 */
function pieceOf(
  poles: Poles,
  halvings: number,
  lead: number,
  centre: number
): Piece {
  const count = poles.length / 4;
  let radiusMin = Infinity;
  let radiusMax = 0;
  let angleMin = Infinity;
  let angleMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  let angleFrom = 0;
  let angleTo = 0;
  for (let index = 0; index < count; index += 1) {
    const [x, y, z] = poleAt(poles, index);
    const radius = Math.hypot(x, y);
    const angle = centre + wrapped(Math.atan2(y, x) - centre);
    if (index === 0) angleFrom = angle;
    angleTo = angle;
    radiusMin = Math.min(radiusMin, radius);
    radiusMax = Math.max(radiusMax, radius);
    angleMin = Math.min(angleMin, angle);
    angleMax = Math.max(angleMax, angle);
    zMin = Math.min(zMin, z);
    zMax = Math.max(zMax, z);
  }
  const width = angleMax - angleMin;
  const clear = radiusMin * Math.cos(width / 2);
  if (!(clear > 0) || !(width < Math.PI / 2) || !Number.isFinite(radiusMax)) {
    throw new Error('unreadable curve');
  }

  const start = poleAt(poles, 0);
  const end = poleAt(poles, count - 1);
  const off = chordDeviation(poles);
  const middle = (angleMin + angleMax) / 2;
  let acrossMin = Infinity;
  let acrossMax = -Infinity;
  for (let index = 0; index < count; index += 1) {
    const [x, y] = poleAt(poles, index);
    const across = y * Math.cos(middle) - x * Math.sin(middle);
    acrossMin = Math.min(acrossMin, across);
    acrossMax = Math.max(acrossMax, across);
  }
  const round = Math.min(
    off,
    acrossMax - acrossMin + off * Math.sin(width / 2)
  );
  const vx = end[0] - start[0];
  const vy = end[1] - start[1];
  const run = Math.hypot(vx, vy);
  const turning = Math.min(
    run,
    Math.abs(vx * start[1] - vy * start[0]) / clear
  );
  const steep = Math.abs(lead);
  const deviation =
    off +
    (steep * round) / clear +
    ((turning * turning) / clear +
      (2 * steep * run * turning) / (clear * clear)) /
      8;
  if (!Number.isFinite(deviation)) throw new Error('unreadable curve');

  const from: Point = [
    Math.hypot(start[0], start[1]),
    start[2] - lead * angleFrom
  ];
  const to: Point = [Math.hypot(end[0], end[1]), end[2] - lead * angleTo];
  const turned = [lead * angleMin, lead * angleMax];
  // Both boxes hold the curve: the hull's own, and the chord's grown by the
  // deviation.
  return {
    poles,
    halvings,
    from,
    to,
    deviation,
    rMin: Math.max(clear, Math.min(from[0], to[0]) - deviation),
    rMax: Math.min(radiusMax, Math.max(from[0], to[0]) + deviation),
    hMin: Math.max(
      zMin - Math.max(...turned),
      Math.min(from[1], to[1]) - deviation
    ),
    hMax: Math.min(
      zMax - Math.min(...turned),
      Math.max(from[1], to[1]) + deviation
    ),
    halves: null
  };
}

/**
 * The pieces as one tree, each group split across its longer side, so that
 * whole stretches of the boundary clear of one another are dropped at once.
 */
function grouped(nodes: Node[], budget: Budget): Node {
  if (nodes.length === 1) return nodes[0]!;
  spend(budget, nodes.length);
  const box: Box = {
    rMin: Infinity,
    rMax: -Infinity,
    hMin: Infinity,
    hMax: -Infinity
  };
  for (const node of nodes) {
    box.rMin = Math.min(box.rMin, node.rMin);
    box.rMax = Math.max(box.rMax, node.rMax);
    box.hMin = Math.min(box.hMin, node.hMin);
    box.hMax = Math.max(box.hMax, node.hMax);
  }
  const sorted =
    box.rMax - box.rMin >= box.hMax - box.hMin
      ? nodes.sort((a, b) => a.rMin + a.rMax - (b.rMin + b.rMax))
      : nodes.sort((a, b) => a.hMin + a.hMax - (b.hMin + b.hMax));
  const half = sorted.length >> 1;
  return {
    ...box,
    poles: null,
    parts: [
      grouped(sorted.slice(0, half), budget),
      grouped(sorted.slice(half), budget)
    ]
  };
}

/**
 * Whether the boundary comes within `tolerance` of its own copy moved
 * `shift` along `h`: true where they cross, touch or pass within the
 * tolerance.
 *
 * Each pair of pieces is bounded from below by the distance between its
 * chords less what the curves stand off them. A pair bounded clear is
 * dropped; a pair of pieces flat enough to be their chords is decided by the
 * chords; any other pair is halved along its more curved piece. Every piece
 * holds both its ends, so no stretch of a curve, and no join between two
 * curves, is left unread. The search starts from the whole boundary against
 * the whole of its copy, and every pair it looks at is counted.
 */
function meetsOwnCopy(
  boundary: Node,
  shift: number,
  tolerance: number,
  lead: number,
  centre: number,
  budget: Budget
): boolean {
  const flat = tolerance * FLAT_SHARE;
  const settled = (piece: Piece) =>
    piece.deviation <= flat || piece.halvings >= MAX_HALVINGS;
  const moved = (point: Point): Point => [point[0], point[1] + shift];
  // The copy is `b`, moved up by the shift.
  const apart = (a: Box, b: Box) =>
    a.rMin - b.rMax > tolerance ||
    b.rMin - a.rMax > tolerance ||
    a.hMin - (b.hMax + shift) > tolerance ||
    b.hMin + shift - a.hMax > tolerance;
  const size = (box: Box) => Math.max(box.rMax - box.rMin, box.hMax - box.hMin);
  const halvesOf = (piece: Piece): [Piece, Piece] => {
    if (!piece.halves) {
      spend(budget, 2);
      const [first, second] = halved(piece.poles);
      piece.halves = [
        pieceOf(first, piece.halvings + 1, lead, centre),
        pieceOf(second, piece.halvings + 1, lead, centre)
      ];
    }
    return piece.halves;
  };

  const stack: [Node, Node][] = [[boundary, boundary]];
  for (let pair = stack.pop(); pair; pair = stack.pop()) {
    spend(budget);
    const [a, b] = pair;
    if (apart(a, b)) continue;
    if (a.poles === null && (b.poles !== null || size(a) >= size(b))) {
      stack.push([a.parts[0], b], [a.parts[1], b]);
      continue;
    }
    if (b.poles === null) {
      stack.push([a, b.parts[0]], [a, b.parts[1]]);
      continue;
    }
    if (a.poles === null) continue;
    const chords = segmentDistance(a.from, a.to, moved(b.from), moved(b.to));
    if (chords - a.deviation - b.deviation > tolerance) continue;
    const aSettled = settled(a);
    const bSettled = settled(b);
    if (aSettled && bSettled) return true;
    if (!aSettled && (bSettled || a.deviation >= b.deviation)) {
      const [first, second] = halvesOf(a);
      stack.push([first, b], [second, b]);
    } else {
      const [first, second] = halvesOf(b);
      stack.push([a, first], [a, second]);
    }
  }
  return false;
}

/**
 * The half-plane through the axis the profile keeps clear of, as the angle
 * directly across the axis from it, with the pieces cut until each spans a
 * narrow arc about the axis; or null when the profile leaves no arc round
 * the axis empty.
 *
 * The angle about the axis is read on one branch across the whole profile.
 * A profile beside the axis leaves an arc round it empty, and the cut goes
 * through the middle of that arc. Each piece covers the arc its control
 * points span, which holds the arc the curve does. A profile on or round the
 * axis leaves no arc empty and is the kernel's to refuse by name.
 */
function clearOfAxis(
  spans: readonly Poles[],
  onAxis: number,
  budget: Budget
): { centre: number; first: { poles: Poles; halvings: number }[] } | null {
  const first: { poles: Poles; halvings: number }[] = [];
  const covered: { from: number; to: number }[] = [];
  const stack = spans.map((poles) => ({ poles, halvings: 0 }));
  for (let piece = stack.pop(); piece; piece = stack.pop()) {
    spend(budget);
    const { poles, halvings } = piece;
    // The two ends are points of the curve itself.
    for (const end of [poleAt(poles, 0), poleAt(poles, poles.length / 4 - 1)]) {
      if (!(Math.hypot(end[0], end[1]) > onAxis)) {
        throw new Error('profile on the axis');
      }
    }
    const sector = sectorOf(poles, onAxis);
    if (
      sector &&
      sector.high - sector.low <= MAX_SECTOR &&
      sector.excess <= MAX_SECTOR_EXCESS
    ) {
      const from = sector.low - TAU * Math.floor((sector.low + Math.PI) / TAU);
      covered.push({ from, to: from + (sector.high - sector.low) });
      first.push(piece);
      continue;
    }
    if (halvings >= MAX_FIRST_HALVINGS) throw new Error('profile on the axis');
    for (const half of halved(poles)) {
      stack.push({ poles: half, halvings: halvings + 1 });
    }
  }
  // Once round from the lowest start. An arc that runs on past the end of
  // that round covers the beginning of it too, so each is laid down a
  // turn earlier as well before the gaps are read.
  spend(budget, covered.length);
  covered.sort((a, b) => a.from - b.from);
  const start = covered[0]!.from;
  let reach = start;
  for (const arc of covered) reach = Math.max(reach, arc.to - TAU);
  let emptyFrom = reach;
  let empty = -Infinity;
  for (const arc of [...covered, { from: start + TAU, to: start + TAU }]) {
    if (arc.from - reach > empty) {
      empty = arc.from - reach;
      emptyFrom = reach;
    }
    reach = Math.max(reach, arc.to);
  }
  if (!(empty > MIN_EMPTY_ARC)) return null;
  return { centre: emptyFrom + empty / 2 + Math.PI, first };
}

/**
 * Why the turns of this in-place helical sweep would run into one another,
 * or null when they clear or the profile cannot be read (its curves are not
 * the kernel's to give, or it lies on or round the axis); the kernel's own
 * check then stands alone, as it did before.
 *
 * Asked only of a sweep that makes a full turn: until `turns` reaches 1 the
 * profile has not come back round to where it started, and a sweep a hair
 * short of that is not rounded up to it. (A profile out of any plane through
 * the axis is spread round the axis and can meet itself sooner; that case is
 * left to the kernel's own check.) For such a profile at one turn exactly
 * this can refuse a coil whose copies in `(r, h)` meet only at points the
 * sweep stops just short of bringing together; the kernel's rule, which
 * measures the whole height, refuses every such coil as well.
 *
 * A profile that is read but not settled within the work allowed is refused
 * as well, in words of its own: it is never let through unchecked.
 *
 * `axis` is a unit vector.
 */
export function helicalCoilOverlap(
  kernel: HelicalClearanceKernel,
  face: number,
  origin: Triple,
  axis: Triple,
  pitch: number,
  turns: number,
  options: HelicalClearanceOptions = {}
): string | null {
  const climb = Math.abs(pitch);
  if (!(turns >= 1) || !(climb > 0) || !Number.isFinite(climb)) return null;
  const budget: Budget = { work: 0, limit: options.maxWork ?? MAX_WORK };
  const lead = pitch / TAU;
  try {
    const { pieces, tolerance } = profilePieces(
      kernel,
      face,
      origin,
      axis,
      budget
    );
    const clear = clearOfAxis(pieces, tolerance, budget);
    if (!clear) return null;
    const boundary = grouped(
      clear.first.map(({ poles, halvings }) =>
        pieceOf(poles, halvings, lead, clear.centre)
      ),
      budget
    );
    return meetsOwnCopy(boundary, climb, tolerance, lead, clear.centre, budget)
      ? `helical sweep coils would overlap: one turn carries the profile ${String(climb)} along the axis, onto itself`
      : null;
  } catch (error) {
    if (error instanceof WorkExceeded) {
      return `helical sweep coils could not be checked: the profile was not shown clear of itself one turn on within ${String(budget.limit)} steps`;
    }
    return null;
  } finally {
    if (options.stats) options.stats.work = budget.work;
  }
}
