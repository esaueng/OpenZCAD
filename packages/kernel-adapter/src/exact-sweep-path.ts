import {
  chainPathCurves,
  type PathCurve2,
  type PlaneBasis,
  type Vec3
} from '@openzcad/geometry';
import { GEOMETRY_EPSILON } from './exact-math';

/**
 * Sweep-path arithmetic the exact sweep needs beside the kernel: a path
 * that closes on itself (a circle, or an arc drawn through a full turn),
 * and round corners whose tangent points meet.
 */

interface Point2 {
  x: number;
  y: number;
}

const FULL_TURN = Math.PI * 2;

/**
 * How close an arc's two ends may come before the kernel reads them as one
 * point, in model units (the document's). Measured on the pin (Remus
 * 2026.1.173): `makeCircleArc3d` builds the whole circle from ends within
 * 0.00001 of each other, whether they were a sliver apart or a sliver short
 * of a full turn, at any radius and anywhere in the model.
 */
export const KERNEL_ARC_END_TOLERANCE = 1e-5;

/** The kernel's join tolerance for a path near the origin, in model units. */
const PATH_JOIN_TOLERANCE = 1e-6;

/**
 * How close an arc's two ends stand, in millimetres, before an arc nearly a
 * full turn is the closed circle and one that barely left its start is no
 * arc. It is a length in the world, not in the document's units, so an arc
 * reads the same drawn in millimetres, centimetres, metres or inches: in
 * millimetres it is the kernel's own {@link KERNEL_ARC_END_TOLERANCE}. An
 * arc is told from a closed circle, and from nothing, by that distance and
 * never by an angle: the same angle is a different gap at every radius.
 */
export const PATH_ARC_END_TOLERANCE_MM = 1e-5;

/** What a sketch arc is as a sweep path, read from its angles as drawn. */
export type PathArcSpan =
  /**
   * It runs `sweep` radians counter-clockwise, in (0, 2π), and has two
   * ends; it is built as `pieces` kernel edges of equal turn.
   */
  | { kind: 'open'; sweep: number; pieces: number }
  /** A full turn: its ends are one point, so the path closes on itself. */
  | { kind: 'closed' }
  /** No length: the same angle twice, or a turn backwards onto its start. */
  | { kind: 'none' }
  /** More than the one turn a sketch arc may run. */
  | { kind: 'over' };

/**
 * The straight distance between two points of a circle of `radius` that
 * stand `degrees` apart round it.
 */
function chord(radius: number, degrees: number): number {
  return 2 * radius * Math.abs(Math.sin((degrees * Math.PI) / 360));
}

/** Quarter-turn pieces, as the sampled sweeps have always split an arc. */
const quarterPieces = (sweep: number) =>
  Math.max(1, Math.ceil(sweep / (Math.PI / 2)));

/**
 * A sketch arc from `startDeg` to `endDeg` as a sweep path, in a document
 * whose unit is `millimetresPerUnit` millimetres.
 *
 * The span is judged as drawn, before any wrapping, by the sketch's own rule
 * (`boundedArcSweepDegrees`): it runs counter-clockwise from start to end,
 * an end below the start is one turn further round, and more than 360°
 * either way is no arc. So 180° to 541° is refused where wrapping it first
 * made a 1° elbow, and 180° to 900° where it made a ring. A full turn is
 * closed and a zero turn is nothing.
 *
 * `oneEdge` is the exact sweep (and a guide), which takes the arc as one
 * kernel edge. Only there can an arc short of a full turn be the closed
 * circle: while its ends stand more than {@link PATH_ARC_END_TOLERANCE_MM}
 * apart it is open (at a radius of 100 m an arc 1e-8° short of a full turn
 * has ends 0.0000175 mm apart and two caps), and nearer than that it is the
 * closed circle. Where the document's unit is larger than a millimetre the
 * kernel, which measures in that unit, cannot keep every such gap open: an
 * arc whose ends one kernel edge would merge is built as two, and one whose
 * ends the kernel would join as a path anyway is the closed circle it would
 * make of it. Otherwise (a sampled sweep) the arc keeps its quarter-turn
 * pieces short of a full turn, whatever its gap, as it always has.
 *
 * Either way an arc that barely left its start is nothing when its one
 * kernel edge would have ends the kernel cannot tell apart (it would sweep
 * the whole circle instead).
 */
