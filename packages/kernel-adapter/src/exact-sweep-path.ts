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
 * closed circle. Where the document's unit is larger than a millimetre one
 * kernel edge, which the kernel measures in that unit, would merge ends
 * that are still apart: such an arc is built as two edges. Otherwise (a
 * sampled sweep) the arc keeps its quarter-turn pieces short of a full
 * turn, whatever its gap, as it always has.
 *
 * An open arc is always built open, as drawn, whatever becomes of it. The
 * kernel joins a path's ends across a distance of its own that grows with
 * how far the path stands from the model's origin, so far enough out it
 * reads an arc with a small gap as closing on itself and refuses it for
 * the corner it finds there. That refusal is the sweep's answer: the gap
 * may be meant (a clip's opening), so the arc is never closed for it.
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
  if (gap <= endTolerance) return { kind: 'closed' };
  return {
    kind: 'open',
    sweep,
    pieces: gap <= KERNEL_ARC_END_TOLERANCE ? 2 : 1
  };
}

/**
 * A path curve's two ends in its sketch, as entered; null for a curve that
 * closes on itself (a circle, an arc through a full turn).
 */
export type DrawnCurveEnds = { start: Point2; end: Point2 } | null;

/**
 * Whether a path closes on itself as drawn: every end of every curve stands
 * on an end of another curve, or a lone curve's two ends on each other,
 * within `tolerance` (the document's unit; for a millimetre document
 * {@link PATH_ARC_END_TOLERANCE_MM}). It is read from the stored curves
 * alone and asks the kernel nothing.
 *
 * A path that does not close this way is open, and an open path's sweep has
 * two end caps. The kernel joins path ends across a distance of its own
 * that grows with how far the path stands from the model's origin, so it
 * can return a ring for a path drawn with a gap; this is what tells such a
 * ring from one that was drawn.
 */
export function drawnPathCloses(
  curves: readonly DrawnCurveEnds[],
  tolerance: number
): boolean {
  const ends: { curve: number; point: Point2 }[] = [];
  curves.forEach((curve, index) => {
    if (curve === null) return;
    ends.push(
      { curve: index, point: curve.start },
      { curve: index, point: curve.end }
    );
  });
  const meet = (a: Point2, b: Point2) =>
    Math.hypot(a.x - b.x, a.y - b.y) <= tolerance;
  if (ends.length === 2) return meet(ends[0]!.point, ends[1]!.point);
  const joined = new Set<number>();
  for (let i = 0; i < ends.length; i += 1) {
    if (joined.has(i)) continue;
    const partner = ends.findIndex(
      (other, j) =>
        j > i &&
        !joined.has(j) &&
        other.curve !== ends[i]!.curve &&
        meet(other.point, ends[i]!.point)
    );
    // A free end: the path is open there.
    if (partner < 0) return false;
    joined.add(i).add(partner);
  }
  return true;
}

/**
 * Join distance in model units for sampled paths and explicit-arc retries.
 * Retain the reach used since Remus 2026.1.173 for existing documents.
 * The exact kernel now checks coordinate rounding separately on each axis.
 */
export function pathJoinTolerance(reach: number): number {
  return Math.max(PATH_JOIN_TOLERANCE, 1e-9 * reach);
}

