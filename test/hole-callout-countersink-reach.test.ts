import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  holeBody,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingEdgeRef,
  type DrawingView,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  AXIS_BORE_MESHES,
  annotationModelReading,
  axisBoreMesh,
  resolveDrawingAnnotation
} from '../apps/web/src/lib/drawing/annotations';
import { readDimensionState } from '../apps/web/src/lib/drawing/dimensionAudit';
import { sheetOf, topId } from './helpers/drawing-dimension-fixtures';

/**
 * #2842: a countersunk hole's callout states a hole only where the cone
 * opens onto the bore it is placed on, and that hole ends where material
 * first crosses its bore.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
type Bodies = Awaited<
  ReturnType<Adapter['syncDocument']>
>['bodyRepresentations'];
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const viewId = 'dvw_hole' as DrawingViewId;

const viewOf = (
  bodyId: BodyId,
  orientation: 'top' | 'bottom'
): DrawingView => ({
  viewId,
  orientation,
  bodyIds: [bodyId],
  centerMm: { x: 120, y: 150 },
  hiddenLines: true
});

const plateOf = (depth: number) =>
  addPrimitiveFeature(createProjectDocument('Plate', toUserId('test')), {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 30, depth }
  });

async function synced(document: ProjectDocument) {
  const result = await adapter.syncDocument(document);
  expect(result.warnings).toEqual([]);
  return result.bodyRepresentations;
}

/** The plate's face at z, facing up (+1) or down (−1). */
async function planeAt(document: ProjectDocument, z: number, facing: 1 | -1) {
  const bodyId = document.bodyOrder.at(-1)!;
  const face = (await synced(document))[bodyId]!.topology!.faces.find(
    (candidate) =>
      candidate.geometry?.surfaceType === 'plane' &&
      facing * (candidate.geometry.normal?.z ?? 0) > 0.999 &&
      Math.abs(
        (candidate.geometry.centroid ?? candidate.geometry.center).z - z
      ) < 1e-6
  )!;
  return { bodyId, face };
}

/** `document` drilled from its face at z with a Ø6 Hole `u` along it. */
async function drilled(
  document: ProjectDocument,
  z: number,
  facing: 1 | -1,
  u: number,
  extra: Partial<Parameters<typeof holeBody>[1]>
) {
  const { bodyId, face } = await planeAt(document, z, facing);
  return holeBody(document, {
    name: 'Hole',
    targetBodyId: bodyId,
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {}),
    style: 'simple',
    diameter: 6,
    depthMode: 'through',
    position: { u, v: 0 },
    positionAnchor: 'outer-centroid',
    ...extra
  }).document;
}

/** `document` with `primitive` subtracted, its box's lower centre at `at`. */
async function cut(
  document: ProjectDocument,
  primitive: Parameters<typeof addPrimitiveFeature>[1],
  at: { x: number; y: number; z: number }
) {
  const target = document.bodyOrder.at(-1)!;
  let next = addPrimitiveFeature(document, primitive);
  const tool = next.bodyOrder.at(-1)!;
  const box = (await synced(next))[tool]!.bbox;
  next = transformBody(next, {
    name: `Place ${primitive.name}`,
    targetBodyId: tool,
    translation: {
      x: at.x - (box.min.x + box.max.x) / 2,
      y: at.y - (box.min.y + box.max.y) / 2,
      z: at.z - box.min.z
    }
  }).document;
  return booleanBodies(next, {
    name: primitive.name,
    operation: 'subtract',
    targetBodyIds: [target, tool]
  }).document;
}

/** The circle of `radius` about (x, y) at height z. */
function rimAt(
  bodies: Bodies,
  bodyId: BodyId,
  x: number,
  radius: number,
  z: number
): DrawingEdgeRef {
  const edge = bodies[bodyId]!.topology!.edges.find((candidate) => {
    const c = candidate.curve?.circle;
    return (
      c !== undefined &&
      Math.abs(c.radius - radius) < 1e-6 &&
      Math.hypot(c.center.x - x, c.center.y - 15, c.center.z - z) < 1e-6
    );
  });
  expect(edge, `a Ø${2 * radius} rim at (${x}, 15, ${z})`).toBeDefined();
  return {
    bodyId,
    hash: edge!.hash,
    ...(edge!.reference ? { reference: edge!.reference } : {})
  };
}

const diameter = (
  edge: DrawingEdgeRef,
  countersink?: DrawingEdgeRef
): DrawingAnnotation => ({
  annotationId: 'dann_hole' as DrawingAnnotationId,
  kind: 'diameter',
  viewId,
  edge,
  placementMm: { x: 20, y: 20 },
  ...(countersink ? { countersink } : {})
});

function label(
  annotation: DrawingAnnotation,
  view: DrawingView,
  bodies: Bodies
) {
  const resolved = resolveDrawingAnnotation(annotation, view, bodies, 'mm');
  return resolved.ok ? resolved.resolved.label : resolved.message;
}

