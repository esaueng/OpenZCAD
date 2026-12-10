import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  holeBody,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingEdgeRef,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import { resolveDrawingAnnotation } from '../apps/web/src/lib/drawing/annotations';
import {
  repairNotice,
  repairRefusal,
  edgeRefFor,
  repairRimRefusal,
  repairedAnnotation,
  startAnnotationTool
} from '../apps/web/src/lib/drawing/annotationPicking';
import {
  counterboredPlateDocument,
  countersunkPlate
} from './helpers/drawing-dimension-fixtures';

/**
 * #2163: re-picking a dimension's reference keeps every format field the
 * person set, its ISO 286 fit and thread class included, and says so when
 * the new edge cannot carry one instead of dropping it.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_repick' as DrawingSheetId;
const topId = 'dvw_top' as DrawingViewId;
const annotationId = 'dann_bore' as DrawingAnnotationId;

const topView = (bodyId: BodyId) => ({
  viewId: topId,
  orientation: 'top' as const,
  bodyIds: [bodyId],
  centerMm: { x: 120, y: 150 },
  hiddenLines: false
});

function sheetOf(
  bodyId: BodyId,
  annotations: DrawingAnnotation[]
): DrawingSheet {
  return {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'first',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: [topView(bodyId)],
    annotations
  };
}

/** A pin of `radius`, and its top rim seen face-on from above. */
async function pin(radius: number) {
  const document = addPrimitiveFeature(
    createProjectDocument('Pin', toUserId('test')),
    {
      name: 'Pin',
      primitiveKind: 'cylinder',
      dimensions: { radius, height: 12 }
    }
  );
  const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
  const bodyId = document.bodyOrder.at(-1)!;
  const rim = bodies[bodyId]!.topology!.edges.find(
    (edge) => edge.curve?.circle && edge.curve.circle.center.z > 6
  )!;
  const edge: DrawingEdgeRef = {
    bodyId,
    hash: rim.hash,
    ...(rim.reference ? { reference: rim.reference } : {})
  };
  return { document, bodies, bodyId, edge };
}

function diameter(
  edge: DrawingEdgeRef,
  extra: Partial<Record<string, unknown>>
): DrawingAnnotation {
  return {
    annotationId,
    kind: 'diameter',
    viewId: topId,
    edge,
    placementMm: { x: 20, y: 20 },
    ...extra
  };
}

/** A Diameter re-pick of `previous` onto `edge`. */
const repick = (previous: DrawingAnnotation, edge: DrawingEdgeRef) => ({
  ...startAnnotationTool('diameter', previous.annotationId, topId),
  edges: [edge]
});

function label(
  annotation: DrawingAnnotation,
  model: Awaited<ReturnType<typeof pin>>
) {
  const resolved = resolveDrawingAnnotation(
    annotation,
    topView(model.bodyId),
    model.bodies,
    'mm'
  );
  return resolved.ok ? resolved.resolved.label : resolved.message;
}

