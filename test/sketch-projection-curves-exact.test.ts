import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  addSketchObjects,
  booleanBodies,
  createProjectDocument,
  deleteFeature,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  normalizeDocument,
  setParameter,
  transformBody,
  updateSketchObject
} from '@openzcad/document-core';
import {
  brepEdgeCurve,
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { projectableEdgeCurve } from '../packages/kernel-adapter/src/exact-sketch-projection';
import {
  SKETCH_PROJECTION_APPROXIMATION_TOLERANCE,
  frameForPlaneRef,
  projectEdgeToSketch,
  projectPointToSketch,
  projectableCurveFromTopology,
  type PlaneBasis
} from '@openzcad/geometry';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type EntityId,
  type FaceTopology,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData,
  type SketchPlaneRef,
  type SketchProjectionMode
} from '@openzcad/shared';
import { projectionFromPick } from '../apps/web/src/lib/sketch/projection';

/**
 * I01 (schema v169) against the exact kernel: an ellipse edge projects to
 * the exact ellipse and a B-spline edge to its exact control spline (or a
 * labelled fit), a cylinder, cone or sphere face projects its outline, and
 * each follows its source through an upstream edit and breaks by name when
 * the source is deleted, under the existing linked-projection contract. A
 * pick made in the browser re-projects to exactly what it stored, so the
 * first build reports it current.
 */

const DEG = Math.PI / 180;

function blank(): ProjectDocument {
  return createProjectDocument(
    'Projection curves',
    toUserId('user_proj_curves')
  );
}

function basisOf(planeRef: SketchPlaneRef): PlaneBasis {
  return frameForPlaneRef(planeRef, (value) => Number(value));
}

const close = (actual: unknown, expected: number, digits = 9) =>
  expect(actual as number).toBeCloseTo(expected, digits);

describe('ellipse and B-spline edge projection against Remus', () => {
  it('matches the kernel’s own sketch-plane projection of a tilted ellipse', async () => {
    await createExactKernelAdapter();
    const kernel = new RemusKernel();
    try {
      // Semi-axes 5 and 2 in a plane tilted 50° about x, major along x.
      const tilt = 50 * DEG;
      const edge = kernel.makeEllipseEdgeWithRef(
        1,
        2,
        3,
        0,
        -Math.sin(tilt),
        Math.cos(tilt),
        5,
        2,
        1,
        0,
        0
      );
      const points = Array.from(kernel.tessellateEdge(edge, 1e-3));
      const curve = brepEdgeCurve(kernel, edge, points);
      expect(curve?.ellipse).toBeDefined();
      close(curve!.ellipse!.majorRadius, 5, 12);
      close(curve!.ellipse!.minorRadius, 2, 12);
      const basis = basisOf({ type: 'canonical', plane: 'XY', offset: 0 });
      const outcome = projectEdgeToSketch(
        projectableCurveFromTopology({
          curve: curve!,
          vertexIds: [0, 0],
          points
        }),
        basis
      );
      if (outcome.status !== 'projected') throw new Error(outcome.reason);
      const ours = outcome.data;
      if (ours.objectKind !== 'ellipse') throw new Error(ours.objectKind);
      const [oracle] = kernel.projectCurvesOntoSketchPlane(
        new Uint32Array([edge]),
        0,
        0,
        1,
        { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1] }
      );
      if (oracle?.kind !== 'ellipse') throw new Error(String(oracle?.kind));
      close(ours.centerX, oracle.center[0]);
      close(ours.centerY, oracle.center[1]);
      close(ours.radiusX, oracle.semiMajor);
      close(ours.radiusY, oracle.semiMinor);
      // Closed form: 5 along x stays; 2 tilted 50° shrinks by cos 50°.
      close(ours.radiusX, 5);
      close(ours.radiusY, 2 * Math.cos(tilt));
    } finally {
      kernel.free();
    }
  });
});

