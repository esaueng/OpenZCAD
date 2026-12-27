/**
 * The faces of one ball that `ball-face-merge.ts` keeps apart, read as the
 * single face merging them would make.
 *
 * Remus up to 2026.3.51 was let merge every ball, so a saved pick can hold
 * the joined face's hash. It can also hold the area of the rest of that ball:
 * where the joined face was more than half of it, that kernel measured the
 * far side of the rim.
 */
import type { Vector3 } from '@openzcad/shared';
import type { RemusKernel } from './remus-runtime';
import { surfaceTypeOf } from './exact-sync-memo';
import { faceFingerprint, faceFingerprintAtPerimeter } from './exact-witnesses';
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

/** Every ball face of `solid`, in the solid's own order, with its ball. */
function ballsOf(kernel: RemusKernel, solid: number): Map<number, Ball> {
  return new Map(
    Array.from(kernel.getSolidFaces(solid))
      .filter((face) => surfaceTypeOf(kernel, face) === 'sphere')
      .map((face) => [face, ballOf(kernel, face)])
  );
}

/** `face` and the faces of its ball it reaches edge to edge. */
function joinedOn(
  kernel: RemusKernel,
  balls: ReadonlyMap<number, Ball>,
  face: number
): number[] {
  const ball = balls.get(face)!;
  const others = [...balls].flatMap(([other, candidate]) =>
    other !== face && sameBall(ball, candidate) ? [other] : []
  );
  const joined = new Set([face]);
  const edges = new Set(kernel.getFaceEdges(face));
  for (let grew = others.length > 0; grew;) {
    grew = false;
    for (const other of others) {
      if (joined.has(other)) continue;
      const own = Array.from(kernel.getFaceEdges(other));
      if (!own.some((edge) => edges.has(edge))) continue;
      joined.add(other);
      for (const edge of own) edges.add(edge);
      grew = true;
    }
  }
  return [...balls.keys()].filter((other) => joined.has(other));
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
  return surfaceTypeOf(kernel, face) === 'sphere'
    ? joinedOn(kernel, ballsOf(kernel, solid), face)
    : [face];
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
  const balls = ballsOf(kernel, solid);
  const seen = new Set<number>();
  const matches: number[] = [];
  for (const face of balls.keys()) {
    if (seen.has(face)) continue;
    const faces = joinedOn(kernel, balls, face);
    for (const other of faces) seen.add(other);
    if (faces.length < 2) continue;
    const { perimeter, centroid } = joinedRim(kernel, faces);
    if (faceFingerprintAtPerimeter(kernel, face, perimeter, centroid) === hash)
      matches.push(face);
  }
  return matches;
}

/**
 * Whether a hash-only pick recorded the ball face `faces` make together: its
 * area, or the rest of the ball as the older kernel measured it, and the mean
 * of its vertices.
 */
export function recordsJoinedBall(
  kernel: RemusKernel,
  faces: readonly number[],
  recorded: { area: number; center: Vector3 },
  tolerance: { area: number; center: number }
): boolean {
  if (surfaceTypeOf(kernel, faces[0]!) !== 'sphere') return false;
  const { radius } = ballOf(kernel, faces[0]!);
  const { centroid } = joinedRim(kernel, faces);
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
  const rest = 4 * Math.PI * radius ** 2 - area;
  return [area, rest].some(
    (value) => Math.abs(value - recorded.area) <= tolerance.area
  );
}

const IDENTITY_MATRIX = new Float64Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
]);

/**
 * The joined face itself, on a merged copy of `solid` that `use` may read and
 * that is retired after it. Null when no ball kept in parts has that hash.
 */
export function withJoinedBallFace<T>(
  kernel: RemusKernel,
  solid: number,
  hash: number,
  use: (copy: number, face: number) => T
): { value: T } | null {
  if (joinedBallMatches(kernel, solid, hash).length !== 1) return null;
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