describe('#2163 a re-pick keeps the format the person set', () => {
  it('keeps an H7 fit across an ISO 286 size band, reads its new limits, and undoes and redoes with it', async () => {
    // Ø7.4 is in 6–10 mm (IT7 15 µm); the resized Ø10.4 in 10–18 (18 µm).
    const before = await pin(3.7);
    const after = await pin(5.2);
    const previous = diameter(before.edge, {
      fit: 'H7',
      decimals: 1,
      prefix: 'BORE',
      suffix: 'TYP'
    });
    expect(label(previous, before)).toBe('BORE Ø7.4 H7 +0.015/0 TYP');

    const repaired = repairedAnnotation(previous, repick(previous, after.edge));
    expect(repaired).toEqual({ ...previous, edge: after.edge });
    expect(
      repairRefusal(repaired!, topView(after.bodyId), after.bodies, 'mm')
    ).toBeNull();
    expect(repairNotice(previous, repaired!)).toBeNull();
    expect(label(repaired!, after)).toBe('BORE Ø10.4 H7 +0.018/0 TYP');

    // Stored as the workspace's re-pick stores it: one undoable update.
    const manager = new CommandManager(after.document);
    manager.execute(
      commandFactories.addDrawingSheet({
        sheet: sheetOf(after.bodyId, [previous])
      })
    );
    const stored = (document: ProjectDocument) =>
      document.drawings!.sheets[0]!.annotations![0]!;
    manager.execute(
      commandFactories.updateDrawingAnnotation(
        { sheetId, annotation: repaired! },
        'Re-pick dimension'
      )
    );
    expect(stored(manager.document)).toEqual(repaired);
    manager.undo();
    expect(stored(manager.document)).toEqual(previous);
    manager.redo();
    expect(stored(manager.document)).toEqual(repaired);
    expect(stored(manager.document)).toMatchObject({ fit: 'H7' });
  }, 180_000);

  it('keeps every other authored format field of a re-picked diameter', async () => {
    const before = await pin(3);
    const after = await pin(4);
    const tolerance = {
      kind: 'deviation',
      upper: 0.02,
      lower: -0.01,
      units: 'mm'
    } as const;
    for (const extra of [
      { decimals: 3, count: 4, prefix: '4×', suffix: 'THRU', tolerance },
      { reference: true, decimals: 0 },
      { threadClass: '6H' }
    ]) {
      const previous = diameter(before.edge, extra);
      expect(
        repairedAnnotation(previous, repick(previous, after.edge))
      ).toEqual({ ...previous, edge: after.edge });
    }
  }, 180_000);

  it('refuses, naming the fit or thread class, when the new edge cannot carry it', async () => {
    const huge = await pin(260);
    const fitted = diameter((await pin(4)).edge, { fit: 'H7' });
    const overTables = repairedAnnotation(fitted, repick(fitted, huge.edge))!;
    expect(overTables).toMatchObject({ fit: 'H7', edge: huge.edge });
    expect(
      repairRefusal(overTables, topView(huge.bodyId), huge.bodies, 'mm')
    ).toBe(
      'This diameter is outside the ISO 286 fit tables (over 0 up to 500 mm), so its fit has no stated limits. The re-pick keeps its fit H7: clear it in Properties to re-pick this edge, or pick another.'
    );

    // A plain pin's rim is no tapped bore: its thread class has no thread.
    const plain = await pin(3);
    const classed = diameter(plain.edge, { threadClass: '6H' });
    const unthreaded = repairedAnnotation(
      classed,
      repick(classed, plain.edge)
    )!;
    expect(
      repairRefusal(unthreaded, topView(plain.bodyId), plain.bodies, 'mm')
    ).toMatch(/no thread to class\. The re-pick keeps its thread class 6H:/);
  }, 180_000);

  it("says when a distance's circle side goes because the new targets hold no circle", () => {
    const bodyId = 'body_plate' as BodyId;
    const circle = { circle: { bodyId, hash: 1 } };
    const line = { line: { bodyId, hash: 2 } };
    const previous = {
      annotationId,
      kind: 'distance',
      viewId: topId,
      from: circle,
      to: line,
      placementMm: { x: 0, y: 0 },
      extent: 'max',
      decimals: 2
    } as unknown as DrawingAnnotation;
    const tool = {
      ...startAnnotationTool('distance', annotationId, topId),
      targets: [line, { line: { bodyId, hash: 3 } }]
    } as unknown as Parameters<typeof repairedAnnotation>[1];
    const repaired = repairedAnnotation(previous, tool)!;
    expect(repaired).not.toHaveProperty('extent');
    expect(repaired).toMatchObject({ decimals: 2 });
    expect(repairNotice(previous, repaired)).toBe(
      'Re-picked. "Measure circles to far sides" was removed: the new targets hold no circle.'
    );
    // Onto a circle again, it keeps its side and has nothing to say.
    const kept = repairedAnnotation(previous, {
      ...tool,
      targets: [circle, line]
    })!;
    expect(kept).toMatchObject({ extent: 'max' });
    expect(repairNotice(previous, kept)).toBeNull();
  });
});

