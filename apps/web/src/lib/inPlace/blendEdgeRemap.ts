import type { BodyId, EdgeTopology, Vector3 } from '@openzcad/shared';
import type { EdgePick } from './tools';

/**
 * What a click on an edited blend's result names on the body it rounds.
 *
 * An unblended edge keeps its fingerprint, so `onInput` finds it. An edge
 * the blend only shortened (one ending on its band) gets a new fingerprint,
 * but it still runs along exactly one edge of the input: that edge is its
 * `predecessor` (see `blendInputPredecessor`), and the click names it. An
 * edge the blend made has no counterpart on the input (nor has one that
 * lies along more than one input edge: which one is not known). When the
 * input's topology is on hand that is known now, and the click is refused
 * as `'reshaped'`: storing the result body's hash anyway let the next pick
 * refresh drop it and report that a saved pick had vanished. Without the
 * input's topology nothing here can tell, so the hash goes to the validated
 * commit, which refuses one the kernel cannot find.
 */
export function remappedBlendEdge(
  onInput: EdgePick | null,
  target: BodyId,
  hash: number | undefined,
  inputHasTopology: boolean,
  predecessor: EdgePick | null = null
): EdgePick | 'reshaped' | null {
  if (onInput) return onInput;
  if (inputHasTopology) return predecessor ?? 'reshaped';
  return hash !== undefined ? { bodyId: target, hash, topologyId: '' } : null;
}

/**
 * How far (mm) a clicked edge's ends may sit off an input edge and still lie
 * along it. Absolute, not scaled by length: a blend's own set-back edges sit
 * one blend size away, which on a long edge can be far below any relative
 * allowance.
 */
const ON_EDGE_TOLERANCE = 1e-6;

type Point = [number, number, number];

/** A body as far as edge picks need it: its published edges, if any. */
interface BodyEdges {
  topology?: { edges: readonly EdgeTopology[] };
}

function straightEnds(edge: EdgeTopology): [Point, Point] | null {
  const points = edge.points;
  if (edge.curve?.type !== 'LINE' || points.length < 6) return null;
  const n = points.length;
  return [
    [points[0]!, points[1]!, points[2]!],
    [points[n - 3]!, points[n - 2]!, points[n - 1]!]
  ];
}

function distanceToSegment(point: Point, [a, b]: [Point, Point]): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [point[0] - a[0], point[1] - a[1], point[2] - a[2]];
  const lengthSq = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2;
  const t =
    lengthSq > 0
      ? Math.min(
          1,
          Math.max(
            0,
            (ap[0]! * ab[0]! + ap[1]! * ab[1]! + ap[2]! * ab[2]!) / lengthSq
          )
        )
      : 0;
  return Math.hypot(
    ap[0]! - t * ab[0]!,
    ap[1]! - t * ab[1]!,
    ap[2]! - t * ab[2]!
  );
}

/**
 * The input edge a blend's result edge was cut from, when the blend only
 * shortened it: the one straight input edge the clicked straight edge lies
 * wholly along. A blend never makes a new edge along an input edge (its
 * band's edges are set back from the edges it rounds, and its cross edges
 * leave the input's lines), so lying along one is lineage enough. The
 * clicked edge is looked up by `selection` in the first of `drawn` that has
 * it. Null when no input edge holds it (the blend made it, or it is curved)
 * and `'ambiguous'` when more than one does, rather than guessing.
 */
export function blendInputPredecessor(
  selection: { topologyId?: string; hash?: number },
  drawn: readonly (BodyEdges | undefined)[],
  input: BodyEdges | undefined
): EdgeTopology | 'ambiguous' | null {
  const named = (edge: EdgeTopology) =>
    (selection.topologyId !== undefined &&
      edge.topologyId === selection.topologyId) ||
    (selection.hash !== undefined && edge.hash === selection.hash);
  let clicked: EdgeTopology | undefined;
  for (const body of drawn) {
    clicked ??= body?.topology?.edges.find(named);
  }
  const ends = clicked && straightEnds(clicked);
  if (!ends || !input?.topology) return null;
  // A point lies on every edge through it: it names none of them.
  if (distanceToSegment(ends[0], [ends[1], ends[1]]) <= ON_EDGE_TOLERANCE)
    return null;
  const holders = input.topology.edges.filter((candidate) => {
    const segment = straightEnds(candidate);
    if (!segment) return false;
    return ends.every(
      (end) => distanceToSegment(end, segment) <= ON_EDGE_TOLERANCE
    );
  });
  if (holders.length > 1) return 'ambiguous';
  return holders[0] ?? null;
}

/**
 * M03 (v152): where a fillet's interior radius stands on `edge`, at
 * `fraction` from its witness end 0, and the way into the body there. Null
 * without an open lineage witness to orient by.
 *
 * The build measures the fraction along the edge as it is now, run the way
 * the stored witness ran (see `perEdgeVertexRadii`). A reopened edit keeps
 * the witness its edge was stored with, which an upstream resize leaves
 * behind, so the station stands between the edge's drawn ends, taken in the
 * witness's direction; only an edge without both drawn ends falls back to
 * the witness's own (#2286).
 */
export function filletStationPoint(
  edge: Pick<EdgePick, 'reference' | 'outward' | 'start' | 'end'> | undefined,
  fraction: number
): { point: Vector3; inward: Vector3 } | null {
  const witness = edge?.reference?.witness;
  const outward = edge?.outward;
  if (!witness || witness.closed || !outward) return null;
  const [w0, w1] = witness.endpoints.map(([x, y, z]) => ({
    x: x * 1e-6,
    y: y * 1e-6,
    z: z * 1e-6
  })) as [Vector3, Vector3];
  const { start, end } = edge;
  const [a, b] =
    start && end
      ? (end.x - start.x) * (w1.x - w0.x) +
          (end.y - start.y) * (w1.y - w0.y) +
          (end.z - start.z) * (w1.z - w0.z) <
        0
        ? [end, start]
        : [start, end]
      : [w0, w1];
  const reach = Math.hypot(outward.x, outward.y, outward.z) || 1;
  return {
    point: {
      x: a.x + (b.x - a.x) * fraction,
      y: a.y + (b.y - a.y) * fraction,
      z: a.z + (b.z - a.z) * fraction
    },
    inward: {
      x: -outward.x / reach,
      y: -outward.y / reach,
      z: -outward.z / reach
    }
  };
}
