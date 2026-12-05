import type {
  EntityId,
  SketchConstraintData,
  SketchObjectData,
  SketchPointRef
} from '@openzcad/shared';
import type { SketchPoint, SnapTarget } from './session';

/**
 * S07: relations created by dragging. A single sketch entity dragged by one
 * of its own points (a line or arc end, a circle, ellipse or point centre,
 * or a line's midpoint) and released on a snap of another entity keeps that
 * relationship as a relation, added in the same undoable edit as the move:
 *
 * - its point on another entity's point: coincident;
 * - its point on a line's midpoint: midpoint;
 * - its point on a curve (anywhere along a line, circle or arc, or on a
 *   circle's quadrant): point on curve;
 * - a line dragged by its midpoint onto another entity's point: that point
 *   is held at the line's midpoint.
 *
 * Grabbed anywhere else (a curve between its points, a rectangle or text),
 * nothing is related: the snap only places the drag. A multi-selection drag
 * relates nothing either (see `ModelViewer`'s group move).
 */

/** Which of its own points a drag holds the entity by. */
export type SketchDragGrab = SketchPointRef['point'] | 'midpoint';

export type SketchDragRelationKind = 'coincident' | 'midpoint' | 'on-curve';

export interface SketchDragRelation {
  kind: SketchDragRelationKind;
  data: SketchConstraintData;
}

/** The snap fields a drag relation is read from. */
export type SketchDragSnap = Pick<SnapTarget, 'kind' | 'sourceId' | 'pointRef'>;

/** Curves a point can be held on (`point-on-object`). */
const HOLDS_POINTS = new Set(['line', 'arc', 'circle', 'ellipse']);

/**
 * The own point a press took the entity by, from the entity's own snap the
 * press resolved to: a named solver point, or a line's midpoint. Null for a
 * snap with no relation of its own (a rectangle's corner, a text origin, an
 * arc's midpoint) and for a press between points.
 */
export function sketchDragGrab(
  data: SketchObjectData,
  own: SketchDragSnap | null | undefined
): SketchDragGrab | null {
  if (!own) return null;
  if (own.pointRef) return own.pointRef;
  return own.kind === 'midpoint' && data.objectKind === 'line'
    ? 'midpoint'
    : null;
}

/**
 * The relation a drag of `movedId`, held by `grab`, would create if released
 * on `snap`. Null when the snap names nothing a relation can hold.
 */
export function sketchDragRelation(
  movedId: string,
  grab: SketchDragGrab | null,
  snap: SketchDragSnap | null | undefined,
  objects: readonly { id: string; data: SketchObjectData }[]
): SketchDragRelation | null {
  const sourceId = snap?.sourceId;
  if (!grab || !snap || !sourceId || sourceId === movedId) return null;
  const source = objects.find((object) => object.id === sourceId);
  if (!source) return null;
  if (grab === 'midpoint') {
    return snap.pointRef
      ? {
          kind: 'midpoint',
          data: {
            constraintKind: 'midpoint',
            point: { objectId: sourceId as EntityId, point: snap.pointRef },
            line: movedId as EntityId
          }
        }
      : null;
  }
  const point: SketchPointRef = { objectId: movedId as EntityId, point: grab };
  if (snap.pointRef) {
    return {
      kind: 'coincident',
      data: {
        constraintKind: 'coincident',
        a: { objectId: sourceId as EntityId, point: snap.pointRef },
        b: point
      }
    };
  }
  if (snap.kind === 'midpoint' && source.data.objectKind === 'line') {
    return {
      kind: 'midpoint',
      data: { constraintKind: 'midpoint', point, line: sourceId as EntityId }
    };
  }
  if (
    (snap.kind === 'on-curve' || snap.kind === 'quadrant') &&
    HOLDS_POINTS.has(source.data.objectKind)
  ) {
    return {
      kind: 'on-curve',
      data: {
        constraintKind: 'point-on-object',
        point,
        objectId: sourceId as EntityId
      }
    };
  }
  return null;
}

const samePointRef = (a: SketchPointRef, b: SketchPointRef) =>
  a.objectId === b.objectId && a.point === b.point;