describe('B-spline edges read the same in the browser and the exact build', () => {
  it('agrees with the kernel’s projected control net and with the resolver', async () => {
    await createExactKernelAdapter();
    const kernel = new RemusKernel();
    try {
      // A non-uniform cubic: a fit, labelled, on both sides.
      const knots = [0, 0, 0, 0, 0.2, 1, 1, 1, 1];
      const controls = [0, 0, 0, 2, 4, 3, 6, 5, -1, 9, 1, 2, 12, 0, 0];
      const edge = kernel.makeNurbsEdge(
        0,
        0,
        0,
        12,
        0,
        0,
        3,
        new Float64Array(knots),
        new Float64Array(controls),
        new Float64Array([1, 1, 1, 1, 1])
      );
      const points = Array.from(kernel.tessellateEdge(edge, 1e-3));
      const curve = brepEdgeCurve(kernel, edge, points);
      expect(curve?.bspline?.knots).toEqual(knots);
      expect(curve?.bspline?.weights).toBeUndefined();
      const basis = basisOf({ type: 'canonical', plane: 'XZ', offset: 4 });
      const browser = projectEdgeToSketch(
        projectableCurveFromTopology({ curve: curve!, points }),
        basis
      );
      const build = projectEdgeToSketch(
        projectableEdgeCurve(kernel, edge),
        basis
      );
      expect(build).toEqual(browser);
      if (browser.status !== 'projected') throw new Error(browser.reason);
      expect(browser.approximation?.maxDeviation).toBeLessThanOrEqual(
        SKETCH_PROJECTION_APPROXIMATION_TOLERANCE
      );
      // Every stored fit point is the kernel's own curve point at evenly
      // spaced parameters across the edge, dropped onto the plane.
      const spline = browser.data;
      if (spline.objectKind !== 'spline') throw new Error(spline.objectKind);
      const [t0, t1] = Array.from(kernel.getEdgeParamSpan(edge));
      const stored = spline.points as { x: number; y: number }[];
      stored.forEach((point, index) => {
        const t = t0! + ((t1! - t0!) * index) / (stored.length - 1);
        const [x, y, z] = kernel.evaluateEdgeCurve(edge, t);
        const expected = projectPointToSketch(basis, { x: x!, y: y!, z: z! });
        close(point.x, expected.x, 9);
        close(point.y, expected.y, 9);
      });
    } finally {
      kernel.free();
    }
  });
});