/**
 * How far two rounds' tangent points may be from meeting and still be read
 * as meeting, in units in the last place of the numbers the answer is
 * worked out from. The question is whether
 *
 *     kept = length − startTrim − endTrim
 *
 * is zero for the line between two corners, and the most that sum can be
 * off by when the rounds do meet as drawn is taken as
 *
 *     ROUND_MEET_ULPS · 2⁻⁵² · (|x₁| + |y₁| + |x₂| + |y₂|
 *                               + startTrim + endTrim + length)
 *
 * Writing u = 2⁻⁵³ for the relative error of one rounded operation:
 *
 * - The line's four end coordinates are each stored to the nearest double,
 *   within u of their own size, whether typed or worked out. The line is a
 *   difference of them, so its length is off by up to u·Σ|coordinate|
 *   however short it is: 10 km from the origin a 30.2 mm line is stored
 *   7.45e-10 mm from 30.2. This is the term that grows with where the path
 *   stands, and the only one.
 * - `length` is two subtractions (each within u of its result) and a
 *   hypot: about 3u of the length.
 * - A trim is `radius · tan(turn / 2)`, the turn an `atan2` of a cross and
 *   a dot of two unit directions: a dozen rounded operations, at worst
 *   about 13u of the trim at a square corner.
 * - The stored error of the end points also turns the lines, each by that
 *   error over its length, and a turned line moves a trim by the trim's
 *   share of it. A round cannot take more off a line than the line has, so
 *   at square corners this is at most the coordinate term again for this
 *   line and for each of its two neighbours, which stand where it does.
 *
 * Summed, a line between two square corners can be off by about 4u of the
 * coordinates (u for its length and 3u for the three turned lines), 13u of
 * the trims and 3u of the length. The bound, 16 · 2⁻⁵² = 32u of each, is
 * eight times the first and two and a half times the worst of the rest.
 *
 * The radius is not a term. A trim's error is a share of the trim, and a
 * large radius on a shallow turn is a small trim: 1e-12 of a 100 km radius
 * was 0.0001 mm, and read rounds overlapping by 0.000025 mm on 100 mm
 * lines as meeting.
 *
 * What a corner's angle does is divide by the sine of its turn: a trim
 * moves by trim / sin t for each radian its turn t is off. So away from a
 * square corner the parts above that come through a turn grow by 1 / sin t:
 * the 3u of the coordinates from the turned lines and, at most, all 13u of
 * a trim. Where the rounds meet, the line is its two trims, so the bound
 * has 32u of the coordinates and 64u of the trims, and it must cover
 *
 *     (1 + 3 / sin t) · u   of the coordinates
 *     (13 / sin t + 3) · u  of the trims
 *
 * The first holds while 1 / sin t ≤ 31/3 ≈ 10.3 and the second while
 * 1 / sin t ≤ 61/13 ≈ 4.7. The second binds: the bound covers corners
 * turning between about 13° and 167° (1 / sin 13° ≈ 4.45). A shallower or
 * sharper corner is deliberately given no more room. Its rounds are read as
 * meeting only where the numbers bring them this close; otherwise they are
 * the overlap or the sliver of line the numbers show. An overlap between
 * two rounds on a connected sketch is refused before sweeping.
 */
const ROUND_MEET_ULPS = 16;

/** One curve of a sampled sweep's path, in the way the path runs it. */
export interface SampledPathRun {
  id: string;
  /** False when the path runs the curve from its end to its start. */
  forward: boolean;
}

/**
 * #2841: the curves of a sampled sweep's path (`pathOrder: 'chained'`)
 * joined end to end, each run the way the path goes, so the sweep's
 * geometry depends on the curves alone and never on the order they were
 * picked in or the way each was drawn. The kernel's sampled sweep takes its
 * edges as given: two lines out of order, or one drawn backwards, sweep
 * another solid (a 4 × 2 rectangle along Z 0 → 7 → 20 is 160 in order and
 * about 303 out of it).
 *
 * Every choice is read from where the curves lie, never from how they were
 * entered. An open path runs from the end nearer the profile, as the exact
 * sweep's does: nearer its plane, then nearer the profile itself, then the
 * end with the smaller sketch x, then y. A closed path runs
 * counter-clockwise in its sketch (by its exact signed area, arcs included)
 * and starts at the joint nearest the profile by the same measures.
 *
 * Ends join within `joinTolerance`, the kernel's own
 * ({@link pathJoinTolerance}), so every path the kernel would chain
 * chains here, however short a curve or far out the path. `nearness`
 * measures a point of the sketch from the profile as `[distance from its
 * plane, distance from the profile]`. Null when the curves are not one
 * chain (apart, or branching).
 */
