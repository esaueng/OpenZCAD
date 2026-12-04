import {
  chainPathCurves,
  pathStationAt,
  type PlaneBasis
} from '@openzcad/geometry';
import type { Vector3 } from '@openzcad/shared';
import {
  profileOutline,
  type InPlaceRequest,
  type InPlaceSlots,
  type InPlaceContext
} from './tools';

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function toWorld(basis: PlaneBasis, point: { x: number; y: number }): Vector3 {
  return {
    x: basis.origin.x + basis.u.x * point.x + basis.v.x * point.y,
    y: basis.origin.y + basis.u.y * point.x + basis.v.y * point.y,
    z: basis.origin.z + basis.u.z * point.x + basis.v.z * point.y
  };
}

/** Direction the selected profile first travels relative to its sketch plane. */
export function profileTravelDirection(
  request: InPlaceRequest,
  slots: InPlaceSlots,
  ctx: InPlaceContext
): 'into' | 'away' | 'unknown' {
  const start = slots.profiles[0];
  const view =
    start && ctx.sketchViews.find((view) => view.sketchId === start.sketchId);
  if (!view) return 'unknown';
  const { origin, normal } = view.basis;
  let travel: Vector3 | undefined;
  if (request.tool === 'revolve' && slots.axis) {
    const angle =
      typeof request.angleDeg === 'number'
        ? request.angleDeg
        : ctx.evaluate?.(request.angleDeg ?? 360);
    // More than half a turn uses both sides of the plane. A direction
    // override would make a full turn depend on the orientation of its axis.
    if (angle == null || !(angle > 0 && angle <= 180)) return 'unknown';
    const { direction: axis, origin: pivot } = slots.axis;
    const signed = profileOutline(ctx, start).map((point) =>
      dot(
        {
          x: axis.y * (point.z - pivot.z) - axis.z * (point.y - pivot.y),
          y: axis.z * (point.x - pivot.x) - axis.x * (point.z - pivot.z),
          z: axis.x * (point.y - pivot.y) - axis.y * (point.x - pivot.x)
        },
        normal
      )
    );
    const into = signed.some((distance) => distance < -1e-9);
    const away = signed.some((distance) => distance > 1e-9);
    if (into === away) return 'unknown';
    return into ? 'into' : 'away';
  } else if (request.tool === 'loft' && request.mode === 'ruled') {
    const next = slots.profiles[1];
    const points = next && profileOutline(ctx, next);
    // A tilted section can head to both sides. Use direction only when its
    // entire outline is to one side of the starting plane.
    if (points?.length) {
      const signed = points.map((point) =>
        dot(
          {
            x: point.x - origin.x,
            y: point.y - origin.y,
            z: point.z - origin.z
          },
          normal
        )
      );
      if (signed.every((distance) => distance < -1e-9)) return 'into';
      if (signed.every((distance) => distance > 1e-9)) return 'away';
    }
  } else if (
    request.tool === 'sweep' &&
    request.construction === 'in-place' &&
    request.profilePosition === undefined
  ) {
    const path = ctx.sketchPath?.(
      request.path.sketchId,
      request.path.entityIds
    );
    if (path && typeof path !== 'string') {
      const chain = chainPathCurves(path.curves);
      if (typeof chain !== 'string' && !chain.closed) {
        const first = pathStationAt(chain, 0);
        const last = pathStationAt(chain, chain.length);
        const planeDistance = (point: { x: number; y: number }) => {
          const world = toWorld(path.basis, point);
          return Math.abs(
            dot(
              {
                x: world.x - origin.x,
                y: world.y - origin.y,
                z: world.z - origin.z
              },
              normal
            )
          );
        };
        if (first && last) {
          // Exact sweeps start at the end nearest the profile plane, which
          // may be the last drawn endpoint. Avoid guessing when equidistant.
          const difference =
            planeDistance(first.point) - planeDistance(last.point);
          if (Math.abs(difference) > 1e-9) {
            const angle =
              difference < 0 ? first.tangent : last.tangent + Math.PI;
            const u = Math.cos(angle);
            const v = Math.sin(angle);
            travel = {
              x: path.basis.u.x * u + path.basis.v.x * v,
              y: path.basis.u.y * u + path.basis.v.y * v,
              z: path.basis.u.z * u + path.basis.v.z * v
            };
          }
        }
      }
    }
  }
  if (!travel) return 'unknown';
  const projection = dot(travel, normal);
  return projection < -1e-9 ? 'into' : projection > 1e-9 ? 'away' : 'unknown';
}
