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
 * How far a sketch arc runs counter-clockwise from `start` to `end`
 * (radians): in (0, 2π], or null when the two angles are the same. A whole
 * number of turns apart is one full turn, not none: 180° to 540° is a
 * circle, where only 180° to 180° has no length.
 */
export function pathArcSweep(start: number, end: number): number | null {
  const raw = end - start;
  const sweep = ((raw % FULL_TURN) + FULL_TURN) % FULL_TURN;
  if (sweep > GEOMETRY_EPSILON && FULL_TURN - sweep > GEOMETRY_EPSILON) {
    return sweep;
  }
  return Math.abs(raw) > Math.PI ? FULL_TURN : null;
}

/** Whether an arc sweep from {@link pathArcSweep} closes on itself. */
export function isFullTurn(sweep: number): boolean {
  return FULL_TURN - sweep <= GEOMETRY_EPSILON;
}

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
  radius: number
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
  const points: Point2[] = [];
  for (const piece of chain.pieces) {
    if (piece.curve.kind !== 'line') return null;
    points.push(piece.forward ? piece.curve.start : piece.curve.end);
  }
  const lastPiece = chain.pieces[chain.pieces.length - 1]!;
  if (lastPiece.curve.kind !== 'line') return null;
  const count = chain.pieces.length;
  // An open chain of n lines has n + 1 points; a closed one returns to its
  // first.
  if (!chain.closed) {
    points.push(
      lastPiece.forward ? lastPiece.curve.end : lastPiece.curve.start
    );
  }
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
    const tolerance = 1e-9 * Math.max(1, here.length);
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