export function sampledSweepPathRuns(
  curves: readonly PathCurve2[],
  nearness: (point: Point2) => readonly [number, number],
  joinTolerance: number
): SampledPathRun[] | null {
  const chain = chainSampledCurves(curves, joinTolerance);
  if (!chain) return null;
  /**
   * Which of `points` the path starts at: the nearest the profile's plane,
   * then, among those as near (within rounding), the nearest the profile,
   * then the smallest sketch x, then y. Each step keeps every point within
   * rounding of that step's exact least, so the choice depends on the
   * points alone and never on the order they are offered in.
   */
  const startAt = (points: readonly Point2[]) => {
    const measured = points.map((point) => nearness(point));
    let candidates = points.map((_, index) => index);
    for (const measure of [0, 1] as const) {
      const least = Math.min(
        ...candidates.map((index) => measured[index]![measure])
      );
      const room = GEOMETRY_EPSILON * Math.max(1, Math.abs(least));
      candidates = candidates.filter(
        (index) => measured[index]![measure] <= least + room
      );
    }
    return candidates.reduce((best, index) => {
      const a = points[index]!;
      const b = points[best]!;
      return a.x < b.x || (a.x === b.x && a.y < b.y) ? index : best;
    });
  };
  const runs = (pieces: readonly ChainedPiece[]) =>
    pieces.map((piece) => ({ id: piece.curve.id, forward: piece.forward }));
  const reversed = (pieces: readonly ChainedPiece[]) =>
    [...pieces]
      .reverse()
      .map((piece) => ({ curve: piece.curve, forward: !piece.forward }));
  if (!chain.closed) {
    const first = chain.pieces[0]!;
    const last = chain.pieces[chain.pieces.length - 1]!;
    const start = pieceStart(first);
    const end = pieceStart({ ...last, forward: !last.forward });
    return runs(
      startAt([start, end]) === 1 ? reversed(chain.pieces) : chain.pieces
    );
  }
  const pieces =
    signedArea(chain.pieces) < 0 ? reversed(chain.pieces) : chain.pieces;
  const best = startAt(pieces.map((piece) => pieceStart(piece)));
  return runs([...pieces.slice(best), ...pieces.slice(0, best)]);
}

/** A curve of a chained sampled path, and which way the path runs it. */
interface ChainedPiece {
  curve: PathCurve2;
  forward: boolean;
}

/**
 * How many chain steps one search of {@link chainSampledCurves} may try
 * before it gives the path up as not one chain: this many, and eight for
 * every pair of curve ends. Where each end meets one other end the search
 * from every end of a chain of n curves takes about 2n · n steps, well
 * inside it; the first search, at joints nearer than a quarter of the
 * shortest curve, is that search for any path drawn joined.
 */
const CHAIN_SEARCH_LIMIT = 20_000;

/**
 * Sampled path curves (lines and open arcs, none closing on itself) joined
 * end to end into one run through every curve. The ends are first joined
 * only where they meet within a quarter of the shortest curve (and the
 * kernel's `joinTolerance`): a path drawn joined chains there in a few
 * steps, however many of its curves lie within the kernel's tolerance of
 * each other. Only a path that does not chain so is searched again with
 * every joint the kernel would make. Of every run a search finds, a closed
 * one (its last end within `joinTolerance` of its first) is preferred,
 * then the one whose joints leave the least gap in all, then, curve by
 * curve, the smaller id and then the smaller sketch x and y of the point
 * it is entered at, so neither the order the curves come in nor the way
 * each was drawn decides. A curve shorter than the tolerance still joins
 * its neighbours at the ends that meet them.
 *
 * Null when no run takes in every curve, when a third curve's end meets a
 * joint (as near both ends joined there as they are to each other, and not
 * joined more closely in a joint of its own: three or more curves meet, so
 * the path branches, as `chainPathCurves` reads it), or when a search
 * would run past {@link CHAIN_SEARCH_LIMIT}.
 */
