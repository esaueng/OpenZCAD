/**
 * The faces of one ball that `ball-face-merge.ts` keeps apart, read as the
 * single face merging them would make.
 *
 * Remus up to 2026.3.51 was let merge every ball, so a saved pick can hold
 * the joined face's hash. It can also hold the area of the rest of that ball:
 * of a face that covers more than half of one, that kernel measured the far
 * side of the rim. An imported ball that is one face was measured so too.
 */
import type { Vector3 } from '@openzcad/shared';
import type { RemusKernel } from './remus-runtime';
import { faceVertexCentroid } from './exact-brep';
import { surfaceTypeOf } from './exact-sync-memo';
import {
  faceFingerprint,
  faceFingerprintAtPerimeter,
  legacyFaceFingerprint
} from './exact-witnesses';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';

/** Two faces of one ball carry the same numbers; this only absorbs rounding. */
const SAME_BALL = 1e-9;

interface Ball {
  center: [number, number, number];
  radius: number;
}

function ballOf(kernel: RemusKernel, face: number): Ball {
  return JSON.parse(kernel.getAnalyticSurfaceParams(face)) as Ball;
}

function sameBall(left: Ball, right: Ball): boolean {
  const slack = (value: number) =>
    SAME_BALL * Math.max(1, left.radius, Math.abs(value));
  return (
    Math.abs(left.radius - right.radius) <= slack(0) &&
    left.center.every(
      (value, axis) => Math.abs(value - right.center[axis]!) <= slack(value)
    )
  );
}

/**
 * The ball faces of `solid`, grouped into the faces of one ball that reach
 * each other edge to edge. Groups and faces keep the solid's own face order.
 */
function ballGroups(kernel: RemusKernel, solid: number): number[][] {
  const balls = new Map<number, { ball: Ball; edges: number[]; at: number }>();
  const users = new Map<number, number[]>();
  for (const face of kernel.getSolidFaces(solid)) {
    if (surfaceTypeOf(kernel, face) !== 'sphere') continue;
    const edges = Array.from(kernel.getFaceEdges(face));
    balls.set(face, { ball: ballOf(kernel, face), edges, at: balls.size });
    for (const edge of edges) {
      const faces = users.get(edge);
      if (faces) faces.push(face);
      else users.set(edge, [face]);
    }
  }
  const grouped = new Set<number>();
  const groups: number[][] = [];
  for (const [first, { ball }] of balls) {
    if (grouped.has(first)) continue;
    grouped.add(first);
    const group = [first];
    // `group` grows while it is read, until no face of the ball is left.
    for (const face of group)
      for (const edge of balls.get(face)!.edges)
        for (const other of users.get(edge)!) {
          if (grouped.has(other)) continue;
          if (!sameBall(ball, balls.get(other)!.ball)) continue;
          grouped.add(other);
          group.push(other);
        }
    groups.push(
      group.sort((left, right) => balls.get(left)!.at - balls.get(right)!.at)
    );
  }
  return groups;
}

/**
 * `face` and every face of its ball it reaches edge to edge, in the solid's
 * own face order; `[face]` alone where it is not on a ball.
 */
export function joinedBallFaces(
  kernel: RemusKernel,
  solid: number,
  face: number
): number[] {
  const group =
    surfaceTypeOf(kernel, face) === 'sphere'
      ? ballGroups(kernel, solid).find((faces) => faces.includes(face))
      : undefined;
  return group ?? [face];
}

