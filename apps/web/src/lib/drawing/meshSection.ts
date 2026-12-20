import { ShapeUtils, Vector2 } from 'three';
import type { DrawingViewFrame, EdgeCurve } from '@openzcad/shared';

/**
 * D03's fallback section: a body cut by a half-space from its drawing
 * tessellation, for when the kernel refuses the exact cut (the pinned
 * Remus's exact-only booleans refuse many planes through a cylindrical
 * hole). Labelled approximate wherever it is drawn: the cut outline runs
 * through the tessellation's chords, to the display tolerance.
 *
 * Triangles are clipped to the kept side, edge polylines are split where
 * they cross the plane, and the cut face is rebuilt from the segments where
 * the plane crosses triangles: chained into closed loops, nested by
 * containment (outer material, hole, island…) and triangulated. An open
 * chain — a tessellation that does not close across the plane — is left
 * unfilled rather than inventing material.
 */

export interface SectionClip {
  /** The plane's normal; it must be the view's direction of sight. */
  normal: { x: number; y: number; z: number };
  /** Kept: `dot(normal, p) >= depth`. */
  depth: number;
}

export interface ClippableBody {
  vertices: ArrayLike<number>;
  indices: ArrayLike<number>;
  faces?: readonly { triangleStart: number; triangleCount: number }[];
  edges: readonly ArrayLike<number>[];
  /** Per edge, its kernel curve (#2439). */
  edgeCurves?: readonly (EdgeCurve | null | undefined)[];
}

export interface ClippedBody {
  vertices: Float64Array;
  indices: Uint32Array;
  faces: { triangleStart: number; triangleCount: number }[];
  edges: Float64Array[];
  /**
   * Per edge, the curve it still lies on: a straight edge's for each of its
   * pieces, any edge's when it survives whole; none for the cut's own.
   */
  edgeCurves?: (EdgeCurve | null)[];
  /**
   * #2877: per edge, 1 when it is a chain of straight pieces: a cut
   * outline that bends only where it passes from one face to another (a
   * box's corners, a bore's walls cut along its axis), never within a face,
   * so its bends are corners, not a curve's samples. Every other edge is 0.
   */
  edgeStraightSided: Uint8Array;
  /** The rebuilt cut face, last in `faces`, when one closed. */
  cutFaces: number[];
}

/**
 * How far, in multiples of the rounding its three crossings carry, a cut
 * vertex must lie off the line through its neighbours on the same face for
 * the cut to bend there. A float32 tessellation rounds each coordinate by
 * up to 2^-24 of the body's size (a float64 one by 2^-53); a crossing on a
 * triangle side carries that rounding times the side's length over how far
 * across the plane it reaches, so a cut grazing a flat face is uncertain
 * along it and one square to a face is not. A part far from the origin
 * keeps its curves (a 12 mm circle of 64 facets 2 m out, a 20 m arc 20 m
 * out). A curve whose sag is below that rounding is one the tessellation
 * itself cannot tell from straight.
 *
 * #3021: a long side crossing the plane at a shallow angle slides its
 * crossing far, but along its triangle's own cut; where the triangle meets
 * the plane well clear of grazing, the bound is instead how far rounding
 * can move each segment across the cut (`offPlaneReach`), whichever is
 * smaller. A 2 mm slab's 20 m arc 20 m out keeps its curve.
 */
const CUT_BEND_ROUNDINGS = 4;

type P3 = [number, number, number];

/** Polylines (xyz) split to the parts on the kept side of the plane. */
export function clipPolyline(
  points: ArrayLike<number>,
  distance: (p: P3) => number
): Float64Array[] {
  const out: Float64Array[] = [];
  let run: number[] = [];
  const at = (i: number): P3 => [
    points[i * 3]!,
    points[i * 3 + 1]!,
    points[i * 3 + 2]!
  ];
  const count = Math.floor(points.length / 3);
  const flush = () => {
    if (run.length >= 6) out.push(Float64Array.from(run));
    run = [];
  };
  for (let i = 0; i < count; i += 1) {
    const p = at(i);
    const d = distance(p);
    if (i > 0) {
      const q = at(i - 1);
      const e = distance(q);
      if (d >= 0 !== e >= 0) {
        const t = e / (e - d);
        const crossing: P3 = [
          q[0] + (p[0] - q[0]) * t,
          q[1] + (p[1] - q[1]) * t,
          q[2] + (p[2] - q[2]) * t
        ];
        if (d >= 0) run.push(...crossing);
        else {
          run.push(...crossing);
          flush();
        }
      }
    }
    if (d >= 0) run.push(...p);
  }
  flush();
  return out;
}