export function pathArcSpan(
  startDeg: number,
  endDeg: number,
  radius: number,
  {
    oneEdge = true,
    millimetresPerUnit = 1
  }: { oneEdge?: boolean; millimetresPerUnit?: number } = {}
): PathArcSpan {
  const raw = endDeg - startDeg;
  if (!Number.isFinite(raw)) return { kind: 'none' };
  if (Math.abs(raw) > 360) return { kind: 'over' };
  const degrees = raw < 0 ? raw + 360 : raw;
  if (degrees <= 0) return { kind: 'none' };
  if (degrees >= 360) return { kind: 'closed' };
  const sweep = (degrees * Math.PI) / 180;
  const pieces = oneEdge ? 1 : quarterPieces(sweep);
  // An arc with no radius to measure by is left to the kernel to refuse.
  if (!(radius > 0)) return { kind: 'open', sweep, pieces };
  const gap = chord(radius, degrees);
  const endTolerance = PATH_ARC_END_TOLERANCE_MM / millimetresPerUnit;
  if (degrees <= 180) {
    // A sliver is one kernel edge in either sweep.
    return gap <= Math.max(endTolerance, KERNEL_ARC_END_TOLERANCE)
      ? { kind: 'none' }
      : { kind: 'open', sweep, pieces };
  }
  if (!oneEdge) return { kind: 'open', sweep, pieces };
  if (gap <= Math.max(endTolerance, PATH_JOIN_TOLERANCE)) {
    return { kind: 'closed' };
  }
  return {
    kind: 'open',
    sweep,
    pieces: gap <= KERNEL_ARC_END_TOLERANCE ? 2 : 1
  };
}

/**
 * How far apart two path curves' ends may be for the kernel to join them, in
 * model units, for a path whose farthest end stands `reach` from the model's
 * origin. Measured on the pin (Remus 2026.1.173): `sweepExact` chains two
 * edges whose ends are within 0.000001, or a billionth of that reach where
 * it is larger, and refuses a wider gap as a path that is not one chain.
 */
export function pathJoinTolerance(reach: number): number {
  return Math.max(PATH_JOIN_TOLERANCE, 1e-9 * reach);
}

/**
 * How far two rounds' tangent points may be from meeting and still be read
 * as meeting, as a fraction of the lengths they were worked out from: the
 * line between the corners and the two trims the rounds take off it. Each
 * is a difference of the path's own points or a product of the radius, so
 * what the arithmetic loses (a few parts in 1e16) scales with them and not
 * with where the path stands: the same rounds meet, or overlap, at the
 * origin and ten kilometres from it. It is nothing a person could have
 * drawn: a tangent point is never moved further than this to close a path.
 */
const ROUND_MEET_RATIO = 1e-12;

/**
 * Where a whole circle used as a sweep path is seamed, as an angle in its
 * sketch (radians). A circle has no ends, so the seam is put where the
 * circle crosses the profile's plane, at the crossing nearer the profile:
 * the point an arc drawn from the profile round the circle would start at.
 * A circle that never crosses that plane is seamed at the point nearest the
 * profile, and one centred on it at the sketch's own zero angle; the kernel
 * then judges the sweep itself.
 */
