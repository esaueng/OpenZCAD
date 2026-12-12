import type {
  BodyId,
  DerivedBodyRepresentation,
  EdgeTopology,
  Vector3
} from '@openzcad/shared';
import { resolveEdge } from '../topologyResolution';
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

/**
 * A model edge as a fillet's or chamfer's edge slot holds it: its lineage
 * name, and where its handles stand (the middle of its drawn polyline,
 * pointing away from the middle of `box`, the body's mesh bounds, and the
 * polyline's two ends).
 */
export function edgePickOf(
  bodyId: BodyId,
  edge: EdgeTopology,
  box: { min: Vector3; max: Vector3 } | null | undefined
): EdgePick {
  const points = edge.points ?? [];
  const centre = box
    ? {
        x: (box.min.x + box.max.x) / 2,
        y: (box.min.y + box.max.y) / 2,
        z: (box.min.z + box.max.z) / 2
      }
    : { x: 0, y: 0, z: 0 };
  // The polyline's middle sample, pointing away from the body's middle.
  const at = Math.floor(points.length / 3 / 2) * 3;
  const middle =
    points.length >= 6
      ? { x: points[at]!, y: points[at + 1]!, z: points[at + 2]! }
      : null;
  const away = middle
    ? {
        x: middle.x - centre.x,
        y: middle.y - centre.y,
        z: middle.z - centre.z
      }
    : null;
  const reach = away ? Math.hypot(away.x, away.y, away.z) : 0;
  const last = points.length >= 3 ? points.length - 3 : -1;
  return {
    bodyId,
    hash: edge.hash,
    topologyId: edge.topologyId,
    ...(edge.reference ? { reference: edge.reference } : {}),
    ...(middle && away
      ? {
          middle,
          outward:
            reach > 1e-9
              ? { x: away.x / reach, y: away.y / reach, z: away.z / reach }
              : { x: 0, y: 0, z: 1 }
        }
      : {}),
    ...(last >= 0
      ? {
          start: { x: points[0]!, y: points[1]!, z: points[2]! },
          end: {
            x: points[last]!,
            y: points[last + 1]!,
            z: points[last + 2]!
          }
        }
      : {})
  };
}

/**
 * A blend command's edges read again from the model as it is now: by
 * lineage first, and afresh where they stand (the handle's middle and way
 * out, a variable fillet's two ends), so the chips, the station arrow and
 * the highlight follow an edge an update moved or renamed. An edge the model
 * no longer has is dropped.
 */
export function refreshedEdgePicks(
  picks: readonly EdgePick[],
  representations: Readonly<Record<string, DerivedBodyRepresentation>>,
  edgePick: (
    bodyId: string,
    topologyId: string | undefined,
    hash: number | undefined
  ) => EdgePick | null
): { edges: EdgePick[]; moved: boolean } {
  let moved = false;
  const placed = (pick: EdgePick) =>
    JSON.stringify([
      pick.hash,
      pick.topologyId,
      pick.middle,
      pick.outward,
      pick.end,
      pick.start
    ]);
  const edges = picks.flatMap((pick) => {
    const body = representations[pick.bodyId];
    if (!body?.topology) return [pick];
    const found = resolveEdge(body, {
      hash: pick.hash,
      ...(pick.reference ? { reference: pick.reference } : {})
    });
    if (!found.ok) return [];
    const fresh = edgePick(
      pick.bodyId,
      found.entry.topologyId,
      found.entry.hash
    );
    // An input that publishes no drawn edge keeps the blend face anchor
    // its seed placed the handle on.
    const next: EdgePick = fresh
      ? {
          ...pick,
          ...(Object.fromEntries(
            Object.entries(fresh).filter(([, part]) => part !== undefined)
          ) as EdgePick),
          ...(pick.reference ? { reference: pick.reference } : {})
        }
      : {
          ...pick,
          hash: found.entry.hash,
          topologyId: found.entry.topologyId
        };
    // A reopened fillet's kept run is measured against the name it stands
    // beside. Rebuilt under a new hash, the edge is written by the name the
    // body gives it now (`refreshEdgeFormReferencesForCommit`), so that name
    // comes in with the run restated against it, turned where the two
    // witnesses run opposite ways: the build then refuses an edge that
    // turned as it would against the stored name (#2286 review).
    const named = fresh?.reference;
    const was = pick.reference?.witness;
    const now = named?.witness;
    if (
      pick.run !== undefined &&
      found.entry.hash !== pick.hash &&
      named?.lineageName &&
      named.currentHash === found.entry.hash &&
      was &&
      !was.closed &&
      now &&
      !now.closed
    ) {
      const [a, b] = was.endpoints;
      const [c, d] = now.endpoints;
      const along =
        (b[0] - a[0]) * (d[0] - c[0]) +
        (b[1] - a[1]) * (d[1] - c[1]) +
        (b[2] - a[2]) * (d[2] - c[2]);
      next.reference = named;
      next.run = along < 0 ? !pick.run : pick.run;
    }
    if (placed(next) === placed(pick)) return [pick];
    moved = true;
    return [next];
  });
  return { edges, moved };
}
