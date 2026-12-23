import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createBodyFeatureIds,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  patternBody,
  updateFeature,
  updateSketchObject
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toFeatureId,
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type EdgeTopology,
  type EntityId,
  type FeatureId,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  applyAnnotationPick,
  pickableEdges,
  repairedAnnotation,
  startAnnotationTool
} from '../apps/web/src/lib/drawing/annotationPicking';
import {
  resolveSheetAnnotations,
  type AnnotationBodies
} from '../apps/web/src/lib/drawing/annotations';

/**
 * #2164: a Ø80 × 10 spindle disc with six pilot bores, one Ø10.4 sketch
 * circle cut through at (25, 0) and repeated six times about Z by a feature
 * pattern. Detail A (4:1) of the top view circles the copy at (−25, 0), and
 * a diameter is placed on that bore's rim in the detail.
 *
 * The feature pattern named each copy's bore face but none of its edges,
 * so every rim pick, in a detail or any other view, stored a hash alone,
 * and the next resize of the sketch circle broke the dimension, a fresh
 * placement and a Re-pick alike. Each rim now carries the lineage of the
 * two named faces it bounds, so a pure diameter change follows the same
 * bore; a copy that is really gone still breaks.
 */

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => adapter.dispose());

const THICKNESS = 10;
const BORE = { x: 25, y: 0 };
/** The copy Detail A circles: the original turned 180° about Z. */
const DETAILED = { x: -25, y: 0 };

const sheetId = 'dsht_spindle' as DrawingSheetId;
const topId = 'dvw_top' as DrawingViewId;
const detailId = 'dvw_detail_a' as DrawingViewId;
const annotationId = 'dann_bore' as DrawingAnnotationId;
const near = (a: number, b: number, tolerance = 1e-6) =>
  Math.abs(a - b) < tolerance;

interface Spindle {
  document: ProjectDocument;
  bodyId: BodyId;
  sketchId: SketchId;
  objectId: EntityId;
  circle: SketchObjectData;
  patternId: FeatureId;
}

function spindle(radius: number, cutId?: string): Spindle {
  const disc = addPrimitiveFeature(
    createProjectDocument('Spindle', toUserId('user_spindle_bores')),
    {
      name: 'Disc',
      primitiveKind: 'cylinder',
      dimensions: { radius: 40, height: THICKNESS }
    }
  );
  const circle: SketchObjectData = {
    objectKind: 'circle',
    radius,
    centerX: BORE.x,
    centerY: BORE.y
  };
  const sketched = addSketchFeature(disc, {
    name: 'Pilot bore',
    plane: 'XY',
    offset: THICKNESS,
    object: circle
  });
  const cut = extrudeSketch(sketched.document, {
    name: 'Pilot bore',
    sketchId: sketched.sketchId,
    distance: -THICKNESS,
    operation: 'cut',
    targetBodyId: disc.bodyOrder[0]!,
    ...(cutId
      ? {
          ids: {
            ...createBodyFeatureIds(),
            featureId: toFeatureId(cutId)
          }
        }
      : {})
  });
  const pattern = patternBody(cut.document, {
    name: 'Bore pattern',
    targetBodyId: cut.bodyId,
    patternKind: 'circular',
    count: 6,
    axis: 'z',
    angleDeg: 360,
    sourceFeatureIds: [listFeaturesInOrder(cut.document).at(-1)!.featureId]
  });
  return {
    document: pattern.document,
    bodyId: pattern.bodyId,
    sketchId: sketched.sketchId,
    objectId: findSketch(sketched.document, sketched.sketchId)!.objectIds[0]!,
    circle,
    patternId: listFeaturesInOrder(pattern.document).at(-1)!.featureId
  };
}

function resized(model: Spindle, radius: number): ProjectDocument {
  return updateSketchObject(model.document, {
    sketchId: model.sketchId,
    objectId: model.objectId,
    data: { ...model.circle, radius } as SketchObjectData
  });
}

async function bodiesOf(document: ProjectDocument): Promise<AnnotationBodies> {
  const derived = await adapter.syncDocument(document);
  expect(derived.warnings).toEqual([]);
  return derived.bodyRepresentations;
}

