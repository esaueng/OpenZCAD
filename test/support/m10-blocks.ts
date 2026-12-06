import { expect } from 'vitest';
import type { CommandManager } from '@openzcad/command-system';
import { commandFactories } from '@openzcad/command-system';
import {
  listFeaturesInOrder,
  listNodesByKind,
  resolveParamValue
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import type {
  BodyId,
  DerivedState,
  EntityId,
  FeatureId,
  SketchId,
  Vector3
} from '@openzcad/shared';

/**
 * M10 test support: rectangular blocks drawn as sketches on XY and extruded
 * up Z, so an upstream edit (the extrude's distance, a sketch line) can move
 * or remove the faces, edges and corners a later step picked.
 */
export interface Block {
  bodyId: BodyId;
  sketchId: SketchId;
  extrudeId: FeatureId;
  /** The rectangle's lines, in order: bottom, right, top, left. */
  lineIds: EntityId[];
}

export function extrudedBlock(
  manager: CommandManager,
  name: string,
  [x0, y0, x1, y1]: [number, number, number, number],
  height: number
): Block {
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
  const before = new Set(
    listNodesByKind(manager.document, 'sketch').map((s) => s.sketchId)
  );
  manager.execute(
    commandFactories.addSketch({
      name: `${name} sketch`,
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: corners.map(([ax, ay], index) => {
        const [bx, by] = corners[(index + 1) % corners.length]!;
        return { objectKind: 'line' as const, x1: ax, y1: ay, x2: bx, y2: by };
      })
    })
  );
  const sketch = listNodesByKind(manager.document, 'sketch').find(
    (candidate) => !before.has(candidate.sketchId)
  )!;
  const objects = sketch.objectIds.map((objectId) => {
    const node = manager.document.nodes[objectId];
    if (node?.kind !== 'sketch-object') throw new Error('No sketch object.');
    return { id: node.id, data: node.data };
  });
  const [profile] = computeSketchProfileAnalysis(objects, (value) =>
    resolveParamValue(value, {}, 'profile dimension')
  ).profiles;
  const bodies = new Set(manager.document.bodyOrder);
  manager.execute(
    commandFactories.extrudeSketch({
      name,
      sketchId: sketch.sketchId,
      profile: {
        profileId: profile!.profileId,
        regionFingerprint: profile!.regionFingerprint,
        samplePoint: profile!.samplePoint,
        sourceArea: profile!.area,
        sourceEntityIds: profile!.sourceEntityIds
      },
      distance: height,
      operation: 'new-body'
    })
  );
  const bodyId = manager.document.bodyOrder.find((id) => !bodies.has(id))!;
  const extrudeId = listFeaturesInOrder(manager.document).at(-1)!.featureId;
  return {
    bodyId: bodyId,
    sketchId: sketch.sketchId,
    extrudeId,
    lineIds: sketch.objectIds
  };
}

export const pointKey = (point: Vector3) =>
  [point.x, point.y, point.z]
    .map((v) => (Math.round(v * 1e6) / 1e6 || 0).toFixed(6))
    .join(',');

/** The ends of every edge's exact polyline: the solid's corners. */
export function corners(derived: DerivedState, bodyId: BodyId): Vector3[] {
  const body = derived.bodyRepresentations[bodyId];
  expect(body, `body ${bodyId} built`).toBeDefined();
  const found = new Map<string, Vector3>();
  for (const edge of body!.topology?.edges ?? []) {
    const p = edge.points;
    for (const at of [0, p.length - 3]) {
      const point = { x: p[at]!, y: p[at + 1]!, z: p[at + 2]! };
      found.set(pointKey(point), point);
    }
  }
  return [...found.values()];
}

/** The axis-aligned box around a body's corners, rounded to 1e-6. */
export function cornerBox(
  derived: DerivedState,
  bodyId: BodyId
): { min: Vector3; max: Vector3 } {
  const points = corners(derived, bodyId);
  const round = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
  const pick = (f: (...values: number[]) => number) => ({
    x: round(f(...points.map((p) => p.x))),
    y: round(f(...points.map((p) => p.y))),
    z: round(f(...points.map((p) => p.z)))
  });
  return { min: pick(Math.min), max: pick(Math.max) };
}

/** A box written out, for `toEqual` against `cornerBox`. */
export const box = (
  min: [number, number, number],
  max: [number, number, number]
) => ({
  min: { x: min[0], y: min[1], z: min[2] },
  max: { x: max[0], y: max[1], z: max[2] }
});

/** The edge of `bodyId` running between two corners, by its witness. */
export function edgeBetween(
  derived: DerivedState,
  bodyId: BodyId,
  a: Vector3,
  b: Vector3
) {
  const want = [pointKey(a), pointKey(b)].sort().join('|');
  const edge = derived.bodyRepresentations[bodyId]!.topology!.edges.find(
    (candidate) => {
      const witness = candidate.reference?.witness;
      if (!witness || witness.closed) return false;
      const ends = witness.endpoints.map(([x, y, z]) =>
        pointKey({ x: x * 1e-6, y: y * 1e-6, z: z * 1e-6 })
      );
      return ends.sort().join('|') === want;
    }
  );
  expect(edge, `edge ${want} of ${bodyId}`).toBeDefined();
  return edge!;
}

/** The flat face of `bodyId` whose outward normal is `normal`. */
export function faceFacing(
  derived: DerivedState,
  bodyId: BodyId,
  normal: Vector3
) {
  const face = derived.bodyRepresentations[bodyId]!.topology!.faces.find(
    (candidate) => {
      const n = candidate.geometry?.normal;
      return (
        candidate.geometry?.surfaceType.toLowerCase() === 'plane' &&
        n !== undefined &&
        n.x * normal.x + n.y * normal.y + n.z * normal.z > 1 - 1e-9
      );
    }
  );
  expect(face, `face of ${bodyId} facing ${pointKey(normal)}`).toBeDefined();
  return face!;
}