/** The issue's plate: blind and through Ø6 holes from below, a cone cut. */
async function issuePlate(cone: { bottomRadius: number; topRadius: number }) {
  let document = plateOf(20);
  // Ø6 × 4 at the centre, (20, 15); Ø6 through 10 along the face's u.
  document = await drilled(document, 0, -1, 0, {
    depthMode: 'blind',
    depth: 4
  });
  document = await drilled(document, 0, -1, 10, {});
  // A 90° cone, base at z 16, coaxial with the blind hole.
  document = await cut(
    document,
    { name: 'Sink', primitiveKind: 'cone', dimensions: { ...cone, height: 5 } },
    { x: 20, y: 15, z: 16 }
  );
  const bodyId = document.bodyOrder.at(-1)!;
  return { bodyId, bodies: await synced(document) };
}

/**
 * A 20 plate: a Ø6 × 8 countersunk Hole from the top and a separate Ø6 × 4
 * Hole from below on its axis, 8 of material between.
 */
async function sinkOverBore() {
  let document = plateOf(20);
  document = await drilled(document, 20, 1, 0, {
    style: 'countersink',
    depthMode: 'blind',
    depth: 8,
    countersinkDiameter: 12,
    countersinkAngleDeg: 90
  });
  document = await drilled(document, 0, -1, 0, {
    depthMode: 'blind',
    depth: 4
  });
  const bodyId = document.bodyOrder.at(-1)!;
  return { bodyId, bodies: await synced(document) };
}

describe('#2842 a countersink callout reads only a hole its cone opens onto', () => {
  it('refuses a cone that closes on a floor above a blind bore (#2842)', async () => {
    const { bodyId, bodies } = await issuePlate({
      bottomRadius: 2,
      topRadius: 7
    });
    const below = viewOf(bodyId, 'bottom');
    // The blind hole's floor rim, 4 up: the cone 12 above never meets it.
    rimAt(bodies, bodyId, 20, 3, 4);
    const bore = rimAt(bodies, bodyId, 20, 3, 0);
    const sink = rimAt(bodies, bodyId, 20, 6, 20);
    expect(label(diameter(bore), below, bodies)).toBe('Ø6');
    // On main: "Ø6 THRU, CSK Ø12 × 90°", for a hole 4 deep.
    const called = diameter(bore, sink);
    expect(label(called, below, bodies)).not.toMatch(/^Ø/);
    expect(annotationModelReading(called, below, bodies, 'mm')).toBeNull();
  }, 180_000);

  it('refuses a cone whose floor is as wide as the bore it never meets (#2842)', async () => {
    // Its narrow end is a Ø6 circle on its own floor, at z 16, the hole's
    // size: only the mesh shows the part between it and the bore.
    const { bodyId, bodies } = await issuePlate({
      bottomRadius: 3,
      topRadius: 8
    });
    const below = viewOf(bodyId, 'bottom');
    const called = diameter(
      rimAt(bodies, bodyId, 20, 3, 0),
      rimAt(bodies, bodyId, 20, 7, 20)
    );
    expect(label(called, below, bodies)).not.toMatch(/^Ø/);
  }, 180_000);

  it('ends a countersunk hole where material crosses its bore, not at a separate coaxial bore (#2842)', async () => {
    const { bodyId, bodies } = await sinkOverBore();
    const sink = rimAt(bodies, bodyId, 20, 6, 20);
    // From above, on the bore where the cone meets it: 8 deep, not THRU.
    const top = diameter(rimAt(bodies, bodyId, 20, 3, 17), sink);
    expect(label(top, viewOf(bodyId, 'top'), bodies)).toBe(
      'Ø6 × 8 DEEP, CSK Ø12 × 90°'
    );
    // From below, on the other bore: no countersink opens onto it.
    const bottom = diameter(rimAt(bodies, bodyId, 20, 3, 0), sink);
    expect(label(bottom, viewOf(bodyId, 'bottom'), bodies)).not.toMatch(/^Ø/);
  }, 180_000);

  it('reads a countersink sunk into a channel’s floor the way its cone narrows (#2842 review)', async () => {
    let document = plateOf(20);
    // A channel 1 tall from z 8, open at both ends, and a Ø6 hole through
    // the plate across it.
    document = await cut(
      document,
      {
        name: 'Channel',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 40, depth: 1 }
      },
      { x: 20, y: 15, z: 8 }
    );
    document = await drilled(document, 20, 1, 0, {});
    // A 90° cone sunk down from the channel's floor: Ø12 there, meeting
    // the bore below at z 5. The bore's rim on the ceiling, at z 9, is
    // nearer its opening than where it meets the bore.
    document = await cut(
      document,
      {
        name: 'Sink',
        primitiveKind: 'cone',
        dimensions: { bottomRadius: 2, topRadius: 6.5, height: 4.5 }
      },
      { x: 20, y: 15, z: 4 }
    );
    const bodyId = document.bodyOrder.at(-1)!;
    const bodies = await synced(document);
    rimAt(bodies, bodyId, 20, 3, 9);
    rimAt(bodies, bodyId, 20, 3, 5);
    const called = diameter(
      rimAt(bodies, bodyId, 20, 3, 0),
      rimAt(bodies, bodyId, 20, 6, 8)
    );
    expect(label(called, viewOf(bodyId, 'bottom'), bodies)).toBe(
      'Ø6 THRU, CSK Ø12 × 90°'
    );
  }, 180_000);

  it('keeps a countersunk through hole THRU, across an open channel too (#2842)', async () => {
    let document = plateOf(20);
    // A 10 wide channel 4 tall across the plate under the hole, open at
    // both ends: only air between the bore's pieces.
    document = await cut(
      document,
      {
        name: 'Channel',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 40, depth: 4 }
      },
      { x: 20, y: 15, z: 8 }
    );
    document = await drilled(document, 20, 1, 0, {
      style: 'countersink',
      countersinkDiameter: 12,
      countersinkAngleDeg: 90
    });
    const bodyId = document.bodyOrder.at(-1)!;
    const bodies = await synced(document);
    const sink = rimAt(bodies, bodyId, 20, 6, 20);
    expect(
      label(
        diameter(rimAt(bodies, bodyId, 20, 3, 17), sink),
        viewOf(bodyId, 'top'),
        bodies
      )
    ).toBe('Ø6 THRU, CSK Ø12 × 90°');
    expect(
      label(
        diameter(rimAt(bodies, bodyId, 20, 3, 0), sink),
        viewOf(bodyId, 'bottom'),
        bodies
      )
    ).toBe('Ø6 THRU, CSK Ø12 × 90°');
  }, 180_000);
});