/**
 * Whether the sketch already states this very relation (a coincidence in
 * either order, the same midpoint or the same point on the same curve), so
 * a drag adds no second copy. Relations implied by others are the solver's
 * to judge (`settleOptionalRelations`).
 */
export function sketchRelationStated(
  constraints: readonly { data: SketchConstraintData }[],
  relation: SketchConstraintData
): boolean {
  return constraints.some(({ data }) => {
    if (
      data.constraintKind === 'coincident' &&
      relation.constraintKind === 'coincident'
    ) {
      return (
        (samePointRef(data.a, relation.a) &&
          samePointRef(data.b, relation.b)) ||
        (samePointRef(data.a, relation.b) && samePointRef(data.b, relation.a))
      );
    }
    if (
      data.constraintKind === 'midpoint' &&
      relation.constraintKind === 'midpoint'
    ) {
      return (
        data.line === relation.line && samePointRef(data.point, relation.point)
      );
    }
    if (
      data.constraintKind === 'point-on-object' &&
      relation.constraintKind === 'point-on-object'
    ) {
      return (
        data.objectId === relation.objectId &&
        samePointRef(data.point, relation.point)
      );
    }
    return false;
  });
}

type Resolve = (value: unknown) => number;

/**
 * The nearest point on a line segment, circle or arc within `tolerance` of
 * `point`, as an `on-curve` snap, or null. Offered only while a drag holds
 * an entity by one of its own points, after the point snaps (an end, a
 * centre or a midpoint wins over the curve through it).
 */
export function nearestSketchCurveSnap(
  point: SketchPoint,
  objects: readonly { id: string; data: SketchObjectData }[],
  resolve: Resolve,
  tolerance: number,
  excludeIds: ReadonlySet<string>
): SnapTarget | null {
  let best: { at: SketchPoint; distance: number; id: string } | null = null;
  for (const { id, data } of objects) {
    if (excludeIds.has(id)) continue;
    let at: SketchPoint | null;
    try {
      at = nearestOnCurve(data, point, resolve);
    } catch {
      at = null;
    }
    if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) continue;
    const distance = Math.hypot(at.x - point.x, at.y - point.y);
    if (distance <= tolerance && (!best || distance < best.distance)) {
      best = { at, distance, id };
    }
  }
  return best
    ? {
        x: best.at.x,
        y: best.at.y,
        kind: 'on-curve',
        sourceId: best.id,
        id: `${best.id}:on-curve`
      }
    : null;
}

function nearestOnCurve(
  data: SketchObjectData,
  point: SketchPoint,
  resolve: Resolve
): SketchPoint | null {
  switch (data.objectKind) {
    case 'line': {
      const a = { x: resolve(data.x1), y: resolve(data.y1) };
      const b = { x: resolve(data.x2), y: resolve(data.y2) };
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      if (!(length2 > 0)) return null;
      const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2;
      if (t < 0 || t > 1) return null;
      return { x: a.x + t * dx, y: a.y + t * dy };
    }
    case 'circle':
    case 'arc': {
      const c = { x: resolve(data.centerX), y: resolve(data.centerY) };
      const r = resolve(data.radius);
      const rx = point.x - c.x;
      const ry = point.y - c.y;
      const d = Math.hypot(rx, ry);
      if (!(r > 0) || !(d > 0)) return null;
      if (data.objectKind === 'arc') {
        const start = resolve(data.startAngleDeg);
        let sweep = resolve(data.endAngleDeg) - start;
        if (sweep <= 0) sweep += 360;
        let along = (Math.atan2(ry, rx) * 180) / Math.PI - start;
        along = ((along % 360) + 360) % 360;
        if (along > sweep) return null;
      }
      return { x: c.x + (rx / d) * r, y: c.y + (ry / d) * r };
    }
    default:
      return null;
  }
}

/** How a drag relation is named in the snap hint and the status line. */
export const SKETCH_DRAG_RELATION_NAMES: Record<
  SketchDragRelationKind,
  string
> = {
  coincident: 'coincident',
  midpoint: 'midpoint',
  'on-curve': 'point on curve'
};