function sheetOf(bodyId: BodyId, annotations: DrawingAnnotation[] = []) {
  const top: DrawingView = {
    viewId: topId,
    orientation: 'top',
    bodyIds: [bodyId],
    centerMm: { x: 120, y: 150 },
    hiddenLines: false
  };
  const detail: DrawingView = {
    ...top,
    viewId: detailId,
    centerMm: { x: 300, y: 150 },
    detail: {
      sourceViewId: topId,
      label: 'A',
      center: { u: DETAILED.x, v: DETAILED.y },
      radius: 9,
      scale: { numerator: 4, denominator: 1 }
    }
  };
  return {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: [top, detail],
    annotations
  } satisfies DrawingSheet;
}

/** The detailed bore's top rim. */
function detailedRim(bodies: AnnotationBodies, bodyId: BodyId) {
  const found = bodies[bodyId]!.topology!.edges.filter((edge) => {
    const circle = edge.curve?.circle;
    return (
      circle &&
      near(circle.center.x, DETAILED.x) &&
      near(circle.center.y, DETAILED.y) &&
      near(circle.center.z, THICKNESS)
    );
  });
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** Clicks `edge` in Detail A with `tool`, as the sheet does. */
function pickInDetail(
  sheet: DrawingSheet,
  bodies: AnnotationBodies,
  edge: EdgeTopology,
  tool = startAnnotationTool('diameter')
) {
  const detail = sheet.views.find((view) => view.viewId === detailId)!;
  const projection = projectView({
    orientation: detail.orientation,
    hiddenLines: detail.hiddenLines,
    bodies: detail.bodyIds.map((id) => projectionBodyInput(bodies[id]!)!)
  });
  const hit = pickableEdges(sheet, [{ view: detail, projection }], bodies, 'mm')
    .filter((entry) => entry.edge === edge)
    .at(0);
  expect(hit, 'the rim is pickable in Detail A').toBeDefined();
  const picked = applyAnnotationPick(tool, hit!, hit!.page[0]!, detail, bodies);
  expect(picked.ok).toBe(true);
  return picked.ok ? picked.tool : tool;
}

function diameterIn(sheet: DrawingSheet, bodies: AnnotationBodies) {
  const resolved = resolveSheetAnnotations(sheet, bodies, 'mm').get(
    annotationId
  )!;
  if (!resolved.ok) return resolved.reason;
  return resolved.resolved.kind === 'diameter'
    ? resolved.resolved.value
    : resolved.resolved.kind;
}

describe(
  '#2164 detail diameter on a patterned bore',
  { timeout: 180_000 },
  () => {
    it('names only closed rims a repeated bore bounds, never a stock edge', async () => {
      const model = spindle(5.2);
      const edges = (await bodiesOf(model.document))[model.bodyId]!.topology!
        .edges;
      // Twelve bore rims, top and bottom of six bores.
      const named = edges.filter((edge) => edge.reference);
      expect(named).toHaveLength(12);
      for (const edge of named) {
        expect(edge.curve?.circle?.radius).toBeCloseTo(5.2, 6);
      }
      // The disc's own rims lie between two stock faces: two such faces can
      // meet along another edge after a copy moves (review), so the pair
      // names neither.
      const discRims = edges.filter((edge) =>
        near(edge.curve?.circle?.radius ?? 0, 40)
      );
      expect(discRims).toHaveLength(2);
      for (const rim of discRims) expect(rim.reference).toBeUndefined();
    });

    it('keeps the original bore rim named when its feature id holds dots', async () => {
      // Review: an id is any string, so the copies' names cannot be split
      // back into the source and its face.
      const model = spindle(5.2, 'feat_cut.v2');
      const edges = (await bodiesOf(model.document))[model.bodyId]!.topology!
        .edges;
      const rim = edges.find(
        (edge) =>
          edge.curve?.circle &&
          near(edge.curve.circle.center.x, BORE.x) &&
          near(edge.curve.circle.center.y, BORE.y) &&
          near(edge.curve.circle.center.z, THICKNESS)
      )!;
      expect(rim.reference?.lineageName).toContain('feat_cut.v2');
      expect(edges.filter((edge) => edge.reference)).toHaveLength(12);
    });

    it('follows the same copied bore through a resize when freshly placed', async () => {
      const model = spindle(5.2);
      const before = await bodiesOf(model.document);
      const tool = pickInDetail(
        sheetOf(model.bodyId),
        before,
        detailedRim(before, model.bodyId)
      );
      const edge = tool.edges[0]!;
      // The pick records the rim's lineage, not its hash alone.
      expect(edge.reference?.producingFeatureId).toBe(model.patternId);
      const sheet = sheetOf(model.bodyId, [
        {
          annotationId,
          kind: 'diameter',
          viewId: detailId,
          edge,
          placementMm: { x: 10, y: 10 },
          decimals: 2
        }
      ]);
      expect(diameterIn(sheet, before)).toBeCloseTo(10.4, 6);

      const after = await bodiesOf(resized(model, 5.05));
      // The rim's geometry changed, so only its lineage can find it.
      expect(detailedRim(after, model.bodyId).hash).not.toBe(edge.hash);
      expect(diameterIn(sheet, after)).toBeCloseTo(10.1, 6);
    });

    it('keeps a Re-picked diameter on the same bore through the next resize', async () => {
      const model = spindle(5);
      const before = await bodiesOf(model.document);
      const rim = detailedRim(before, model.bodyId);
      // Saved before this fix: the rim's hash alone, which a resize breaks.
      const broken: DrawingAnnotation = {
        annotationId,
        kind: 'diameter',
        viewId: detailId,
        edge: { bodyId: model.bodyId, hash: rim.hash },
        placementMm: { x: 10, y: 10 },
        decimals: 2
      };
      const enlarged = resized(model, 5.2);
      const atEnlarged = await bodiesOf(enlarged);
      expect(diameterIn(sheetOf(model.bodyId, [broken]), atEnlarged)).toBe(
        'not-found'
      );

      // Re-pick on the circle in Detail A.
      const tool = pickInDetail(
        sheetOf(model.bodyId, [broken]),
        atEnlarged,
        detailedRim(atEnlarged, model.bodyId),
        startAnnotationTool('diameter', annotationId, detailId)
      );
      const repaired = repairedAnnotation(broken, tool)!;
      expect(repaired).not.toBeNull();
      const sheet = sheetOf(model.bodyId, [repaired]);
      expect(diameterIn(sheet, atEnlarged)).toBeCloseTo(10.4, 6);

      const after = await bodiesOf(
        resized({ ...model, document: enlarged }, 5.05)
      );
      expect(diameterIn(sheet, after)).toBeCloseTo(10.1, 6);
    });

    it('still breaks when the detailed copy is skipped', async () => {
      const model = spindle(5.2);
      const before = await bodiesOf(model.document);
      const edge = pickInDetail(
        sheetOf(model.bodyId),
        before,
        detailedRim(before, model.bodyId)
      ).edges[0]!;
      const sheet = sheetOf(model.bodyId, [
        {
          annotationId,
          kind: 'diameter',
          viewId: detailId,
          edge,
          placementMm: { x: 10, y: 10 },
          decimals: 2
        }
      ]);
      // The copy's label, as the rim's lineage names its bore face.
      const label = /pattern\.face\.instance\.([^.]+)\./.exec(
        edge.reference!.lineageName
      )![1]!;
      const skipped = updateFeature(model.document, {
        featureId: model.patternId,
        data: { featureKind: 'pattern', skippedInstances: [label] }
      });
      const after = await bodiesOf(skipped);
      expect(
        after[model.bodyId]!.topology!.edges.some(
          (candidate) =>
            candidate.curve?.circle &&
            near(candidate.curve.circle.center.x, DETAILED.x) &&
            near(candidate.curve.circle.center.y, DETAILED.y)
        )
      ).toBe(false);
      expect(diameterIn(sheet, after)).toBe('not-found');
    });
  }
);