describe('#3049 the dimension audit reads a countersink as its callout does', () => {
  it('ends the audit’s countersunk hole where material crosses its bore, not at a separate coaxial bore (#3049)', async () => {
    const { bodyId, bodies } = await sinkOverBore();
    const callout: DrawingAnnotation = {
      ...diameter(
        rimAt(bodies, bodyId, 20, 3, 17),
        rimAt(bodies, bodyId, 20, 6, 20)
      ),
      viewId: topId
    };
    const sheet = sheetOf(bodyId, [callout], ['front', 'top']);
    const top = sheet.views.find((view) => view.viewId === topId)!;
    expect(label(callout, top, bodies)).toBe('Ø6 × 8 DEEP, CSK Ø12 × 90°');
    const state = readDimensionState(sheet, bodies, 'mm');
    const body = state.bodies.get(bodyId)!;
    // On main: one copy THRU, from z 20 to the bottom bore's rim at z 0.
    expect(
      body.requirements.countersinks.map((group) => group.instances)
    ).toEqual([[{ along: 'z', opening: 20, end: 12, through: false }]]);
    // The callout states the hole's depth: z 20 to its floor at z 12.
    expect(
      state.audit.unchecked.map((finding) => finding.annotationId)
    ).not.toContain(callout.annotationId);
    const at = (z: number) =>
      body.requirements.positions.z.findIndex(
        (known) => Math.abs(known.value - z) < 1e-6
      );
    expect(at(20)).toBeGreaterThanOrEqual(0);
    expect(at(12)).toBeGreaterThanOrEqual(0);
    expect(body.links.z.find(at(20))).toBe(body.links.z.find(at(12)));
  }, 180_000);
});

describe('#2842 re-check: countersink callouts keep few mesh indexes', () => {
  it('keeps a mesh’s index only for the axes it was last read along', () => {
    // One triangle is enough: the cache is keyed on the mesh and the axis.
    const mesh = {
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2])
    };
    const z = { x: 0, y: 0, z: 1 };
    const x = { x: 1, y: 0, z: 0 };
    const y = { x: 0, y: 1, z: 0 };
    expect(AXIS_BORE_MESHES).toBe(2);
    const alongZ = axisBoreMesh(mesh, z);
    // Read again along an axis it keeps: the same index, not a rebuild.
    expect(axisBoreMesh(mesh, z)).toBe(alongZ);
    const alongX = axisBoreMesh(mesh, x);
    expect(axisBoreMesh(mesh, z)).toBe(alongZ);
    // A third axis drops the least recently read one (x), not z.
    axisBoreMesh(mesh, y);
    expect(axisBoreMesh(mesh, z)).toBe(alongZ);
    expect(axisBoreMesh(mesh, x)).not.toBe(alongX);
    // Replacing the mesh's arrays rebuilds its index.
    const replaced = axisBoreMesh(mesh, x);
    mesh.vertices = new Float32Array(mesh.vertices);
    expect(axisBoreMesh(mesh, x)).not.toBe(replaced);
  });
});