function chainSampledCurves(
  curves: readonly PathCurve2[],
  joinTolerance: number
): { pieces: ChainedPiece[]; closed: boolean } | null {
  const count = curves.length;
  if (count === 0) return null;
  const limit = CHAIN_SEARCH_LIMIT + 8 * (2 * count) ** 2;
  /** Curve end `curve * 2 + side`; side 0 is the curve's start. */
  const point = (end: number) =>
    pieceStart({ curve: curves[end >> 1]!, forward: (end & 1) === 0 });
  const gap = (a: number, b: number) => {
    const p = point(a);
    const q = point(b);
    return Math.hypot(p.x - q.x, p.y - q.y);
  };
  interface Run {
    /** Entry end of each curve, in path order. */
    entries: number[];
    closed: boolean;
    total: number;
  }
  /** Curve by curve: the id, then where the curve is entered. */
  const tieOrder = (a: readonly number[], b: readonly number[]) => {
    for (let index = 0; index < a.length; index += 1) {
      const idA = curves[a[index]! >> 1]!.id;
      const idB = curves[b[index]! >> 1]!.id;
      if (idA !== idB) return idA < idB ? -1 : 1;
      const p = point(a[index]!);
      const q = point(b[index]!);
      if (p.x !== q.x) return p.x - q.x;
      if (p.y !== q.y) return p.y - q.y;
    }
    return 0;
  };
  /** The best run whose joints are each within `link`; 'limit' past it. */
  const search = (link: number): Run | null | 'limit' => {
    /** The ends of other curves each end meets. */
    const meets: number[][] = Array.from({ length: count * 2 }, (_, end) =>
      Array.from({ length: count * 2 }, (_, other) => other).filter(
        (other) => other >> 1 !== end >> 1 && gap(end, other) <= link
      )
    );
    let best: Run | null = null;
    const better = (run: Run) =>
      best === null ||
      (run.closed !== best.closed
        ? run.closed
        : run.total !== best.total
          ? run.total < best.total
          : tieOrder(run.entries, best.entries) < 0);
    let steps = 0;
    const entries: number[] = [];
    const used = new Set<number>();
    const extend = (): boolean => {
      steps += 1;
      if (steps > limit) return false;
      if (entries.length === count) {
        const joints = entries
          .slice(1)
          .map((entry, index) => gap(entries[index]! ^ 1, entry));
        const closing = gap(entries[count - 1]! ^ 1, entries[0]!);
        const closed = count > 1 && closing <= joinTolerance;
        if (closed) joints.push(closing);
        // Summed smallest first, so every reading of one run sums alike.
        const total = [...joints]
          .sort((a, b) => a - b)
          .reduce((sum, value) => sum + value, 0);
        const run = { entries: [...entries], closed, total };
        if (better(run)) best = run;
        return true;
      }
      const exit = entries[entries.length - 1]! ^ 1;
      for (const next of meets[exit]!) {
        if (used.has(next >> 1)) continue;
        used.add(next >> 1);
        entries.push(next);
        const going = extend();
        entries.pop();
        used.delete(next >> 1);
        if (!going) return false;
      }
      return true;
    };
    for (let start = 0; start < count * 2; start += 1) {
      used.add(start >> 1);
      entries.push(start);
      const going = extend();
      entries.pop();
      used.delete(start >> 1);
      if (!going) return 'limit';
    }
    return best;
  };
  const shortest = Math.min(
    ...curves.map((_, index) => gap(index * 2, index * 2 + 1))
  );
  /**
   * Whether a run branches: a third curve's end meets one of its joints,
   * as near both ends joined there as they are to each other, and is not
   * joined more closely in a joint of its own.
   */
  const branches = (run: Run) => {
    const first = run.closed ? 0 : 1;
    // Each end's own joint gap; a free end has none.
    const ownGap = new Array<number>(count * 2).fill(Infinity);
    for (let index = first; index < count; index += 1) {
      const exit = run.entries[(index + count - 1) % count]! ^ 1;
      const entry = run.entries[index]!;
      ownGap[exit] = ownGap[entry] = gap(exit, entry);
    }
    for (let index = first; index < count; index += 1) {
      const exit = run.entries[(index + count - 1) % count]! ^ 1;
      const entry = run.entries[index]!;
      const joined = gap(exit, entry);
      for (let other = 0; other < count * 2; other += 1) {
        const curve = other >> 1;
        if (curve === exit >> 1 || curve === entry >> 1) continue;
        if (ownGap[other]! < joined) continue;
        if (gap(other, exit) <= joined && gap(other, entry) <= joined) {
          return true;
        }
      }
    }
    return false;
  };
  // Drawn joined first; a run there that branches, or none, is searched
  // again at every joint the kernel would make, and that run is held to
  // the same test.
  const drawnJoined = search(Math.min(joinTolerance, shortest / 4));
  if (drawnJoined === 'limit') return null;
  let chosen: Run | null =
    drawnJoined && !branches(drawnJoined) ? drawnJoined : null;
  if (!chosen) {
    const wide = search(joinTolerance);
    if (wide === 'limit' || !wide || branches(wide)) return null;
    chosen = wide;
  }
  return {
    pieces: chosen.entries.map((end) => ({
      curve: curves[end >> 1]!,
      forward: (end & 1) === 0
    })),
    closed: chosen.closed
  };
}