export function circlePathSeamAngle(
  basis: PlaneBasis,
  center: Point2,
  radius: number,
  profilePlane: { origin: Vec3; normal: Vec3 },
  /** A point of the profile, in the world. */
  near: Vec3
): number {
  const centre3 = {
    x: basis.origin.x + basis.u.x * center.x + basis.v.x * center.y,
    y: basis.origin.y + basis.u.y * center.x + basis.v.y * center.y,
    z: basis.origin.z + basis.u.z * center.x + basis.v.z * center.y
  };
  const dot3 = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const toNear = {
    x: near.x - centre3.x,
    y: near.y - centre3.y,
    z: near.z - centre3.z
  };
  const nearX = dot3(toNear, basis.u);
  const nearY = dot3(toNear, basis.v);
  const nearest =
    Math.hypot(nearX, nearY) > GEOMETRY_EPSILON * Math.max(1, radius)
      ? Math.atan2(nearY, nearX)
      : 0;
  // n·(C + r(cos θ u + sin θ v) − o) = 0, as a cos θ + b sin θ = c.
  const a = radius * dot3(profilePlane.normal, basis.u);
  const b = radius * dot3(profilePlane.normal, basis.v);
  const c = dot3(profilePlane.normal, {
    x: profilePlane.origin.x - centre3.x,
    y: profilePlane.origin.y - centre3.y,
    z: profilePlane.origin.z - centre3.z
  });
  const reach = Math.hypot(a, b);
  if (reach <= GEOMETRY_EPSILON * Math.max(1, radius) || Math.abs(c) > reach) {
    return nearest;
  }
  const mid = Math.atan2(b, a);
  const half = Math.acos(Math.max(-1, Math.min(1, c / reach)));
  const turnTo = (angle: number) => {
    const turn = Math.abs(angle - nearest) % FULL_TURN;
    return Math.min(turn, FULL_TURN - turn);
  };
  const first = mid + half;
  const second = mid - half;
  return turnTo(first) <= turnTo(second) ? first : second;
}

/** One piece of a path of straight lines with its corners rounded. */
export type RoundedPathPiece =
  | { kind: 'line'; start: Point2; end: Point2 }
  | {
      kind: 'arc';
      start: Point2;
      end: Point2;
      center: Point2;
      /** Counter-clockwise in the sketch from `start` to `end`. */
      ccw: boolean;
    };

/** As the kernel: a corner within about 0.1° of turning straight back. */
const TURN_BACK = (0.1 * Math.PI) / 180;

/**
 * A chain of straight sketch lines with every corner replaced by the arc of
 * `radius` tangent to both lines, where the arcs fit: each line keeps a
 * piece between its two corners' tangent points, or none when they meet on
 * it. Null when the lines are not one chain, a corner turns straight back,
 * or two tangent points pass each other (the rounds overlap).
 *
 * The kernel's own round-corner search asks for a positive length of every
 * line to be kept, so it refuses two rounds that exactly consume the line
 * between them, which is a valid tangent path; this builds that path for
 * the kernel to sweep as drawn arcs. `consumedLines` counts the lines left
 * with no length, which is what tells such a path from one the kernel
 * rounds itself.
 */