describe('linked ellipse, spline and outline projection in the exact build', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  afterAll(() => adapter.dispose());

  /** A sketch profile on XY at z = 0, extruded 10, its first radius `a`. */
  function extrudedProfile(objects: SketchObjectData[], a = 6) {
    const parameterized = setParameter(blank(), {
      name: 'a',
      expression: String(a)
    });
    const sketched = addSketchFeature(parameterized, {
      name: 'Profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects
    });
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const extruded = extrudeSketch(sketched.document, {
      name: 'Pad',
      sketchId: sketched.sketchId,
      distance: 10,
      profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
    });
    return { document: extruded.document, bodyId: extruded.bodyId };
  }

  /** The body's edges lying in the plane z = `z`. */
  function edgesAt(derived: DerivedState, bodyId: BodyId, z: number) {
    const edges = derived.bodyRepresentations[bodyId]?.topology?.edges ?? [];
    return edges.filter((edge) => {
      for (let index = 2; index < edge.points.length; index += 3) {
        if (Math.abs(edge.points[index]! - z) > 1e-6) return false;
      }
      return edge.displayRole !== 'seam';
    });
  }

  /** Pick and add projected objects to a new sketch, then rebuild. */
  async function projectInto(
    document: ProjectDocument,
    derived: DerivedState,
    planeRef: SketchPlaneRef,
    selection: Parameters<typeof projectionFromPick>[0]['selection'],
    mode: SketchProjectionMode = 'linked'
  ) {
    const pick = projectionFromPick({
      document: { ...document, derived },
      sketch: null,
      selection,
      basis: basisOf(planeRef),
      mode,
      construction: false
    });
    const sketched = addSketchFeature(document, {
      name: 'Projected',
      planeRef,
      objects: pick.objects
    });
    const objectIds = [
      ...findSketch(sketched.document, sketched.sketchId)!.objectIds
    ];
    const built = await adapter.syncDocument(sketched.document);
    return {
      document: sketched.document,
      sketchId: sketched.sketchId,
      objectIds,
      objects: pick.objects,
      derived: built
    };
  }

  function writeBack(
    document: ProjectDocument,
    sketchId: SketchId,
    derived: DerivedState
  ): ProjectDocument {
    let next = document;
    for (const [objectId, state] of Object.entries(
      derived.sketchProjections ?? {}
    )) {
      if (state.status !== 'moved') continue;
      next = updateSketchObject(next, {
        sketchId,
        objectId: objectId as EntityId,
        data: state.data
      });
    }
    return next;
  }

  const above: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 20 };

  /** A build that publishes the body's verified identities, as a pick asks. */
  function withLineage(document: ProjectDocument, bodyId: BodyId) {
    return adapter.syncDocument(document, undefined, undefined, undefined, {
      lineageDemand: [bodyId]
    });
  }

  /**
   * A post of radius `r` cut by a box tilted 30° about x: the cut's floor
   * meets the wall in an ellipse with semi-axes r (along x) and r / cos 30°.
   * Boolean edges carry verified lineage, so it can stay linked.
   */
  function tiltedCut() {
    let document = setParameter(blank(), { name: 'r', expression: '3' });
    document = addPrimitiveFeature(document, {
      name: 'Post',
      primitiveKind: 'cylinder',
      dimensions: { radius: 'r', height: 20 }
    });
    const post = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Cutter',
      primitiveKind: 'box',
      dimensions: { width: 30, height: 30, depth: 30 }
    });
    const box = document.bodyOrder.at(-1)!;
    const tilted = transformBody(document, {
      name: 'Tilt',
      targetBodyId: box,
      translation: { x: 0, y: 0, z: 12 },
      rotationDeg: { x: 30, y: 0, z: 0 }
    });
    const cut = booleanBodies(tilted.document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [post, box]
    });
    return { document: cut.document, bodyId: cut.bodyId };
  }

  it('projects a Boolean ellipse edge exactly, follows a resize and breaks on delete', async () => {
    const { document, bodyId } = tiltedCut();
    const derived = await withLineage(document, bodyId);
    const floor = (
      derived.bodyRepresentations[bodyId]?.topology?.edges ?? []
    ).find(
      (edge) =>
        edge.curve?.type === 'ELLIPSE' &&
        edge.reference?.lineageName.includes('box.face.z-min') === true
    );
    expect(floor?.curve?.ellipse, 'a published exact ellipse').toBeDefined();
    close(floor!.curve!.ellipse!.majorRadius, 3 / Math.cos(30 * DEG));
    close(floor!.curve!.ellipse!.minorRadius, 3);
    const selection = {
      bodyId,
      kind: 'edge' as const,
      topologyId: floor!.topologyId,
      hash: floor!.hash
    };

    // The corner-origin box takes only part of the post, so the edge is an
    // elliptical arc. Along the post's axis it is an arc of the wall's
    // circle again.
    const fromAbove = await projectInto(document, derived, above, selection);
    expect(fromAbove.objects[0]).toMatchObject({ objectKind: 'arc' });
    close((fromAbove.objects[0] as { radius: number }).radius, 3);
    // From the side (along y) it stays an ellipse: r along x, r·tan 30° up.
    const side: SketchPlaneRef = {
      type: 'canonical',
      plane: 'XZ',
      offset: -30
    };
    const fromSide = await projectInto(document, derived, side, selection);
    const ellipse = fromSide.objects[0]!;
    if (ellipse.objectKind !== 'ellipse') throw new Error(ellipse.objectKind);
    close(ellipse.radiusX, 3);
    close(ellipse.radiusY, 3 * Math.tan(30 * DEG));
    expect(ellipse.startParamDeg).toBeDefined();
    expect(
      Math.abs(Math.sin((ellipse.rotationDeg as number) * DEG))
    ).toBeCloseTo(0, 9);
    for (const built of [fromAbove, fromSide]) {
      // The browser's pick is what the build re-projects.
      expect(built.derived.sketchProjections?.[built.objectIds[0]!]).toEqual({
        status: 'current'
      });
    }

    const resized = setParameter(fromSide.document, {
      name: 'r',
      expression: '4'
    });
    const rebuilt = await adapter.syncDocument(resized);
    const state = rebuilt.sketchProjections?.[fromSide.objectIds[0]!];
    expect(state?.status).toBe('moved');
    const moved = (state as { data: SketchObjectData }).data;
    if (moved.objectKind !== 'ellipse') throw new Error(moved.objectKind);
    close(moved.radiusX, 4);
    close(moved.radiusY, 4 * Math.tan(30 * DEG));
    const settled = await adapter.syncDocument(
      writeBack(resized, fromSide.sketchId, rebuilt)
    );
    expect(settled.sketchProjections?.[fromSide.objectIds[0]!]).toEqual({
      status: 'current'
    });

    const cut = listFeaturesInOrder(resized).find(
      (feature) => feature.name === 'Cut'
    )!;
    const broken = await adapter.syncDocument(
      deleteFeature(resized, { featureId: cut.featureId })
    );
    expect(broken.sketchProjections?.[fromSide.objectIds[0]!]).toMatchObject({
      status: 'broken'
    });
    // The stored, last valid ellipse keeps standing in.
    const kept = findSketch(resized, fromSide.sketchId)!.objectIds[0]!;
    expect(
      (resized.nodes[kept] as { data: SketchObjectData }).data
    ).toMatchObject({
      objectKind: 'ellipse'
    });
  }, 180_000);

  it('projects a control-spline edge exactly and a fit-spline edge as a labelled fit', async () => {
    const points = [
      { x: 0, y: 0 },
      { x: 5, y: 25 },
      { x: 25, y: 30 },
      { x: 40, y: 10 },
      { x: 45, y: 0 }
    ];
    for (const method of ['control', 'fit'] as const) {
      const { document, bodyId } = extrudedProfile([
        method === 'control'
          ? { objectKind: 'spline', method, degree: 3, points }
          : { objectKind: 'spline', method, points },
        { objectKind: 'line', x1: 45, y1: 0, x2: 0, y2: 0 }
      ]);
      const derived = await withLineage(document, bodyId);
      const top = edgesAt(derived, bodyId, 10).find(
        (edge) => edge.curve?.type === 'BSPLINE_CURVE'
      );
      expect(top?.curve?.bspline, `${method}: published NURBS`).toBeDefined();
      // Extrusions publish no lineage for curve edges yet: a copy.
      expect(top!.reference).toBeUndefined();
      const projected = await projectInto(
        document,
        derived,
        above,
        {
          bodyId,
          kind: 'edge',
          topologyId: top!.topologyId,
          hash: top!.hash
        },
        'unlinked'
      );
      const spline = projected.objects[0]!;
      if (spline.objectKind !== 'spline') throw new Error(spline.objectKind);
      if (method === 'control') {
        // The lifted control spline keeps its uniform knots: exact.
        expect(spline.projection?.approximation).toBeUndefined();
        expect(spline.method).toBe('control');
        expect(spline.degree).toBe(3);
        const stored = spline.points as { x: number; y: number }[];
        const forward =
          Math.hypot(stored[0]!.x - points[0]!.x, stored[0]!.y - points[0]!.y) <
          1e-6;
        const expected = forward ? points : [...points].reverse();
        stored.forEach((point, index) => {
          close(point.x, expected[index]!.x);
          close(point.y, expected[index]!.y);
        });
      } else {
        // Chord-length knots the sketch spline cannot carry: a fit, labelled.
        expect(spline.method).toBe('fit');
        expect(spline.projection?.approximation?.tolerance).toBe(
          SKETCH_PROJECTION_APPROXIMATION_TOLERANCE
        );
        expect(
          spline.projection!.approximation!.maxDeviation
        ).toBeLessThanOrEqual(SKETCH_PROJECTION_APPROXIMATION_TOLERANCE);
      }
    }
  }, 180_000);

  it('projects cylinder and sphere outlines, follows a radius change and breaks on delete', async () => {
    const withRadius = setParameter(blank(), { name: 'r', expression: '3' });
    const document = addPrimitiveFeature(withRadius, {
      name: 'Post',
      primitiveKind: 'cylinder',
      dimensions: { radius: 'r', height: 10 }
    });
    const bodyId = document.bodyOrder.at(-1)!;
    const derived = await adapter.syncDocument(document);
    const faces = derived.bodyRepresentations[bodyId]!.topology!.faces;
    const wall = faces.find(
      (face) => face.geometry?.surfaceType === 'cylinder'
    );
    expect(wall?.reference, 'a verified wall reference').toBeDefined();
    const side: SketchPlaneRef = {
      type: 'canonical',
      plane: 'XZ',
      offset: -30
    };
    const basis = basisOf(side);
    const projected = await projectInto(document, derived, side, {
      bodyId,
      kind: 'face',
      topologyId: wall!.topologyId,
      hash: wall!.hash,
      reference: wall!.reference
    });
    expect(projected.objects).toHaveLength(2);
    const axisAt = (z: number) => {
      const center = wall!.geometry!.axisStart!;
      const end = wall!.geometry!.axisEnd!;
      const t = (z - center.z) / (end.z - center.z);
      const point = {
        x: center.x + (end.x - center.x) * t,
        y: center.y + (end.y - center.y) * t,
        z
      };
      return {
        x:
          (point.x - basis.origin.x) * basis.u.x +
          (point.y - basis.origin.y) * basis.u.y +
          (point.z - basis.origin.z) * basis.u.z,
        y:
          (point.x - basis.origin.x) * basis.v.x +
          (point.y - basis.origin.y) * basis.v.y +
          (point.z - basis.origin.z) * basis.v.z
      };
    };
    const offsets = projected.objects.map((object) => {
      if (object.objectKind !== 'line') throw new Error(object.objectKind);
      const z0 = wall!.geometry!.axisStart!.z;
      const foot = axisAt(z0);
      // The line runs parallel to the axis image, offset across it by ±r.
      return Number(object.x1) - foot.x;
    });
    expect(offsets.map((offset) => Math.abs(offset))).toEqual([
      expect.closeTo(3, 9),
      expect.closeTo(3, 9)
    ]);
    expect(Math.sign(offsets[0]!)).toBe(-Math.sign(offsets[1]!));
    for (const objectId of projected.objectIds) {
      expect(projected.derived.sketchProjections?.[objectId]).toEqual({
        status: 'current'
      });
    }

    // Seen along its axis, the wall projects its circle.
    const along = await projectInto(document, derived, above, {
      bodyId,
      kind: 'face',
      topologyId: wall!.topologyId,
      hash: wall!.hash,
      reference: wall!.reference
    });
    expect(along.objects).toHaveLength(1);
    expect(along.objects[0]).toMatchObject({ objectKind: 'circle' });
    close((along.objects[0] as { radius: number }).radius, 3);

    // r 3 → 4.5: both lines move out with it in the same rebuild.
    const widened = setParameter(projected.document, {
      name: 'r',
      expression: '4.5'
    });
    const rebuilt = await adapter.syncDocument(widened);
    for (const objectId of projected.objectIds) {
      const state = rebuilt.sketchProjections?.[objectId];
      expect(state?.status).toBe('moved');
      const line = (state as { data: SketchObjectData }).data;
      if (line.objectKind !== 'line') throw new Error(line.objectKind);
      close(
        Math.abs(Number(line.x1) - axisAt(wall!.geometry!.axisStart!.z).x),
        4.5
      );
    }

    const post = listFeaturesInOrder(widened).find(
      (feature) => feature.data.featureKind === 'primitive'
    )!;
    const broken = await adapter.syncDocument(
      deleteFeature(widened, { featureId: post.featureId })
    );
    for (const objectId of projected.objectIds) {
      expect(broken.sketchProjections?.[objectId]?.status).toBe('broken');
    }
  }, 180_000);

  it('projects a sphere as a circle of radius r from any side', async () => {
    const document = addPrimitiveFeature(blank(), {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 5 }
    });
    const bodyId = document.bodyOrder.at(-1)!;
    const derived = await adapter.syncDocument(document);
    const patch = derived.bodyRepresentations[bodyId]!.topology!.faces.find(
      (face: FaceTopology) => face.geometry?.surfaceType === 'sphere'
    )!;
    expect(patch.geometry?.sphereCenter).toBeDefined();
    for (const planeRef of [
      above,
      { type: 'canonical', plane: 'XZ', offset: -20 } as SketchPlaneRef
    ]) {
      const projected = await projectInto(document, derived, planeRef, {
        bodyId,
        kind: 'face',
        topologyId: patch.topologyId,
        hash: patch.hash,
        reference: patch.reference
      });
      expect(projected.objects).toHaveLength(1);
      expect(projected.objects[0]).toMatchObject({ objectKind: 'circle' });
      close((projected.objects[0] as { radius: number }).radius, 5);
      expect(
        projected.derived.sketchProjections?.[projected.objectIds[0]!]
      ).toEqual({ status: 'current' });
    }
  }, 120_000);

  it('traces a sphere sliced by a slab as its zone, over both patches', async () => {
    // Fourth re-check regression: a radius-20 sphere intersected with the
    // slab −4 ≤ z ≤ 4 keeps two patches joined at the equator seam. Each
    // patch alone sees one rim; together they are the zone between both,
    // whose outline from the side is two arcs of 2·asin(4/20) each.
    let document = addPrimitiveFeature(blank(), {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 20 }
    });
    const ball = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Slab',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 60, depth: 8 }
    });
    const slab = document.bodyOrder.at(-1)!;
    const moved = transformBody(document, {
      name: 'Centre slab',
      targetBodyId: slab,
      translation: { x: -30, y: -30, z: -4 }
    });
    const cut = booleanBodies(moved.document, {
      name: 'Band',
      operation: 'intersect',
      targetBodyIds: [ball, slab]
    });
    const derived = await withLineage(cut.document, cut.bodyId);
    const patches = derived.bodyRepresentations[
      cut.bodyId
    ]!.topology!.faces.filter(
      (face: FaceTopology) => face.geometry?.surfaceType === 'sphere'
    );
    expect(patches.length).toBeGreaterThanOrEqual(1);
    const side: SketchPlaneRef = {
      type: 'canonical',
      plane: 'XZ',
      offset: -40
    };
    for (const patch of patches) {
      const linked = patch.reference !== undefined;
      const projected = await projectInto(
        cut.document,
        derived,
        side,
        {
          bodyId: cut.bodyId,
          kind: 'face',
          topologyId: patch.topologyId,
          hash: patch.hash,
          ...(linked ? { reference: patch.reference } : {})
        },
        linked ? 'linked' : 'unlinked'
      );
      expect(projected.objects).toHaveLength(2);
      for (const object of projected.objects) {
        if (object.objectKind !== 'arc') throw new Error(object.objectKind);
        close(object.radius, 20);
        const sweep =
          (((Number(object.endAngleDeg) - Number(object.startAngleDeg)) % 360) +
            360) %
          360;
        close(sweep, (2 * Math.asin(4 / 20)) / DEG, 6);
      }
      if (linked) {
        for (const objectId of projected.objectIds) {
          expect(projected.derived.sketchProjections?.[objectId]).toEqual({
            status: 'current'
          });
        }
      }
    }
  }, 180_000);

  it('keeps two caps no seam joins apart: each traces its own arc', async () => {
    // Fifth re-check regression: the slab −4 ≤ z ≤ 4 subtracted from a
    // radius-20 sphere leaves two caps of one sphere that no seam joins.
    // Each traces its own outline, one arc of 2·acos(4/20), not the band.
    let document = addPrimitiveFeature(blank(), {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 20 }
    });
    const ball = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Slab',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 60, depth: 8 }
    });
    const slab = document.bodyOrder.at(-1)!;
    const moved = transformBody(document, {
      name: 'Centre slab',
      targetBodyId: slab,
      translation: { x: -30, y: -30, z: -4 }
    });
    const cut = booleanBodies(moved.document, {
      name: 'Caps',
      operation: 'subtract',
      targetBodyIds: [ball, slab]
    });
    const derived = await withLineage(cut.document, cut.bodyId);
    const caps = derived.bodyRepresentations[
      cut.bodyId
    ]!.topology!.faces.filter(
      (face: FaceTopology) => face.geometry?.surfaceType === 'sphere'
    );
    expect(caps.length).toBeGreaterThanOrEqual(2);
    const side: SketchPlaneRef = {
      type: 'canonical',
      plane: 'XZ',
      offset: -40
    };
    for (const cap of caps) {
      const projected = await projectInto(
        cut.document,
        derived,
        side,
        {
          bodyId: cut.bodyId,
          kind: 'face',
          topologyId: cap.topologyId,
          hash: cap.hash,
          ...(cap.reference ? { reference: cap.reference } : {})
        },
        cap.reference ? 'linked' : 'unlinked'
      );
      expect(projected.objects).toHaveLength(1);
      const arc = projected.objects[0]!;
      if (arc.objectKind !== 'arc') throw new Error(arc.objectKind);
      const sweep =
        (((Number(arc.endAngleDeg) - Number(arc.startAngleDeg)) % 360) + 360) %
        360;
      close(sweep, (2 * Math.acos(4 / 20)) / DEG, 6);
      if (cap.reference) {
        expect(
          projected.derived.sketchProjections?.[projected.objectIds[0]!]
        ).toEqual({ status: 'current' });
      }
    }
  }, 180_000);

  it('stores the v169 records, round-trips them and refuses them on an older version', async () => {
    const { document, bodyId } = extrudedProfile([
      {
        objectKind: 'spline',
        method: 'fit',
        points: [
          { x: 0, y: 0 },
          { x: 5, y: 25 },
          { x: 25, y: 30 },
          { x: 40, y: 10 },
          { x: 45, y: 0 }
        ]
      },
      { objectKind: 'line', x1: 45, y1: 0, x2: 0, y2: 0 }
    ]);
    const derived = await withLineage(document, bodyId);
    const top = edgesAt(derived, bodyId, 10).find(
      (edge: EdgeTopology) => edge.curve?.type === 'BSPLINE_CURVE'
    )!;
    const projected = await projectInto(
      document,
      derived,
      above,
      { bodyId, kind: 'edge', topologyId: top.topologyId, hash: top.hash },
      'unlinked'
    );
    const saved = JSON.parse(
      JSON.stringify(projected.document)
    ) as ProjectDocument;
    expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(normalizeDocument(saved)).toEqual(projected.document);
    type Version = typeof PROJECT_DOCUMENT_SCHEMA_VERSION;
    expect(() =>
      normalizeDocument({
        ...structuredClone(saved),
        schemaVersion: 168 as Version
      })
    ).toThrow(/require project schema v169/);
    // A label outside its own tolerance is refused as written.
    const spline = projected.objects[0]!;
    expect(() =>
      addSketchObjects(projected.document, {
        sketchId: projected.sketchId,
        objects: [
          {
            ...spline,
            projection: {
              ...spline.projection!,
              approximation: { tolerance: 1e-3, maxDeviation: 2e-3 }
            }
          }
        ]
      })
    ).toThrow(/malformed projection approximation/);
  }, 120_000);
});