/**
 * Twice the area a closed chain encloses, positive when it runs
 * counter-clockwise: the integral of x dy − y dx round it, exact for lines
 * and arcs, with the straight gap across each joint, so it reads the same
 * from whichever curve it starts. Measured from the chain's first point,
 * so a loop far from the sketch's origin keeps its digits.
 */
function signedArea(pieces: readonly ChainedPiece[]): number {
  const origin = pieceStart(pieces[0]!);
  const chord = (from: Point2, to: Point2) =>
    (from.x - origin.x) * (to.y - origin.y) -
    (to.x - origin.x) * (from.y - origin.y);
  let total = 0;
  pieces.forEach((piece, index) => {
    const { curve, forward } = piece;
    const exit = pieceStart({ curve, forward: !forward });
    // Across the joint to the next curve (nothing where they meet exactly).
    total += chord(exit, pieceStart(pieces[(index + 1) % pieces.length]!));
    if (curve.kind === 'line') {
      total += chord(pieceStart(piece), exit);
      return;
    }
    // x = cx + r cos t, y = cy + r sin t from angle a to b.
    const cx = curve.center.x - origin.x;
    const cy = curve.center.y - origin.y;
    const r = curve.radius;
    const end = curve.startAngle + curve.sweep;
    const a = forward ? curve.startAngle : end;
    const b = forward ? end : curve.startAngle;
    total +=
      r * cx * (Math.sin(b) - Math.sin(a)) -
      r * cy * (Math.cos(b) - Math.cos(a)) +
      r * r * (b - a);
  });
  return total;
}

/** Where the path enters a chained curve. */
function pieceStart(piece: ChainedPiece): Point2 {
  const { curve, forward } = piece;
  if (curve.kind === 'line') return forward ? curve.start : curve.end;
  const angle = forward ? curve.startAngle : curve.startAngle + curve.sweep;
  return {
    x: curve.center.x + curve.radius * Math.cos(angle),
    y: curve.center.y + curve.radius * Math.sin(angle)
  };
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

// Remus exact_sweep::round_corners skips joints within this angle (radians).
const ROUND_G1_ANGLE = 1e-6;

// Remus uses nested fused multiply-adds for a 3D dot product. At the G1
// threshold a single bit in the cosine decides whether a round exists.
// Emulate one rounding for the dot product and length (Dekker product,
// Knuth TwoSum and Boldo–Melquiond round-to-odd correction).
function tangentMultiplyAdd(a: number, b: number, c: number): number {
  const product = a * b;
  if (product === 0 || c === 0) return product + c;
  const high = (x: number) => {
    const split = 134217729 * x; // 2^27 + 1
    return split - (split - x);
  };
  const ah = high(a);
  const bh = high(b);
  const al = a - ah;
  const bl = b - bh;
  const productError = ah * bh - product + ah * bl + al * bh + al * bl;
  const sumError = (x: number, y: number, sum: number) => {
    const part = sum - x;
    return x - (sum - part) + (y - part);
  };
  const sum = product + c;
  const error = sumError(product, c, sum);
  const correction = error + productError;
  const tail = sumError(error, productError, correction);
  if (tail === 0) return sum + correction;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, correction);
  const word = bits.getBigUint64(0);
  if ((word & 1n) === 0n) {
    bits.setBigUint64(0, word + (tail > 0 === correction > 0 ? 1n : -1n));
  }
  return sum + bits.getFloat64(0);
}

