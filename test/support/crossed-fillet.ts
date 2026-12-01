import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type EdgeTopology,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';

/**
 * A plate whose outline runs along a tangent S-curve of two R4 arcs past a
 * fused R7.75 hub, 0.137 outside the hub's base circle at its closest.
 * Coordinates are relative to the hub axis. The convex arc is centred at
 * (-1, 4.73); the concave arc's centre is the point 8 (two radii) away
 * toward (-7.765, 9), so the two arcs meet tangentially. The concave arc is
 * the one that passes closest to the hub.
 *
 * Filleting the S-curve at r moves the plate's top-face outline r inward, so
 * any r above 0.137 puts the spring line inside the hub's base circle.
 */
export const HUB_RADIUS = 7.75;
export const ARC_RADIUS = 4;
export const PLATE_THICKNESS = 4;
export const HUB_HEIGHT = 6;
export const CONVEX = { x: -1, y: 4.73 };
export const CONCAVE = (() => {
  const dx = -7.765 - CONVEX.x;
  const dy = 9 - CONVEX.y;
  const length = Math.hypot(dx, dy);
  return {
    x: CONVEX.x + (2 * ARC_RADIUS * dx) / length,
    y: CONVEX.y + (2 * ARC_RADIUS * dy) / length
  };
})();
/** Where the two arcs meet, as an angle about each centre. */
export const TANGENT_DEG =
  (Math.atan2(CONCAVE.y - CONVEX.y, CONCAVE.x - CONVEX.x) * 180) / Math.PI;
export const CLEARANCE =
  Math.hypot(CONCAVE.x, CONCAVE.y) - ARC_RADIUS - HUB_RADIUS;
/** The plate's straight edges leave the arcs where they run along x. */
export const LOW_Y = CONCAVE.y - ARC_RADIUS;
export const HIGH_Y = CONVEX.y + ARC_RADIUS;

export function plateDocument(): { document: ProjectDocument; bodyId: BodyId } {
  let document = createProjectDocument(
    'Crossed loops',
    toUserId('user_crossed_loops')
  );
  const outline: SketchObjectData[] = [
    { objectKind: 'line', x1: -20, y1: -15, x2: 20, y2: -15 },
    { objectKind: 'line', x1: 20, y1: -15, x2: 20, y2: HIGH_Y },
    { objectKind: 'line', x1: 20, y1: HIGH_Y, x2: CONVEX.x, y2: HIGH_Y },
    {
      objectKind: 'arc',
      centerX: CONVEX.x,
      centerY: CONVEX.y,
      radius: ARC_RADIUS,
      startAngleDeg: 90,
      endAngleDeg: TANGENT_DEG
    },
    {
      objectKind: 'arc',
      centerX: CONCAVE.x,
      centerY: CONCAVE.y,
      radius: ARC_RADIUS,
      startAngleDeg: 270,
      endAngleDeg: 360 + TANGENT_DEG - 180
    },
    { objectKind: 'line', x1: CONCAVE.x, y1: LOW_Y, x2: -20, y2: LOW_Y },
    { objectKind: 'line', x1: -20, y1: LOW_Y, x2: -20, y2: -15 }
  ];
  const plateSketch = addSketchFeature(document, {
    name: 'Plate sketch',
    plane: 'XY',
    offset: 0,
    objects: outline
  });
  const plate = extrudeSketch(plateSketch.document, {
    name: 'Plate',
    sketchId: plateSketch.sketchId,
    distance: PLATE_THICKNESS,
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(plateSketch.document, plateSketch.sketchId)!.objectIds
        ]
      }
    ]
  });
  const hubSketch = addSketchFeature(plate.document, {
    name: 'Hub sketch',
    plane: 'XY',
    offset: PLATE_THICKNESS,
    objects: [
      { objectKind: 'circle', centerX: 0, centerY: 0, radius: HUB_RADIUS }
    ]
  });
  const hub = extrudeSketch(hubSketch.document, {
    name: 'Hub',
    sketchId: hubSketch.sketchId,
    distance: HUB_HEIGHT,
    operation: 'add',
    targetBodyId: plate.bodyId,
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(hubSketch.document, hubSketch.sketchId)!.objectIds
        ]
      }
    ]
  });
  document = hub.document;
  return { document, bodyId: hub.bodyId };
}

export const onPlateTop = (edge: EdgeTopology) => {
  for (let index = 2; index < edge.points.length; index += 3) {
    if (Math.abs(edge.points[index]! - PLATE_THICKNESS) > 1e-6) return false;
  }
  return true;
};