/** Chains undirected segments (by welded endpoint id) into polylines. */
function chainLoops(segments: [number, number][]): {
  ids: number[];
  closed: boolean;
}[] {
  const neighbours = new Map<number, number[]>();
  for (const [a, b] of segments) {
    if (a === b) continue;
    (neighbours.get(a) ?? neighbours.set(a, []).get(a)!).push(b);
    (neighbours.get(b) ?? neighbours.set(b, []).get(b)!).push(a);
  }
  const used = new Set<string>();
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const out: { ids: number[]; closed: boolean }[] = [];
  // Open chains first, from their ends, then the closed loops left over.
  const starts = [
    ...[...neighbours.keys()].filter((id) => neighbours.get(id)!.length !== 2),
    ...neighbours.keys()
  ];
  for (const start of starts) {
    for (const first of neighbours.get(start)!) {
      if (used.has(key(start, first))) continue;
      const ids = [start];
      let previous = start;
      let current = first;
      used.add(key(start, first));
      for (;;) {
        ids.push(current);
        if (current === start) break;
        const next = neighbours
          .get(current)!
          .find((id) => id !== previous && !used.has(key(current, id)));
        if (next === undefined) break;
        used.add(key(current, next));
        previous = current;
        current = next;
      }
      const closed = ids.length > 3 && ids[ids.length - 1] === start;
      out.push({ ids: closed ? ids.slice(0, -1) : ids, closed });
    }
  }
  return out;
}