interface WorldLine {
  start: Vec3;
  end: Vec3;
  tangent: Vec3;
}

function tangentAngle(a: Vec3, b: Vec3): number {
  const dot = tangentMultiplyAdd(
    a.x,
    b.x,
    tangentMultiplyAdd(a.y, b.y, a.z * b.z)
  );
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

// Remus sums the squared components in x, y, z order, fusing each addition.
function worldLength(x: number, y: number, z: number): number {
  return Math.sqrt(tangentMultiplyAdd(z, z, tangentMultiplyAdd(y, y, x * x)));
}

/** Mirror the straight-line case of Remus exact_sweep::close_exactly.
 * The first edge stays put. Only the last edge can move at both ends.
 * Keep the drawn geometry separately for the actual overlap measurement.
 */
function closedTangents(lines: WorldLine[]): Vec3[] {
  const tangents = lines.map((line) => line.tangent);
  // Sketch chaining also accepts gaps that Remus leaves open. Remus
  // allows for 16 roundings separately on each world coordinate.
  const gap = (a: number, b: number) =>
    Math.max(
      0,
      Math.abs(a - b) - 16 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))
    );
  for (const [i, line] of lines.entries()) {
    const a = line.end;
    const b = lines[(i + 1) % lines.length]!.start;
    if (
      worldLength(gap(a.x, b.x), gap(a.y, b.y), gap(a.z, b.z)) >
      PATH_JOIN_TOLERANCE
    ) {
      return tangents;
    }
  }
  const same = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
  for (let i = 1; i < lines.length; ++i) {
    const line = lines[i]!;
    const start = lines[i - 1]!.end;
    const end = i === lines.length - 1 ? lines[0]!.start : line.end;
    if (same(start, line.start) && same(end, line.end)) continue;
    const x = end.x - start.x;
    const y = end.y - start.y;
    const z = end.z - start.z;
    const length = worldLength(x, y, z);
    if (!(length > 0)) continue;
    const inv = 1 / length;
    const joined = { x: x * inv, y: y * inv, z: z * inv };
    if (tangentAngle(line.tangent, joined) <= ROUND_G1_ANGLE) {
      tangents[i] = joined;
    }
  }
  return tangents;
}

/** As the kernel: a corner within about 0.1° of turning straight back. */
const TURN_BACK = (0.1 * Math.PI) / 180;

/**
 * A chain of straight sketch lines with every corner replaced by the arc of
 * `radius` tangent to both lines, where the arcs fit: each line keeps a
 * piece between its two corners' tangent points, or none when they meet on
 * it. Null when the lines are not one chain, a corner turns straight back,
 * or two tangent points pass each other (the rounds overlap).
 *
 * The adapter may retry an exact fit with explicit arcs. The count of
 * consumed lines distinguishes such a fit from a path with room to spare.
 */
export function roundLineCorners(
  lines: readonly { id: string; start: Point2; end: Point2 }[],
  radius: number,
  joinTolerance = PATH_JOIN_TOLERANCE
): { pieces: RoundedPathPiece[]; consumedLines: number } | null {
  const plan = planRoundLineCorners(lines, radius, joinTolerance);
  return plan && 'overlap' in plan ? null : plan;
}

