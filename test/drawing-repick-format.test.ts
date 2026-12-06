import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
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
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import { resolveDrawingAnnotation } from '../apps/web/src/lib/drawing/annotations';
import {
  repairNotice,
  repairRefusal,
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
  /** The circle of `radius` about (x, y) highest up the body, as a ref. */
  function rim(model: Model, x: number, y: number, radius: number) {
    const edge = model.bodies[model.bodyId]!.topology!.edges.filter(
      (candidate) => {
        const circle = candidate.curve?.circle;
        return (
          circle !== undefined &&
          Math.abs(circle.radius - radius) < 1e-6 &&
          Math.hypot(circle.center.x - x, circle.center.y - y) < 1e-6
        );
      }
    ).sort((a, b) => b.curve!.circle!.center.z - a.curve!.circle!.center.z)[0]!;
    return {
      bodyId: model.bodyId,
      hash: edge.hash,
      ...(edge.reference ? { reference: edge.reference } : {})
    };
  }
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

  async function counterbored(): Promise<Model> {
    const { document, bodyId } = counterboredPlateDocument();
    const synced = await adapter.syncDocument(document);
    expect(synced.warnings).toEqual([]);
    return { document, bodies: synced.bodyRepresentations, bodyId };
  }

  it('keeps the counterbore rim on its own bore, and refuses naming it where the rim is not the new bore’s', async () => {
    const model = await counterbored();
    // Ø6 bores through an 8 plate at (10, 15) and (30, 15), counterbored
    // Ø11 × 3 deep: the callout names the hole's rim and the counterbore's.
    const counterbore = rim(model, 10, 15, 5.5);
    const previous = diameter(rim(model, 10, 15, 3), {
      counterbore,
      count: 2,
      decimals: 1
    });
    expect(read(previous, model)).toBe('2× Ø6 THRU, CBORE Ø11 × 3 DEEP');

    const same = repairedAnnotation(
      previous,
      repick(previous, rim(model, 10, 15, 3))
    )!;
    expect(same).toEqual(previous);
    expect(refusal(same, model)).toBeNull();
    expect(repairNotice(previous, same)).toBeNull();
    expect(read(same, model)).toBe('2× Ø6 THRU, CBORE Ø11 × 3 DEEP');

    // Onto the other hole's bore, the kept rim is no counterbore of it:
    // refused with the field named, never re-picked without it.
    const other = repairedAnnotation(
      previous,
      repick(previous, rim(model, 30, 15, 3))
    )!;
    expect(other).toMatchObject({ counterbore });
    expect(refusal(other, model)).toBe(
      'These circles no longer make a counterbored hole: a larger bore on the same axis, opening onto the hole. The re-pick keeps its counterbore: re-pick the bore it opens onto, or delete this callout and call the hole out again.'
    );
  }, 180_000);

  it('keeps the countersink rim on its own bore, and refuses naming it where the rim is not the new bore’s', async () => {
    const model = await countersunkPlate(adapter);
    // Ø6 through at (20, 7.5) and (20, 22.5), countersunk Ø12 × 90°.
    const countersink = rim(model, 20, 7.5, 6);
    const previous = diameter(rim(model, 20, 7.5, 3), { countersink });
    expect(read(previous, model)).toBe('Ø6 THRU, CSK Ø12 × 90°');

    const same = repairedAnnotation(
      previous,
      repick(previous, rim(model, 20, 7.5, 3))
    )!;
    expect(same).toEqual(previous);
    expect(refusal(same, model)).toBeNull();
    expect(read(same, model)).toBe('Ø6 THRU, CSK Ø12 × 90°');

    const other = repairedAnnotation(
      previous,
      repick(previous, rim(model, 20, 22.5, 3))
    )!;
    expect(other).toMatchObject({ countersink });
    expect(refusal(other, model)).toBe(
      'These circles no longer make a countersunk hole: a cone on the same axis, opening onto the hole. The re-pick keeps its countersink: re-pick the bore it opens onto, or delete this callout and call the hole out again.'
    );
  }, 180_000);

  it('refuses to keep a counterbore of the same hole in another body (review)', async () => {
    // Two counterbored plates stacked 20 apart on one axis: the callout of
    // the lower re-picked onto the upper's bore keeps the lower's rim.
    const { document: plate, bodyId: lower } = counterboredPlateDocument();
    const stacked = transformBody(plate, {
      name: 'Stack',
      targetBodyId: lower,
      translation: { x: 0, y: 0, z: 20 },
      copy: true
    }).document;
    const upper = stacked.bodyOrder.at(-1)!;
    const synced = await adapter.syncDocument(stacked);
    const both = { ...topView(lower), bodyIds: [lower, upper] };
    const of = (bodyId: BodyId): Model => ({
      document: stacked,
      bodies: synced.bodyRepresentations,
      bodyId
    });
    const counterbore = rim(of(lower), 10, 15, 5.5);
    const previous = diameter(rim(of(lower), 10, 15, 3), { counterbore });
    const crossed = repairedAnnotation(
      previous,
      repick(previous, rim(of(upper), 10, 15, 3))
    )!;
    // It would read, from the upper plate's geometry and the lower's rim.
    expect(
      resolveDrawingAnnotation(crossed, both, synced.bodyRepresentations, 'mm')
    ).toMatchObject({ ok: true });
    expect(repairRefusal(crossed, both, synced.bodyRepresentations, 'mm')).toBe(
      'This counterbore does not open onto the picked bore. The re-pick keeps its counterbore: re-pick the bore it opens onto, or delete this callout and call the hole out again.'
    );
  }, 180_000);

  it('refuses to keep a countersink on a separate coaxial bore (review)', async () => {
    // A 20 plate with a Ø6 × 8 countersunk hole from the top and a separate
    // Ø8 × 4 hole from the bottom on its axis: the top callout re-picked onto
    // the lower bore's floor rim, seen with hidden lines.
    let document = addPrimitiveFeature(
      createProjectDocument('Two holes', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 30, depth: 20 }
      }
    );
    for (const side of ['bottom', 'top'] as const) {
      const bodyId = document.bodyOrder.at(-1)!;
      const built = await adapter.syncDocument(document);
      const face = built.bodyRepresentations[bodyId]!.topology!.faces.find(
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
    const built = await adapter.syncDocument(document);
    expect(built.warnings).toEqual([]);
    const model: Model = {
      document,
      bodies: built.bodyRepresentations,
      bodyId: document.bodyOrder.at(-1)!
    };
    const hidden = { ...topView(model.bodyId), hiddenLines: true };
    const countersink = rim(model, 20, 15, 6);
    const sunk = diameter(rim(model, 20, 15, 3), { countersink });
    expect(read(sunk, model)).toBe('Ø6 × 8 DEEP, CSK Ø12 × 90°');
    const lowerBore = repairedAnnotation(
      sunk,
      repick(sunk, rim(model, 20, 15, 4))
    )!;
    expect(repairRefusal(lowerBore, hidden, model.bodies, 'mm')).toBe(
      'This countersink does not open onto the picked bore. The re-pick keeps its countersink: re-pick the bore it opens onto, or delete this callout and call the hole out again.'
    );
    // Its own bore, still kept.
    const own = repairedAnnotation(sunk, repick(sunk, rim(model, 20, 15, 3)))!;
    expect(own).toEqual(sunk);
    expect(repairRefusal(own, hidden, model.bodies, 'mm')).toBeNull();
  }, 180_000);

  it('refuses to keep a counterbore on a boss standing on its floor (re-check)', async () => {
    // A 40 × 30 × 12 plate with an annular Ø11 recess 6 deep round a Ø6
    // post 4 tall, and a separate Ø6 hole 3 deep from below on the same axis.
    let document = addPrimitiveFeature(
      createProjectDocument('Recess', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 30, depth: 12 }
      }
    );
    let plate = document.bodyOrder.at(-1)!;
    const place = async (
      name: string,
      radius: number,
      height: number,
      z: number,
      operation: 'subtract' | 'union'
    ) => {
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'cylinder',
        dimensions: { radius, height }
      });
      const tool = document.bodyOrder.at(-1)!;
      const box = (await adapter.syncDocument(document)).bodyRepresentations[
        tool
      ]!.bbox;
      document = transformBody(document, {
        name: `Place ${name}`,
        targetBodyId: tool,
        translation: {
          x: 20 - (box.min.x + box.max.x) / 2,
          y: 15 - (box.min.y + box.max.y) / 2,
          z: z - box.min.z
        }
      }).document;
      document = booleanBodies(document, {
        name,
        operation,
        targetBodyIds: [plate, tool]
      }).document;
      plate = document.bodyOrder.at(-1)!;
    };
    await place('Recess', 5.5, 7, 6, 'subtract');
    await place('Post', 3, 4.5, 5.5, 'union');
    await place('Under', 3, 4, -1, 'subtract');
    const built = await adapter.syncDocument(document);
    expect(built.warnings).toEqual([]);
    const model: Model = {
      document,
      bodies: built.bodyRepresentations,
      bodyId: plate
    };
    // The exact solid: the post's foot, a Ø6 rim on the recess floor at
    // z 6, and the recess's Ø11 rim at the top.
    const foot = model.bodies[plate]!.topology!.edges.find((edge) => {
      const circle = edge.curve?.circle;
      return (
        circle !== undefined &&
        Math.abs(circle.radius - 3) < 1e-6 &&
        Math.abs(circle.center.z - 6) < 1e-6
      );
    })!;
    const post: DrawingEdgeRef = {
      bodyId: plate,
      hash: foot.hash,
      ...(foot.reference ? { reference: foot.reference } : {})
    };
    const counterbore = rim(model, 20, 15, 5.5);
    const previous = diameter(rim(model, 20, 15, 3), { counterbore });
    const onPost = repairedAnnotation(previous, repick(previous, post))!;
    // It would read as a counterbored hole through the post and the hole
    // below, which solid material separates.
    expect(read(onPost, model)).toBe('Ø6 THRU, CBORE Ø11 × 6 DEEP');
    expect(repairRefusal(onPost, topView(plate), model.bodies, 'mm')).toBe(
      'This counterbore does not open onto the picked bore. The re-pick keeps its counterbore: re-pick the bore it opens onto, or delete this callout and call the hole out again.'
    );
  }, 180_000);
});