describe('#2510 a re-pick keeps a hole callout’s counterbore or countersink rim', () => {
  type Model = {
    document: ProjectDocument;
    bodies: Awaited<ReturnType<Adapter['syncDocument']>>['bodyRepresentations'];
    bodyId: BodyId;
  };
  const ref = (model: Model, edge: { hash: number; reference?: unknown }) =>
    ({
      bodyId: model.bodyId,
      hash: edge.hash,
      ...(edge.reference ? { reference: edge.reference } : {})
    }) as DrawingEdgeRef;
  const circles = (model: Model, x: number, y: number, radius: number) =>
    model.bodies[model.bodyId]!.topology!.edges.filter((candidate) => {
      const circle = candidate.curve?.circle;
      return (
        circle !== undefined &&
        Math.abs(circle.radius - radius) < 1e-6 &&
        Math.hypot(circle.center.x - x, circle.center.y - y) < 1e-6
      );
    });
  /** The circle of `radius` about (x, y) highest up the body, as a ref. */
  const rim = (model: Model, x: number, y: number, radius: number) =>
    ref(
      model,
      circles(model, x, y, radius).sort(
        (a, b) => b.curve!.circle!.center.z - a.curve!.circle!.center.z
      )[0]!
    );
  /** The circle of `radius` about (x, y) at height `z`, as a ref. */
  const rimAt = (
    model: Model,
    x: number,
    y: number,
    radius: number,
    z: number
  ) =>
    ref(
      model,
      circles(model, x, y, radius).find(
        (edge) => Math.abs(edge.curve!.circle!.center.z - z) < 1e-6
      )!
    );
  const read = (annotation: DrawingAnnotation, model: Model) => {
    const resolved = resolveDrawingAnnotation(
      annotation,
      topView(model.bodyId),
      model.bodies,
      'mm'
    );
    return resolved.ok ? resolved.resolved.label : resolved.message;
  };
  const refusal = (annotation: DrawingAnnotation, model: Model) =>
    repairRefusal(annotation, topView(model.bodyId), model.bodies, 'mm');
  /** What a re-pick off the callout's own edge says, for `field`. */
  const offItsEdge = (field: 'counterbore' | 'countersink') =>
    `This callout's ${field} belongs to the edge it was placed on, which this re-pick leaves. The re-pick keeps its ${field}: re-pick the edge it was placed on, or delete this callout and call the hole out again.`;
  /** `previous` re-picked onto `edge`: refused, its rim kept, named. */
  function refusedOff(
    previous: DrawingAnnotation,
    edge: DrawingEdgeRef,
    field: 'counterbore' | 'countersink',
    message = offItsEdge(field)
  ) {
    const repaired = repairedAnnotation(previous, repick(previous, edge))!;
    expect(repaired).toMatchObject({
      edge,
      [field]: (previous as unknown as Record<string, unknown>)[field]
    });
    expect(repairRimRefusal(previous, repaired)).toBe(message);
    return repaired;
  }
  /** What a re-pick says where the picked edge has no lineage. */
  const pickedUnproven = (field: 'counterbore' | 'countersink') =>
    `This callout's ${field} cannot follow a re-pick: the model keeps no lasting identity for the picked edge, so nothing proves the ${field} still belongs to the picked edge. Delete this callout and call the hole out again.`;
  /** What a re-pick says where the saved edge's lineage proves nothing. */
  const savedUnproven = (field: 'counterbore' | 'countersink') =>
    `This callout's ${field} cannot follow a re-pick: the edge it was saved on has no lasting identity on record, so nothing proves the ${field} still belongs to the picked edge. Delete this callout and call the hole out again.`;
  /** The circle of `radius` about (x, y) at height `z`, as the workspace picks it. */
  const picked = (
    model: Model,
    x: number,
    y: number,
    radius: number,
    z: number
  ) =>
    edgeRefFor(
      model.bodies,
      model.bodyId,
      circles(model, x, y, radius).find(
        (edge) => Math.abs(edge.curve!.circle!.center.z - z) < 1e-6
      )!,
      topView(model.bodyId)
    )!;
  /**
   * `previous` re-picked onto its own edge, which carries lineage: the rim
   * is kept, nothing is refused, and the callout still reads `label`.
   */
  function keptOnOwnEdge(
    previous: DrawingAnnotation & { edge: DrawingEdgeRef },
    model: Model,
    label: string
  ) {
    expect(previous.edge.reference).toBeDefined();
    const same = repairedAnnotation(previous, repick(previous, previous.edge))!;
    expect(same).toEqual(previous);
    expect(repairRimRefusal(previous, same)).toBeNull();
    expect(refusal(same, model)).toBeNull();
    expect(repairNotice(previous, same)).toBeNull();
    expect(read(same, model)).toBe(label);
  }
  /**
   * `previous` with a rim that no longer resolves, re-picked onto its own
   * edge: the rim is kept on the callout, and the re-pick refused, naming it.
   */
  function lostRimRefused(
    previous: DrawingAnnotation & { edge: DrawingEdgeRef },
    model: Model,
    field: 'counterbore' | 'countersink'
  ) {
    const lost = {
      ...previous,
      [field]: { bodyId: model.bodyId, hash: 1 }
    } as DrawingAnnotation;
    const kept = repairedAnnotation(lost, repick(lost, previous.edge))!;
    expect(kept).toEqual(lost);
    expect(repairRimRefusal(lost, kept)).toBeNull();
    expect(refusal(kept, model)).toMatch(
      new RegExp(
        ` The re-pick keeps its ${field}: re-pick the edge it was placed on, or delete this callout and call the hole out again\\.$`
      )
    );
  }

  async function counterbored(): Promise<Model> {
    const { document, bodyId } = counterboredPlateDocument();
    const synced = await adapter.syncDocument(document);
    expect(synced.warnings).toEqual([]);
    return { document, bodies: synced.bodyRepresentations, bodyId };
  }

  /** `document` with a cylinder or cone added, its box's lower centre at (x, y, z). */
  async function placed(
    document: ProjectDocument,
    primitive: Parameters<typeof addPrimitiveFeature>[1],
    at: { x: number; y: number; z: number }
  ) {
    let next = addPrimitiveFeature(document, primitive);
    const bodyId = next.bodyOrder.at(-1)!;
    const box = (await adapter.syncDocument(next)).bodyRepresentations[bodyId]!
      .bbox;
    next = transformBody(next, {
      name: `Place ${primitive.name}`,
      targetBodyId: bodyId,
      translation: {
        x: at.x - (box.min.x + box.max.x) / 2,
        y: at.y - (box.min.y + box.max.y) / 2,
        z: at.z - box.min.z
      }
    }).document;
    return { document: next, bodyId };
  }
  const combine = (
    document: ProjectDocument,
    name: string,
    operation: 'subtract' | 'union',
    targetBodyIds: BodyId[]
  ) => {
    const next = booleanBodies(document, {
      name,
      operation,
      targetBodyIds
    }).document;
    return { document: next, bodyId: next.bodyOrder.at(-1)! };
  };
  const plateOf = (depth: number) =>
    addPrimitiveFeature(createProjectDocument('Plate', toUserId('test')), {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth }
    });
  async function built(document: ProjectDocument, bodyId: BodyId) {
    const synced = await adapter.syncDocument(document);
    expect(synced.warnings).toEqual([]);
    return { document, bodies: synced.bodyRepresentations, bodyId } as Model;
  }

  it('keeps a Counterbore Hole feature’s rim on its own edge, and refuses naming it off that edge', async () => {
    // Two Ø6 counterbore Hole features through an 8 plate, counterbored
    // Ø11 × 3 deep: their edges carry lineage, so the callout's own edge is
    // proven on a re-pick.
    let document = plateOf(8);
    for (const u of [5, -5]) {
      const bodyId = document.bodyOrder.at(-1)!;
      const top = (await adapter.syncDocument(document)).bodyRepresentations[
        bodyId
      ]!.topology!.faces.find(
        (face) => (face.geometry?.normal?.z ?? 0) > 0.99
      )!;
      document = holeBody(document, {
        name: 'Hole',
        targetBodyId: bodyId,
        faceHash: top.hash,
        ...(top.reference ? { faceReference: top.reference } : {}),
        style: 'counterbore',
        diameter: 6,
        counterboreDiameter: 11,
        counterboreDepth: 3,
        depthMode: 'through',
        position: { u, v: 0 },
        positionAnchor: 'outer-centroid'
      }).document;
    }
    const model = await built(document, document.bodyOrder.at(-1)!);
    // As the workspace picks: the stored ref keeps a lineage it can trust.
    const picked = (x: number, y: number, radius: number, z: number) =>
      edgeRefFor(
        model.bodies,
        model.bodyId,
        circles(model, x, y, radius).find(
          (edge) => Math.abs(edge.curve!.circle!.center.z - z) < 1e-6
        )!,
        topView(model.bodyId)
      )!;
    const bore = picked(20, 20, 3, 5);
    expect(bore.reference).toBeDefined();
    const counterbore = picked(20, 20, 5.5, 8);
    const previous = diameter(bore, {
      counterbore,
      count: 2,
      decimals: 1
    });
    expect(read(previous, model)).toBe('2× Ø6 THRU, CBORE Ø11 × 3 DEEP');

    const same = repairedAnnotation(
      previous,
      repick(previous, picked(20, 20, 3, 5))
    )!;
    expect(same).toEqual(previous);
    expect(repairRimRefusal(previous, same)).toBeNull();
    expect(refusal(same, model)).toBeNull();
    expect(repairNotice(previous, same)).toBeNull();
    expect(read(same, model)).toBe('2× Ø6 THRU, CBORE Ø11 × 3 DEEP');

    // Onto the other hole's bore, which has lineage of its own: refused,
    // the rim kept and named.
    refusedOff(previous, picked(20, 10, 3, 5), 'counterbore');

    // A rim that no longer resolves, on its own edge: refused and named,
    // where the bore alone would read.
    const lost = diameter(bore, {
      counterbore: { bodyId: model.bodyId, hash: 1 }
    });
    const kept = repairedAnnotation(lost, repick(lost, bore))!;
    expect(repairRimRefusal(lost, kept)).toBeNull();
    expect(refusal(kept, model)).toMatch(
      / The re-pick keeps its counterbore: re-pick the edge it was placed on, or delete this callout and call the hole out again\.$/
    );

    // A callout saved by hash alone, re-picked onto its edge, which has
    // lineage now: the saved side proves nothing, and the refusal says so.
    const hashOnly = diameter(
      { bodyId: model.bodyId, hash: bore.hash },
      { counterbore }
    );
    refusedOff(hashOnly, bore, 'counterbore', savedUnproven('counterbore'));
    // Re-picked onto its own edge by hash alone: the picked side proves
    // nothing, and the refusal says so.
    refusedOff(
      previous,
      { bodyId: model.bodyId, hash: bore.hash },
      'counterbore',
      pickedUnproven('counterbore')
    );

    // Both bores resized to Ø5: the same edge by lineage, a new hash. The
    // rim may no longer fit it, so the re-pick is refused as changed.
    const resized = Object.values(document.nodes)
      .filter(
        (node) => node.kind === 'feature' && node.data.featureKind === 'hole'
      )
      .reduce(
        (next, node) =>
          updateFeature(next, {
            featureId: (node as { featureId: FeatureId }).featureId,
            data: { featureKind: 'hole', diameter: 5 }
          }),
        document
      );
    const after = await built(resized, model.bodyId);
    const shrunk = edgeRefFor(
      after.bodies,
      after.bodyId,
      circles(after, 20, 20, 2.5).find(
        (edge) => Math.abs(edge.curve!.circle!.center.z - 5) < 1e-6
      )!,
      topView(after.bodyId)
    )!;
    expect(shrunk.hash).not.toBe(bore.hash);
    expect(shrunk.reference?.lineageName).toBe(bore.reference?.lineageName);
    refusedOff(
      previous,
      shrunk,
      'counterbore',
      `This callout's counterbore cannot follow a re-pick of an edge the model has changed since it was placed, so nothing proves the counterbore still fits it. Delete this callout and call the hole out again.`
    );
  }, 180_000);

  it('keeps a sketch-cut counterbore’s rim on its own edge, and refuses naming it off that edge', async () => {
    const model = await counterbored();
    // Ø6 bores through an 8 plate at (10, 15) and (30, 15), counterbored
    // Ø11 × 3 deep by sketch cuts. Each bore's circles, where it meets the
    // counterbore floor and where it leaves the plate, are new edges of a
    // cut, named after the two faces that meet there.
    const previous = diameter(picked(model, 10, 15, 3, 5), {
      counterbore: picked(model, 10, 15, 5.5, 8),
      count: 2,
      decimals: 1
    }) as DrawingAnnotation & { edge: DrawingEdgeRef };
    expect(read(previous, model)).toBe('2× Ø6 THRU, CBORE Ø11 × 3 DEEP');
    keptOnOwnEdge(previous, model, '2× Ø6 THRU, CBORE Ø11 × 3 DEEP');
    // The bore's exit rim on the far face carries lineage too.
    expect(picked(model, 10, 15, 3, 0).reference).toBeDefined();
    // Onto the other hole's bore: refused, the rim kept and named.
    refusedOff(previous, picked(model, 30, 15, 3, 5), 'counterbore');
    // A rim that no longer resolves, on its own edge: refused and named.
    lostRimRefused(previous, model, 'counterbore');
  }, 180_000);

  it('keeps a Countersink Hole feature’s rim on its own edge, and refuses naming it off that edge', async () => {
    const model = await countersunkPlate(adapter);
    // Ø6 through at (20, 7.5) and (20, 22.5), countersunk Ø12 × 90°. The
    // cone is named, so the bore's edge into it and its outer rim on the
    // top face are boundaries between named faces.
    const sink = picked(model, 20, 7.5, 6, 8);
    expect(sink.reference).toBeDefined();
    const previous = diameter(picked(model, 20, 7.5, 3, 5), {
      countersink: sink
    }) as DrawingAnnotation & { edge: DrawingEdgeRef };
    expect(read(previous, model)).toBe('Ø6 THRU, CSK Ø12 × 90°');
    keptOnOwnEdge(previous, model, 'Ø6 THRU, CSK Ø12 × 90°');
    refusedOff(previous, picked(model, 20, 22.5, 3, 5), 'countersink');
    lostRimRefused(previous, model, 'countersink');
  }, 180_000);

  it('refuses a counterbore re-picked onto the same hole in another body (review)', async () => {
    // Two counterbored plates stacked 20 apart on one axis: the callout of
    // the lower re-picked onto the upper's bore would read from the upper
    // plate's geometry and the lower's rim.
    const { document: plate, bodyId: lower } = counterboredPlateDocument();
    const stacked = transformBody(plate, {
      name: 'Stack',
      targetBodyId: lower,
      translation: { x: 0, y: 0, z: 20 },
      copy: true
    }).document;
    const upper = stacked.bodyOrder.at(-1)!;
    const synced = await adapter.syncDocument(stacked);
    const of = (bodyId: BodyId): Model => ({
      document: stacked,
      bodies: synced.bodyRepresentations,
      bodyId
    });
    const previous = diameter(rim(of(lower), 10, 15, 3), {
      counterbore: rim(of(lower), 10, 15, 5.5)
    });
    const crossed = refusedOff(
      previous,
      rim(of(upper), 10, 15, 3),
      'counterbore'
    );
    expect(
      resolveDrawingAnnotation(
        crossed,
        { ...topView(lower), bodyIds: [lower, upper] },
        synced.bodyRepresentations,
        'mm'
      )
    ).toMatchObject({ ok: true });
  }, 180_000);

  it('refuses a countersink re-picked onto a separate coaxial bore (review)', async () => {
    // A 20 plate with a Ø6 × 8 countersunk hole from the top and a separate
    // Ø8 × 4 hole from the bottom on its axis.
    let document = plateOf(20);
    for (const side of ['bottom', 'top'] as const) {
      const bodyId = document.bodyOrder.at(-1)!;
      const synced = await adapter.syncDocument(document);
      const face = synced.bodyRepresentations[bodyId]!.topology!.faces.find(
        (candidate) =>
          candidate.geometry?.surfaceType === 'plane' &&
          (side === 'top' ? 1 : -1) * (candidate.geometry.normal?.z ?? 0) >
            0.999 &&
          Math.abs(
            (candidate.geometry.centroid ?? candidate.geometry.center).z -
              (side === 'top' ? 20 : 0)
          ) < 1e-6
      )!;
      document = holeBody(document, {
        name: 'Hole',
        targetBodyId: bodyId,
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        ...(side === 'top'
          ? {
              style: 'countersink' as const,
              diameter: 6,
              depthMode: 'blind' as const,
              depth: 8,
              countersinkDiameter: 12,
              countersinkAngleDeg: 90
            }
          : {
              style: 'simple' as const,
              diameter: 8,
              depthMode: 'blind' as const,
              depth: 4
            }),
        position: { u: 0, v: 0 },
        positionAnchor: 'outer-centroid'
      }).document;
    }
    const model = await built(document, document.bodyOrder.at(-1)!);
    const sunk = diameter(rim(model, 20, 15, 3), {
      countersink: rim(model, 20, 15, 6)
    });
    expect(read(sunk, model)).toBe('Ø6 × 8 DEEP, CSK Ø12 × 90°');
    refusedOff(sunk, rim(model, 20, 15, 4), 'countersink');
    // Its own edge carries lineage: kept.
    keptOnOwnEdge(
      sunk as DrawingAnnotation & { edge: DrawingEdgeRef },
      model,
      'Ø6 × 8 DEEP, CSK Ø12 × 90°'
    );
  }, 180_000);

  it('refuses a counterbore re-picked onto a post standing on its floor (re-check)', async () => {
    // A 40 × 30 × 12 plate with an annular Ø11 recess 6 deep round a Ø6
    // post 4 tall, and a separate Ø6 hole 3 deep from below on the same axis.
    let document = plateOf(12);
    let plate = document.bodyOrder.at(-1)!;
    const at = (z: number) => ({ x: 20, y: 15, z });
    const cylinder = (name: string, radius: number, height: number) => ({
      name,
      primitiveKind: 'cylinder' as const,
      dimensions: { radius, height }
    });
    for (const [tool, z, operation] of [
      [cylinder('Recess', 5.5, 7), 6, 'subtract'],
      [cylinder('Post', 3, 4.5), 5.5, 'union'],
      [cylinder('Under', 3, 4), -1, 'subtract']
    ] as const) {
      const added = await placed(document, tool, at(z));
      ({ document, bodyId: plate } = combine(
        added.document,
        tool.name,
        operation,
        [plate, added.bodyId]
      ));
    }
    const model = await built(document, plate);
    const previous = diameter(rim(model, 20, 15, 3), {
      counterbore: rim(model, 20, 15, 5.5)
    });
    // Onto the post's foot it would read as a counterbored hole through the
    // post and the hole below, which solid material separates.
    const onPost = refusedOff(
      previous,
      rimAt(model, 20, 15, 3, 6),
      'counterbore'
    );
    expect(read(onPost, model)).toBe('Ø6 THRU, CBORE Ø11 × 6 DEEP');
  }, 180_000);

  it('refuses a bore rim re-picked onto the post a Subtract edited into a Union leaves in its place (review)', async () => {
    // A 12 plate with a Ø11 recess 6 deep, and a Ø6 pin 6 long from 4.5 up
    // subtracted from its floor: a counterbored blind hole. Edited into a
    // Union, the same pin stands on the floor as a post, its foot exactly
    // where the bore's rim was, with its hash and between the same faces.
    let document = plateOf(12);
    let plate = document.bodyOrder.at(-1)!;
    const at = (z: number) => ({ x: 20, y: 15, z });
    for (const [name, radius, height, z] of [
      ['Recess', 5.5, 7, 6],
      ['Pin', 3, 6, 4.5]
    ] as const) {
      const added = await placed(
        document,
        {
          name,
          primitiveKind: 'cylinder',
          dimensions: { radius, height }
        },
        at(z)
      );
      ({ document, bodyId: plate } = combine(added.document, name, 'subtract', [
        plate,
        added.bodyId
      ]));
    }
    const model = await built(document, plate);
    const previous = diameter(picked(model, 20, 15, 3, 6), {
      counterbore: picked(model, 20, 15, 5.5, 12)
    }) as DrawingAnnotation & { edge: DrawingEdgeRef };
    keptOnOwnEdge(previous, model, read(previous, model));

    const pin = Object.values(document.nodes).find(
      (node) =>
        node.kind === 'feature' &&
        node.name === 'Pin' &&
        node.data.featureKind === 'boolean'
    ) as { featureId: FeatureId; data: { targetBodyIds: BodyId[] } };
    const edited = updateFeature(document, {
      featureId: pin.featureId,
      data: {
        featureKind: 'boolean',
        operation: 'union',
        targetBodyIds: pin.data.targetBodyIds
      }
    });
    const after = await built(edited, plate);
    const foot = picked(after, 20, 15, 3, 6);
    expect(foot.hash).toBe(previous.edge.hash);
    // The cut's rim and the fuse's foot are named apart, so the re-pick
    // leaves the callout's own edge: refused, the counterbore named.
    expect(foot.reference?.lineageName).not.toBe(
      previous.edge.reference?.lineageName
    );
    refusedOff(previous, foot, 'counterbore');
  }, 180_000);

  it('names no countersink a Hole did not cut: a coaxial cone already on the part keeps its own (review)', async () => {
    // A 12 plate with a Ø5 through hole countersunk Ø12 × 90° from below,
    // a Ø14 pocket 4 deep from the top, and a Ø6 × 5 blind hole countersunk
    // Ø12 × 90° from the top face. The pocket clears the top countersink, so
    // the top Hole cuts only its bore, but the bottom cone lies on the
    // double cone about the apex the top countersink would have had.
    let document = plateOf(12);
    let plate = document.bodyOrder.at(-1)!;
    const planeAt = async (z: number, up: boolean) => {
      const synced = await adapter.syncDocument(document);
      return synced.bodyRepresentations[plate]!.topology!.faces.find(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          (up ? 1 : -1) * (face.geometry.normal?.z ?? 0) > 0.999 &&
          Math.abs((face.geometry.centroid ?? face.geometry.center).z - z) <
            1e-6
      )!;
    };
    const drill = (
      face: Awaited<ReturnType<typeof planeAt>>,
      name: string,
      hole: Partial<Parameters<typeof holeBody>[1]>
    ) => {
      const drilled = holeBody(document, {
        name,
        targetBodyId: plate,
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'countersink',
        countersinkDiameter: 12,
        countersinkAngleDeg: 90,
        diameter: 6,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'outer-centroid',
        ...hole
      });
      document = drilled.document;
      plate = drilled.bodyId;
    };
    drill(await planeAt(0, false), 'Bottom', { diameter: 5 });
    const pocket = await placed(
      document,
      {
        name: 'Pocket',
        primitiveKind: 'cylinder',
        dimensions: { radius: 7, height: 5 }
      },
      { x: 20, y: 15, z: 8 }
    );
    ({ document, bodyId: plate } = combine(
      pocket.document,
      'Pocket',
      'subtract',
      [plate, pocket.bodyId]
    ));
    drill(await planeAt(12, true), 'Top', { depthMode: 'blind', depth: 5 });
    const model = await built(document, plate);
    const top = Object.values(document.nodes).find(
      (node) =>
        node.kind === 'feature' &&
        node.name === 'Top' &&
        node.data.featureKind === 'hole'
    ) as { featureId: FeatureId };
    const topology = model.bodies[plate]!.topology!;
    // The top Hole cut its bore…
    expect(
      topology.faces.some(
        (face) =>
          face.reference?.producingFeatureId === top.featureId &&
          face.reference.lineageName === 'hole.face.bore'
      )
    ).toBe(true);
    // …but no cone: neither the bottom cone nor its rims take its name.
    const topCone = JSON.stringify([top.featureId, 'hole.face.countersink']);
    expect(
      topology.faces.filter(
        (face) =>
          face.reference?.producingFeatureId === top.featureId &&
          face.reference.lineageName === 'hole.face.countersink'
      )
    ).toEqual([]);
    expect(
      topology.edges.filter((edge) =>
        edge.reference?.lineageName.includes(JSON.stringify(topCone))
      )
    ).toEqual([]);
  }, 180_000);

  it('refuses a countersink re-picked onto a stem flaring into a head (re-check)', async () => {
    // A solid Ø6 stem 10 tall flaring at 90° into a flat Ø11 head: a boss,
    // no hole at all.
    let { document, bodyId: stem } = await placed(
      createProjectDocument('Stem', toUserId('test')),
      {
        name: 'Stem',
        primitiveKind: 'cylinder',
        dimensions: { radius: 3, height: 10 }
      },
      { x: 20, y: 15, z: 0 }
    );
    const flare = await placed(
      document,
      {
        name: 'Flare',
        primitiveKind: 'cone',
        dimensions: { bottomRadius: 3, topRadius: 5.5, height: 2.5 }
      },
      { x: 20, y: 15, z: 10 }
    );
    ({ document, bodyId: stem } = combine(flare.document, 'Head', 'union', [
      stem,
      flare.bodyId
    ]));
    const model = await built(document, stem);
    // Placed on the stem's foot with the head's rim as its countersink,
    // then re-picked onto the stem where it flares.
    const previous = diameter(rimAt(model, 20, 15, 3, 0), {
      countersink: rim(model, 20, 15, 5.5)
    });
    refusedOff(previous, rimAt(model, 20, 15, 3, 10), 'countersink');
    // Without the rim, the stem reads as what it is: a plain Ø6.
    expect(read(diameter(rimAt(model, 20, 15, 3, 10), {}), model)).toBe('Ø6');
  }, 180_000);

  it('refuses a counterbore re-picked onto the inner wall of a slot in its floor (re-check)', async () => {
    // A 12 plate with an Ø11 pocket 6 deep, and a ring slot between radii 3
    // and 4 cut 4 into its floor, leaving solid material at the centre.
    let document = plateOf(12);
    let plate = document.bodyOrder.at(-1)!;
    const at = (z: number) => ({ x: 20, y: 15, z });
    let added = await placed(
      document,
      {
        name: 'Pocket',
        primitiveKind: 'cylinder',
        dimensions: { radius: 5.5, height: 7 }
      },
      at(6)
    );
    ({ document, bodyId: plate } = combine(
      added.document,
      'Pocket',
      'subtract',
      [plate, added.bodyId]
    ));
    const outer = await placed(
      document,
      {
        name: 'Outer',
        primitiveKind: 'cylinder',
        dimensions: { radius: 4, height: 4.5 }
      },
      at(2)
    );
    added = await placed(
      outer.document,
      {
        name: 'Inner',
        primitiveKind: 'cylinder',
        dimensions: { radius: 3, height: 6 }
      },
      at(1.5)
    );
    const ring = combine(added.document, 'Ring', 'subtract', [
      outer.bodyId,
      added.bodyId
    ]);
    ({ document, bodyId: plate } = combine(ring.document, 'Slot', 'subtract', [
      plate,
      ring.bodyId
    ]));
    const model = await built(document, plate);
    // Placed on the slot's outer floor rim with the pocket's rim as its
    // counterbore, then re-picked onto the slot's inner wall at the floor.
    const previous = diameter(rimAt(model, 20, 15, 4, 2), {
      counterbore: rim(model, 20, 15, 5.5)
    });
    refusedOff(
      previous,
      rimAt(model, 20, 15, 3, 6),
      'counterbore',
      savedUnproven('counterbore')
    );
    // Without the rim, the inner wall reads as what it is: a plain Ø6.
    expect(read(diameter(rimAt(model, 20, 15, 3, 6), {}), model)).toBe('Ø6');
  }, 180_000);
  /**
   * A 40 × 30 × 20 plate drilled from below, a fixed countersink cone cut
   * over one hole, and the two holes then swapped (re-check of #2815).
   */
  async function swappedBores() {
    // A 40 × 30 × 20 plate drilled from below: a Ø6 hole 4 deep at x 30,
    // a Ø6 hole through at x 20, then a fixed 90° countersink cone cut from
    // the top at x 20. The callout is placed on the through hole's bottom
    // rim, seen from below, with the cone's rim as its countersink.
    let document = plateOf(20);
    async function drill(name: string, u: number, depth?: number) {
      const bodyId = document.bodyOrder.at(-1)!;
      const built = await adapter.syncDocument(document);
      expect(built.warnings).toEqual([]);
      const face = built.bodyRepresentations[bodyId]!.topology!.faces.find(
        (candidate) =>
          (candidate.geometry?.normal?.z ?? 0) < -0.99 &&
          Math.abs(candidate.geometry!.center.z) < 1e-6
      )!;
      document = holeBody(document, {
        name,
        targetBodyId: bodyId,
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'simple',
        diameter: 6,
        ...(depth === undefined
          ? { depthMode: 'through' as const }
          : { depthMode: 'blind' as const, depth }),
        position: { u, v: 0 },
        positionAnchor: 'outer-centroid'
      }).document;
    }
    await drill('Blind', 10, 4);
    await drill('Through', 0);
    const sink = await placed(
      document,
      {
        name: 'Sink',
        primitiveKind: 'cone',
        dimensions: { bottomRadius: 2, topRadius: 7, height: 5 }
      },
      { x: 20, y: 15, z: 16 }
    );
    ({ document } = combine(sink.document, 'Sink', 'subtract', [
      document.bodyOrder.at(-1)!,
      sink.bodyId
    ]));
    const bodyId = document.bodyOrder.at(-1)!;
    const below = {
      viewId: topId,
      orientation: 'bottom' as const,
      bodyIds: [bodyId],
      centerMm: { x: 120, y: 150 },
      hiddenLines: true
    };
    const readBelow = (annotation: DrawingAnnotation, model: Model) => {
      const resolved = resolveDrawingAnnotation(
        annotation,
        below,
        model.bodies,
        'mm'
      );
      return resolved.ok ? resolved.resolved.label : resolved.message;
    };
    const picked = (model: Model, x: number, radius: number, z: number) =>
      edgeRefFor(
        model.bodies,
        bodyId,
        circles(model, x, 15, radius).find(
          (edge) => Math.abs(edge.curve!.circle!.center.z - z) < 1e-6
        )!,
        below
      )!;
    const before = await built(document, bodyId);
    const stored = picked(before, 20, 3, 0);
    const previous = diameter(stored, {
      countersink: picked(before, 20, 6, 20)
    });
    expect(stored.reference).toBeDefined();
    expect(readBelow(previous, before)).toBe('Ø6 THRU, CSK Ø12 × 90°');

    // The two holes swap places: the 4 deep one now sits under the cone,
    // its bottom rim where the through hole's was, and with its hash.
    for (const [name, u] of [
      ['Blind', 0],
      ['Through', 10]
    ] as const) {
      const feature = Object.values(document.nodes).find(
        (node) =>
          node.kind === 'feature' &&
          node.name === name &&
          node.data.featureKind === 'hole'
      ) as { featureId: FeatureId };
      document = updateFeature(document, {
        featureId: feature.featureId,
        data: { featureKind: 'hole', position: { u, v: 0 } }
      });
    }
    const after = await built(document, bodyId);
    const blind = picked(after, 20, 3, 0);
    expect(blind.hash).toBe(stored.hash);
    // The same boolean made both rims; their lineage names the bore.
    expect(blind.reference?.lineageName).not.toBe(
      stored.reference?.lineageName
    );
    return { after, stored, blind, previous, picked, readBelow };
  }

  it('refuses a countersink re-picked onto another bore that took its edge’s hash (re-check)', async () => {
    const { after, blind, previous, readBelow } = await swappedBores();
    // Re-picked onto the 4 deep hole, which the cone 12 above never meets.
    const kept = repairedAnnotation(previous, repick(previous, blind))!;
    // Kept, the rim names a cone that never meets that hole: the callout
    // breaks rather than state a THRU hole the part does not have (#2842).
    expect(readBelow(kept, after)).toBe(
      'These circles no longer make a countersunk hole: a cone on the same axis, opening onto the hole.'
    );
    // Same body and hash, another lineage: refused, the rim named.
    refusedOff(previous, blind, 'countersink');
  }, 180_000);

  it('refuses a rim whose stored lineage does not prove its own edge (re-check)', async () => {
    const { after, blind, picked, readBelow } = await swappedBores();
    // A callout saved on the 4 deep hole's rim whose stored witness is
    // another edge's: its body, hash and lineage name match the rim, but
    // the reference does not fingerprint to its own hash.
    // The through hole's bottom rim, now under no cone.
    const through = after.bodies[after.bodyId]!.topology!.edges.find(
      (edge) =>
        edge.hash !== blind.hash &&
        Math.abs((edge.curve?.circle?.radius ?? 0) - 3) < 1e-6 &&
        Math.abs(edge.curve!.circle!.center.z) < 1e-6
    )!;
    const other = edgeRefFor(after.bodies, after.bodyId, through, {
      viewId: topId
    })!;
    expect(other.reference).toBeDefined();
    const forged = {
      ...blind,
      reference: { ...blind.reference!, witness: other.reference!.witness }
    } as DrawingEdgeRef;
    const countersink = picked(after, 20, 6, 20);
    const previous = diameter(forged, { countersink });
    expect(readBelow(previous, after)).not.toMatch(/^Ø/);
    // Re-picked onto the rim it names, which supplies a valid witness.
    const repaired = repairedAnnotation(previous, repick(previous, blind))!;
    expect(repaired).toMatchObject({
      edge: blind,
      countersink
    });
    expect(repairRimRefusal(previous, repaired)).toBe(
      savedUnproven('countersink')
    );
  }, 180_000);
});