/** Distinguish a measured overlap between rounds from an unknown fit. */
export function planRoundLineCorners(
  lines: readonly { id: string; start: Point2; end: Point2 }[],
  radius: number,
  joinTolerance: number,
  readLine?: (id: string) => WorldLine
):
  | { pieces: RoundedPathPiece[]; consumedLines: number }
  | { overlap: number }
  | null {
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
  // Keep the drawn endpoints for the overlap test. The explicit-arc
  // retry below uses a single point at each toleranced joint.
  const gaps: number[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!chain.closed && index + 1 === count) break;
    const tip = runs[index]!.to;
    const next = runs[(index + 1) % count]!.from;
    const gap = Math.hypot(next.x - tip.x, next.y - tip.y);
    if (!(gap <= joinTolerance)) return null;
    gaps.push(gap);
  }
  // An open chain of n lines has n + 1 points; a closed one returns to its
  // first.
  const points = runs.map((run) => run.from);
  if (!chain.closed) points.push(runs[count - 1]!.to);
  const segment = (from: Point2, to: Point2) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return {
      from,
      to,
      length,
      dx: (to.x - from.x) / length,
      dy: (to.y - from.y) / length
    };
  };
  const segments = runs.map(({ from }, index) =>
    segment(from, points[(index + 1) % points.length]!)
  );
  type Segment = (typeof segments)[number];
  const turnBetween = (before: Segment, after: Segment) =>
    Math.atan2(
      Math.abs(before.dx * after.dy - before.dy * after.dx),
      before.dx * after.dx + before.dy * after.dy
    );

  const trimTolerance = (line: Segment, start: number, end: number) =>
    ROUND_MEET_ULPS *
    Number.EPSILON *
    (Math.abs(line.from.x) +
      Math.abs(line.from.y) +
      Math.abs(line.to.x) +
      Math.abs(line.to.y) +
      start +
      end +
      line.length);

  // Test every pair of rounds on the drawn directions before snapping.
  // A transverse gap can change the turns enough to hide an overlap or
  // invent one. Give the middle line both gaps before declaring it short.
  const drawn = runs.map(({ from, to }) => segment(from, to));
  // Use the drawn turn for the setback, but only compare setbacks if
  // Remus would actually round both joints. Ask for the world tangents
  // lazily, only when an overlap would otherwise veto the sweep.
  const directedLine = (i: number): WorldLine => {
    const piece = chain.pieces[i]!;
    const line = readLine!(piece.curve.id);
    if (piece.forward) return line;
    const { x, y, z } = line.tangent;
    return {
      start: line.end,
      end: line.start,
      tangent: { x: -x, y: -y, z: -z }
    };
  };
  let closed: Vec3[] | undefined;
  const tangent = (i: number) => {
    if (!chain.closed) return directedLine(i).tangent;
    closed ??= closedTangents(
      chain.pieces.map((_, index) => directedLine(index))
    );
    return closed[i]!;
  };
  const isRounded = (i: number) => {
    const next = (i + 1) % count;
    const angle = readLine
      ? tangentAngle(tangent(i), tangent(next))
      : turnBetween(drawn[i]!, drawn[next]!);
    return angle > ROUND_G1_ANGLE;
  };
  const trims = gaps.map((_, i) => {
    const before = drawn[i]!;
    const after = drawn[(i + 1) % count]!;
    const turn = turnBetween(before, after);
    if (Math.PI - turn <= TURN_BACK) return 0;
    return radius * Math.tan(turn / 2);
  });
  for (let i = chain.closed ? 0 : 1; i < trims.length; i += 1) {
    const prev = (i - 1 + count) % count;
    const start = trims[prev]!;
    const end = trims[i]!;
    if (!(start > 0 && end > 0)) continue;
    const line = drawn[i]!;
    const available = line.length + gaps[prev]! + gaps[i]!;
    if (
      available - start - end < -trimTolerance(line, start, end) &&
      isRounded(prev) &&
      isRounded(i)
    ) {
      return { overlap: i };
    }
  }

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
    const turn = turnBetween(before, after);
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
    // The error of this sum (see ROUND_MEET_ULPS), not a share of the radius.
    const tolerance = trimTolerance(here, startTrim, endTrim);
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