export function roundLineCorners(
  lines: readonly { id: string; start: Point2; end: Point2 }[],
  radius: number,
  joinTolerance = PATH_JOIN_TOLERANCE
): { pieces: RoundedPathPiece[]; consumedLines: number } | null {
  if (!(radius > 0) || lines.length === 0) return null;
  const chain = chainPathCurves(
    lines.map((line): PathCurve2 => ({
      kind: 'line',
      id: line.id,
      start: line.start,
      end: line.end
    }))
  );
  if (typeof chain === 'string') return null;
  const count = chain.pieces.length;
  /** Each line's two ends, in the order the path runs them. */
  const runs: { from: Point2; to: Point2 }[] = [];
  for (const piece of chain.pieces) {
    if (piece.curve.kind !== 'line') return null;
    runs.push(
      piece.forward
        ? { from: piece.curve.start, to: piece.curve.end }
        : { from: piece.curve.end, to: piece.curve.start }
    );
  }
  // The chain above is found with a looser tolerance than the kernel joins
  // with, for the pattern tools it was written for.
  for (let index = 0; index < count; index += 1) {
    if (!chain.closed && index + 1 === count) break;
    const tip = runs[index]!.to;
    const next = runs[(index + 1) % count]!.from;
    if (!(Math.hypot(next.x - tip.x, next.y - tip.y) <= joinTolerance)) {
      return null;
    }
  }
  // An open chain of n lines has n + 1 points; a closed one returns to its
  // first.
  const points = runs.map((run) => run.from);
  if (!chain.closed) points.push(runs[count - 1]!.to);
  const segment = (index: number) => {
    const from = points[index]!;
    const to = points[(index + 1) % points.length]!;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return {
      from,
      to,
      length,
      dx: (to.x - from.x) / length,
      dy: (to.y - from.y) / length
    };
  };
  const segments = Array.from({ length: count }, (_, index) => segment(index));

  /** The round at the joint where `segments[i]` hands over to the next. */
  interface Corner {
    trim: number;
    arc: Extract<RoundedPathPiece, { kind: 'arc' }> | null;
  }
  const cornerAfter = (index: number): Corner | null | undefined => {
    const hasNext = chain.closed || index + 1 < count;
    if (!hasNext) return undefined;
    const before = segments[index]!;
    const after = segments[(index + 1) % count]!;
    const crossed = before.dx * after.dy - before.dy * after.dx;
    const along = before.dx * after.dx + before.dy * after.dy;
    const turn = Math.atan2(Math.abs(crossed), along);
    if (turn <= GEOMETRY_EPSILON) return { trim: 0, arc: null };
    if (Math.PI - turn <= TURN_BACK) return null;
    const trim = radius * Math.tan(turn / 2);
    const side = crossed > 0 ? 1 : -1;
    const start = {
      x: before.to.x - before.dx * trim,
      y: before.to.y - before.dy * trim
    };
    return {
      trim,
      arc: {
        kind: 'arc',
        start,
        end: {
          x: after.from.x + after.dx * trim,
          y: after.from.y + after.dy * trim
        },
        // The centre stands a radius to the turning side of the line in.
        center: {
          x: start.x - before.dy * radius * side,
          y: start.y + before.dx * radius * side
        },
        ccw: side > 0
      }
    };
  };
  const corners: (Corner | undefined)[] = [];
  for (let index = 0; index < count; index += 1) {
    const corner = cornerAfter(index);
    if (corner === null) return null;
    corners.push(corner);
  }

  const pieces: RoundedPathPiece[] = [];
  /** Lines whose rounds leave none of them: the tangent points meet. */
  let consumedLines = 0;
  for (let index = 0; index < count; index += 1) {
    const here = segments[index]!;
    const leading = chain.closed
      ? corners[(index - 1 + count) % count]
      : index > 0
        ? corners[index - 1]
        : undefined;
    const trailing = corners[index];
    const startTrim = leading?.trim ?? 0;
    const endTrim = trailing?.trim ?? 0;
    const kept = here.length - startTrim - endTrim;
    const tolerance =
      ROUND_MEET_RATIO * Math.max(here.length, startTrim, endTrim, radius);
    if (kept < -tolerance) return null;
    if (kept > tolerance) {
      pieces.push({
        kind: 'line',
        start: {
          x: here.from.x + here.dx * startTrim,
          y: here.from.y + here.dy * startTrim
        },
        end: {
          x: here.to.x - here.dx * endTrim,
          y: here.to.y - here.dy * endTrim
        }
      });
    } else {
      consumedLines += 1;
    }
    if (kept <= tolerance && leading?.arc && trailing?.arc) {
      // The two tangent points meet: both arcs take the one point, so the
      // chain joins exactly with nothing between them.
      const meet = {
        x: (leading.arc.end.x + trailing.arc.start.x) / 2,
        y: (leading.arc.end.y + trailing.arc.start.y) / 2
      };
      leading.arc.end = meet;
      trailing.arc.start = meet;
    }
    if (trailing?.arc) pieces.push(trailing.arc);
  }
  // A closed chain's last arc is pushed after its last line; a meeting point
  // on the first line was set on it before that, so it is read as joined.
  return pieces.length > 0 ? { pieces, consumedLines } : null;
}
