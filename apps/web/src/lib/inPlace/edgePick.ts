import type {
  BodyId,
  GeometryBodyRepresentation,
  Vector3
} from '@openzcad/shared';
import { edgeFacesInKernelOrder } from '../topologyLabels';
import type { EdgePick } from './tools';

/**
 * A model edge as a fillet's or chamfer's edge slot holds it: its lineage
 * name, the two faces it borders in the kernel's order (#2273), and where
 * its handles stand (the middle of its drawn polyline, pointing out of the
 * body, and its far end). Null when `body` has no such edge.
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
    ...(edge.reference ? { reference: edge.reference } : {}),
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
          end: {
            x: points[last]!,
            y: points[last + 1]!,
            z: points[last + 2]!
          }
        }
      : {})
  };
}