function signedArea(loop: readonly Vector2[]): number {
  let area = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i]!;
    const b = loop[(i + 1) % loop.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function contains(loop: readonly Vector2[], point: Vector2): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!;
    const b = loop[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

/**
 * `body` cut by `clip` in a view whose direction of sight is the plane's
 * normal, so the cut face lies square to it in the view's own (u, v).
 */
export function clipBodyToSection(
  body: ClippableBody,
  clip: SectionClip,
  frame: DrawingViewFrame
): ClippedBody {
  const n = clip.normal;
  const distance = (p: P3) => n.x * p[0] + n.y * p[1] + n.z * p[2] - clip.depth;
  const vertices: number[] = [];
  const indices: number[] = [];
  const faces: ClippedBody['faces'] = [];
  const corner = (i: number): P3 => {
    const v = body.indices[i]! * 3;
    return [body.vertices[v]!, body.vertices[v + 1]!, body.vertices[v + 2]!];
  };
  let extent = 1;
  for (let i = 0; i < body.vertices.length; i += 1)
    extent = Math.max(extent, Math.abs(body.vertices[i]!));
  const quantum = extent * 1e-7;
  /** #2877: how far the tessellation may have rounded a coordinate. */
  const rounding =
    extent * (body.vertices instanceof Float32Array ? 2 ** -24 : 2 ** -52);
  // Plane crossings, welded so neighbouring triangles' segments chain.
  const crossingIds = new Map<string, number>();
  const crossings: Vector2[] = [];
  /** #2877: per crossing, the most rounding any side gave it. */
  const crossingRounding: number[] = [];
  /**
   * #3021: per crossing, the farthest any crossing welded into it lies from
   * where it is kept: a segment's end moved by its weld.
   */
  const crossingWeld: number[] = [];
  const crossingId = (p: P3, slack = rounding) => {
    const u = frame.x.x * p[0] + frame.x.y * p[1] + frame.x.z * p[2];
    const v = frame.up.x * p[0] + frame.up.y * p[1] + frame.up.z * p[2];
    const k = `${Math.round(u / quantum)},${Math.round(v / quantum)}`;
    let id = crossingIds.get(k);
    if (id === undefined) {
      id = crossings.length;
      crossingIds.set(k, id);
      crossings.push(new Vector2(u, v));
      crossingRounding.push(slack);
      crossingWeld.push(0);
    } else {
      crossingRounding[id] = Math.max(crossingRounding[id]!, slack);
      const kept = crossings[id]!;
      crossingWeld[id] = Math.max(
        crossingWeld[id]!,
        Math.hypot(u - kept.x, v - kept.y)
      );
    }
    return id;
  };
  const segments: [number, number][] = [];
  /** #2877: per cut segment (by its two ids), the face it crosses. */
  const segmentFace = new Map<string, number>();
  const segmentKey = (a: number, b: number) =>
    a < b ? `${a},${b}` : `${b},${a}`;
  /**
   * #3021: per cut segment, how far across the cut, in the plane, its
   * rounding can move it off the line the unrounded triangle cuts: each
   * point of it lies within `√3·rounding` of that triangle's plane, and the
   * plane meets the cut at an angle no smaller than the rounded triangle's
   * less the tilt that rounding can give it (twice that over its narrowest
   * width). A triangle cut at a shallow angle, or too narrow to know its
   * tilt, is uncertain (Infinity): its crossings' own bound stands.
   */
  const segmentReach = new Map<string, number>();
  const nLength = Math.hypot(n.x, n.y, n.z);
  const offPlaneReach = (tri: P3[]): number => {
    const [p, q, s] = tri as [P3, P3, P3];
    const e1: P3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const e2: P3 = [s[0] - p[0], s[1] - p[1], s[2] - p[2]];
    const m: P3 = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0]
    ];
    const twiceArea = Math.hypot(...m);
    const longest = Math.max(
      Math.hypot(...e1),
      Math.hypot(...e2),
      Math.hypot(q[0] - s[0], q[1] - s[1], q[2] - s[2])
    );
    if (!(twiceArea > 0) || !(longest > 0) || !(nLength > 0)) return Infinity;
    const slack = Math.sqrt(3) * rounding;
    const narrowest = twiceArea / longest;
    const sine =
      Math.hypot(
        m[1] * n.z - m[2] * n.y,
        m[2] * n.x - m[0] * n.z,
        m[0] * n.y - m[1] * n.x
      ) /
      (twiceArea * nLength);
    const tilt = Math.asin(Math.min(1, (2 * slack) / narrowest));
    const angle = Math.asin(Math.min(1, sine)) - tilt;
    return angle > 0 ? slack / Math.sin(angle) : Infinity;
  };
  const emit = (polygon: P3[]) => {
    for (let k = 1; k + 1 < polygon.length; k += 1) {
      for (const p of [polygon[0]!, polygon[k]!, polygon[k + 1]!]) {
        indices.push(vertices.length / 3);
        vertices.push(...p);
      }
    }
  };
  const ranges = body.faces ?? [
    { triangleStart: 0, triangleCount: Math.floor(body.indices.length / 3) }
  ];
  for (const [faceIndex, face] of ranges.entries()) {
    const start = indices.length / 3;
    for (
      let t = face.triangleStart;
      t < face.triangleStart + face.triangleCount;
      t += 1
    ) {
      const tri = [corner(t * 3), corner(t * 3 + 1), corner(t * 3 + 2)];
      const d = tri.map(distance);
      if (d.every((value) => value >= 0)) {
        emit(tri);
        continue;
      }
      if (d.every((value) => value < 0)) continue;
      // Sutherland–Hodgman against the plane; the crossing points on the
      // two straddling sides make one segment of the cut outline.
      const kept: P3[] = [];
      const cut: P3[] = [];
      const cutRounding: number[] = [];
      for (let k = 0; k < 3; k += 1) {
        const p = tri[k]!;
        const q = tri[(k + 1) % 3]!;
        const dp = d[k]!;
        const dq = d[(k + 1) % 3]!;
        if (dp >= 0) kept.push(p);
        if (dp >= 0 !== dq >= 0) {
          const s = dp / (dp - dq);
          const x: P3 = [
            p[0] + (q[0] - p[0]) * s,
            p[1] + (q[1] - p[1]) * s,
            p[2] + (q[2] - p[2]) * s
          ];
          kept.push(x);
          cut.push(x);
          // #2877: rounding in either end's distance moves the crossing
          // along the side by its length over its reach.
          cutRounding.push(
            rounding *
              (1 +
                Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) /
                  Math.abs(dp - dq))
          );
        }
      }
      if (kept.length >= 3) emit(kept);
      if (cut.length === 2) {
        const ids: [number, number] = [
          crossingId(cut[0]!, cutRounding[0]),
          crossingId(cut[1]!, cutRounding[1])
        ];
        segments.push(ids);
        const key = segmentKey(ids[0], ids[1]);
        segmentFace.set(key, faceIndex);
        segmentReach.set(key, offPlaneReach(tri));
      }
    }
    const count = indices.length / 3 - start;
    faces.push({ triangleStart: start, triangleCount: count });
  }
  // #2439: each piece keeps its edge's curve where it still lies on it: a
  // straight edge's pieces are on its line, and any edge left whole is
  // itself. The cut's own edges have none.
  const edgeCurves: (EdgeCurve | null)[] = [];
  const edges = body.edges.flatMap((edge, index) => {
    const pieces = clipPolyline(edge, distance);
    const curve = body.edgeCurves?.[index] ?? null;
    for (const piece of pieces)
      edgeCurves.push(
        curve && (curve.type === 'LINE' || piece.length === edge.length)
          ? curve
          : null
      );
    return pieces;
  });
  // The cut face: closed loops nested by containment, even depths material.
  const loopIds = chainLoops(segments)
    .filter((chain) => chain.closed && chain.ids.length >= 3)
    .map((chain) => chain.ids);
  const loops = loopIds.map((ids) => ids.map((id) => crossings[id]!));
  const lift = (p: Vector2): P3 => {
    const d = clip.depth;
    return [
      frame.x.x * p.x + frame.up.x * p.y + n.x * d,
      frame.x.y * p.x + frame.up.y * p.y + n.y * d,
      frame.x.z * p.x + frame.up.z * p.y + n.z * d
    ];
  };
  const edgeStraightSided = new Uint8Array(edges.length + loops.length);
  loops.forEach((loop, index) => {
    // #2877: straight-sided when it bends at no vertex between two of its
    // segments on one face. Without its faces a body is one face, and its
    // cut never straight-sided.
    const ids = loopIds[index]!;
    const n = ids.length;
    const bendsWithinFace = ids.some((id, k) => {
      const before = ids[(k + n - 1) % n]!;
      const after = ids[(k + 1) % n]!;
      const into = segmentKey(before, id);
      const out = segmentKey(id, after);
      const face = segmentFace.get(into);
      if (face === undefined || face !== segmentFace.get(out)) return false;
      const a = crossings[before]!;
      const b = crossings[id]!;
      const c = crossings[after]!;
      const chord = Math.hypot(c.x - a.x, c.y - a.y);
      const offset =
        chord > 0
          ? Math.abs((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) /
            chord
          : Math.hypot(b.x - a.x, b.y - a.y);
      // #3021: were the two segments' unrounded cuts one line, rounding
      // could move them apart by their two reaches at most, and welding by
      // how far it moved their ends; a long shallow diagonal's crossings can
      // slide far along it, but only along the cut.
      return (
        offset >
        CUT_BEND_ROUNDINGS *
          Math.min(
            crossingRounding[before]! +
              crossingRounding[id]! +
              crossingRounding[after]!,
            segmentReach.get(into)! +
              segmentReach.get(out)! +
              crossingWeld[before]! +
              crossingWeld[id]! +
              crossingWeld[after]!
          )
      );
    });
    if (body.faces !== undefined && !bendsWithinFace)
      edgeStraightSided[edges.length] = 1;
    edges.push(Float64Array.from([...loop, loop[0]!].flatMap((p) => lift(p))));
    edgeCurves.push(null);
  });
  const depthOf = loops.map(
    (loop, i) =>
      loops.filter((other, j) => j !== i && contains(other, loop[0]!)).length
  );
  const capStart = indices.length / 3;
  loops.forEach((outer, i) => {
    if (depthOf[i]! % 2 !== 0) return;
    const holes = loops.filter(
      (hole, j) => depthOf[j] === depthOf[i]! + 1 && contains(outer, hole[0]!)
    );
    const contour = signedArea(outer) < 0 ? [...outer].reverse() : outer;
    const holeContours = holes.map((hole) =>
      signedArea(hole) > 0 ? [...hole].reverse() : hole
    );
    const all = [...contour, ...holeContours.flat()];
    for (const triangle of ShapeUtils.triangulateShape(contour, holeContours)) {
      const [a, b, c] = triangle as [number, number, number];
      emit([lift(all[a]!), lift(all[b]!), lift(all[c]!)]);
    }
  });
  const capCount = indices.length / 3 - capStart;
  const cutFaces: number[] = [];
  if (capCount > 0) {
    cutFaces.push(faces.length);
    faces.push({ triangleStart: capStart, triangleCount: capCount });
  }
  return {
    vertices: Float64Array.from(vertices),
    indices: Uint32Array.from(indices),
    faces,
    edges,
    ...(body.edgeCurves ? { edgeCurves } : {}),
    edgeStraightSided,
    cutFaces
  };
}