/** The rim of the joined face: its length, and the mean of its vertices. */
function joinedRim(
  kernel: RemusKernel,
  faces: readonly number[]
): { perimeter: number; centroid: Vector3 | null } {
  const uses = new Map<number, number>();
  for (const face of faces)
    for (const edge of kernel.getFaceEdges(face))
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
  const rim = [...uses].flatMap(([edge, count]) => (count === 1 ? [edge] : []));
  // An edge gives its two end points; the ends that edges share are one vertex
  // and carry the same numbers.
  const ends = new Map<string, number[]>();
  for (const edge of rim) {
    const points = Array.from(kernel.getEdgeVertices(edge));
    for (const end of [points.slice(0, 3), points.slice(3, 6)])
      ends.set(end.join(), end);
  }
  const [x, y, z] = [0, 1, 2].map(
    (axis) =>
      [...ends.values()].reduce((sum, end) => sum + end[axis]!, 0) / ends.size
  );
  return {
    perimeter: rim.reduce((total, edge) => total + kernel.edgeLength(edge), 0),
    centroid: ends.size > 0 ? { x: x!, y: y!, z: z! } : null
  };
}

/**
 * The first face of every ball on `solid` that is kept in parts and whose
 * joined face has the hash `hash`.
 */
export function joinedBallMatches(
  kernel: RemusKernel,
  solid: number,
  hash: number
): number[] {
  return ballGroups(kernel, solid).flatMap((faces) => {
    if (faces.length < 2) return [];
    const { perimeter, centroid } = joinedRim(kernel, faces);
    return faceFingerprintAtPerimeter(
      kernel,
      faces[0]!,
      perimeter,
      centroid
    ) === hash
      ? [faces[0]!]
      : [];
  });
}

/**
 * Whether a saved pick recorded the ball face `faces` make together: the mean
 * of its vertices, and its area. Of a face that covers more than half of its
 * ball, Remus up to 2026.3.51 recorded the area of the rest of the ball.
 */
export function recordsBallFace(
  kernel: RemusKernel,
  faces: readonly number[],
  recorded: { area: number; center: Vector3 },
  tolerance: { area: number; center: number }
): boolean {
  if (surfaceTypeOf(kernel, faces[0]!) !== 'sphere') return false;
  const centroid =
    faces.length === 1
      ? faceVertexCentroid(kernel, faces[0]!)
      : joinedRim(kernel, faces).centroid;
  if (!centroid) return false;
  const offset = Math.hypot(
    centroid.x - recorded.center.x,
    centroid.y - recorded.center.y,
    centroid.z - recorded.center.z
  );
  if (!(offset <= tolerance.center)) return false;
  const area = faces.reduce(
    (total, face) => total + kernel.faceArea(face, MEASUREMENT_DEFLECTION),
    0
  );
  const rest = 4 * Math.PI * ballOf(kernel, faces[0]!).radius ** 2 - area;
  const records = (value: number) =>
    Math.abs(value - recorded.area) <= tolerance.area;
  return records(area) || (area > rest && records(rest));
}

const IDENTITY_MATRIX = new Float64Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
]);

/**
 * The joined face itself, on a merged copy of `solid` that `use` may read and
 * that is retired after it. Null when no ball kept in parts has that hash, or
 * a face `solid` still has does: the pick is that face then.
 */
export function withJoinedBallFace<T>(
  kernel: RemusKernel,
  solid: number,
  hash: number,
  use: (copy: number, face: number) => T
): { value: T } | null {
  if (joinedBallMatches(kernel, solid, hash).length !== 1) return null;
  const taken = Array.from(kernel.getSolidFaces(solid)).some(
    (face) =>
      faceFingerprint(kernel, face) === hash ||
      legacyFaceFingerprint(kernel, face) === hash
  );
  if (taken) return null;
  const copy = kernel.copyAndTransformSolid(solid, IDENTITY_MATRIX);
  try {
    kernel.unifyFaces(copy);
    const faces = Array.from(kernel.getSolidFaces(copy)).filter(
      (face) =>
        surfaceTypeOf(kernel, face) === 'sphere' &&
        faceFingerprint(kernel, face) === hash
    );
    return faces.length === 1 ? { value: use(copy, faces[0]!) } : null;
  } finally {
    kernel.deleteSolid(copy);
  }
}
