import type {
  BodyId,
  GeometryBodyRepresentation,
  Vector3
} from '@openzcad/shared';
import { edgeFacesInKernelOrder } from '../topologyLabels';
import { resolveEdge } from '../topologyResolution';
import type { EdgePick } from './tools';

/**
 * A model edge as a fillet's or chamfer's edge slot holds it: its lineage
 * name, the two faces it borders in the kernel's order (#2273), and where
 * its handles stand (the middle of its drawn polyline, pointing out of the
 * body, and its two ends). Null when `body` has no such edge.
 *
 * Pure, and kept in the preloaded model chunk (see `vite.config.ts`) rather
 * than in App, so the entry chunk does not grow.
 */
export function edgePickOf(
  bodyId: BodyId,
  body: GeometryBodyRepresentation | undefined,
  topologyId: string | undefined,
  hash: number | undefined,
  bounds: (bodyId: BodyId) => { min: Vector3; max: Vector3 } | null
): EdgePick | null {
  const edge = body?.topology?.edges.find(
    (candidate) =>
      (topologyId !== undefined && candidate.topologyId === topologyId) ||
      (hash !== undefined && candidate.hash === hash)
  );
  if (!body || !edge) return null;
  const points = edge.points ?? [];
  const box = bounds(bodyId);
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
    ...(edge.reference
      ? {
          reference: edge.reference,
          curve: {
            curveType: edge.reference.witness.curveType,
            closed: edge.reference.witness.closed
          }
        }
      : {}),
    faces: edgeFacesInKernelOrder(body, edge),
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
 * the highlight follow an edge an update moved or renamed. An edge the model no longer has is
 * dropped. The faces it borders count as a move too (#2273): an upstream
 * change can reorder them without moving the edge, and a two-distance
 * chamfer's values are named by them.
 */
export function refreshedEdgePicks(
  picks: readonly EdgePick[],
  representations: Readonly<
    Record<string, GeometryBodyRepresentation | undefined>
  >,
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
      pick.start,
      pick.faces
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
    // The curve is the live edge's alone (#3171): one the body no longer
    // names is not kept from the held pick.
    const { curve: _held, ...held } = pick;
    // An input that publishes no drawn edge keeps the blend face anchor
    // its seed placed the handle on.
    const next: EdgePick = fresh
      ? {
          ...held,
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
    if (placed(next) === placed(pick)) {
      if (JSON.stringify(next.curve) === JSON.stringify(pick.curve))
        return [pick];
      // Only the curve changed: the held pick takes that alone, so a pick
      // held hash-only is not named by the refresh (#3171 review).
      moved = true;
      return [{ ...held, ...(next.curve ? { curve: next.curve } : {}) }];
    }
    moved = true;
    return [next];
  });
  return { edges, moved };
}
