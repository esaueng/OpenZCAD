import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  setNodeMetadata,
  updateSketchObject
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingEdgeRef,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type EdgeTopology,
  type EntityId,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData
} from '@openzcad/shared';
import { edgeRefFor } from '../apps/web/src/lib/drawing/annotationPicking';
import {
  brokenAnnotationAdvice,
  markBrokenHosts,
  resolveSheetAnnotations,
  type AnnotationBodies,
  type AnnotationResolution
} from '../apps/web/src/lib/drawing/annotations';

/**
 * #2257: a 60 × 30 × 16 plate drilled by three circular sketch cuts (Ø6 at
 * (12, 10), Ø5 at (28, 10), Ø8 at (46, 18)). Datum A sits on a front-view
 * stock edge, B and C on the first two bores' rims in the top view, and a
 * Position frame on the third bore references A, C, B.
 *
 * Moving the Ø5 bore's circle in its own sketch keeps the same entity,
 * sketch, cut and body, so datum C follows the rim's lineage to the bore's
 * new place, with the third bore cut after it. A bore that is really gone
 * breaks C, and the frame referencing C breaks with it, naming C, rather
 * than reading as resolved while exports wait on C.
 */

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => adapter.dispose());

const BORES = [
  { x: 12, y: 10, diameter: 6 },
  { x: 28, y: 10, diameter: 5 },
  { x: 46, y: 18, diameter: 8 }
] as const;
const DEPTH = 16;

interface Bore {
  sketchId: SketchId;
  objectId: EntityId;
  data: SketchObjectData;
  featureNodeId: string;
}

/** The plate and its bores, each a region pick cut through, as the UI cuts. */
function drilledPlate(): {
  document: ProjectDocument;
  bodyId: BodyId;
  bores: Bore[];
} {
  let document = addPrimitiveFeature(
    createProjectDocument('Drilled plate', toUserId('user_datum_bores')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 30, depth: DEPTH }
    }
  );
  let bodyId = document.bodyOrder[0]!;
  const bores: Bore[] = [];
  for (const [index, bore] of BORES.entries()) {
    const data: SketchObjectData = {
      objectKind: 'circle',
      radius: bore.diameter / 2,
      centerX: bore.x,
      centerY: bore.y
    };
    const sketched = addSketchFeature(document, {
      name: `Bore ${index + 1} sketch`,
      planeRef: { type: 'canonical', plane: 'XY', offset: -2 },
      objects: [data]
    });
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const objectId = sketch.objectIds[0]!;
    const [profile] = computeSketchProfileAnalysis(
      [{ id: objectId, data }],
      (value) => Number(value)
    ).profiles;
    const cut = extrudeSketch(sketched.document, {
      name: `Bore ${index + 1}`,
      sketchId: sketched.sketchId,
      distance: DEPTH + 4,
      operation: 'cut',
      targetBodyId: bodyId,
      profiles: [
        {
          profileId: profile!.profileId,
          regionFingerprint: profile!.regionFingerprint,
          samplePoint: profile!.samplePoint,
          sourceArea: profile!.area,
          sourceEntityIds: profile!.sourceEntityIds
        }
      ]
    });
    document = cut.document;
    bodyId = cut.bodyId;
    bores.push({
      sketchId: sketched.sketchId,
      objectId,
      data,
      featureNodeId: listFeaturesInOrder(document).at(-1)!.id
    });
  }
  return { document, bodyId, bores };
}

const sheetId = 'dsht_bores' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;
const topId = 'dvw_top' as DrawingViewId;
const id = (name: string) => `dann_${name}` as DrawingAnnotationId;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

function view(
  viewId: DrawingViewId,
  orientation: DrawingView['orientation'],
  bodyId: BodyId,
  centerMm: { x: number; y: number }
): DrawingView {
  return {
    viewId,
    orientation,
    bodyIds: [bodyId],
    centerMm,
    hiddenLines: false
  };
}

/** The rim a top view draws of the bore centred at (x, y). */
function topRim(edges: readonly EdgeTopology[], x: number, y: number) {
  const found = edges.filter((edge) => {
    const circle = edge.curve?.circle;
    return (
      circle &&
      near(circle.center.x, x) &&
      near(circle.center.y, y) &&
      near(circle.center.z, DEPTH)
    );
  });
  expect(found, `one top rim at (${x}, ${y})`).toHaveLength(1);
  return found[0]!;
}

/** The stock's bottom front edge, along X at y = 0, z = 0. */
function stockEdge(edges: readonly EdgeTopology[]) {
  const found = edges.filter((edge) => {
    if (edge.curve?.type !== 'LINE') return false;
    const ys = edge.points.filter((_, index) => index % 3 === 1);
    const zs = edge.points.filter((_, index) => index % 3 === 2);
    return (
      ys.every((value) => near(value, 0)) && zs.every((value) => near(value, 0))
    );
  });
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The issue's sheet, each reference picked as the drawing picks it. */
function datumSheet(bodies: AnnotationBodies, bodyId: BodyId): DrawingSheet {
  const views = [
    view(frontId, 'front', bodyId, { x: 120, y: 120 }),
    view(topId, 'top', bodyId, { x: 120, y: 220 })
  ];
  const edges = bodies[bodyId]!.topology!.edges;
  const pick = (edge: EdgeTopology, at: DrawingView): DrawingEdgeRef => {
    const ref = edgeRefFor(bodies, bodyId, edge, at);
    expect(ref).not.toBeNull();
    return ref!;
  };
  const rim = (index: number) =>
    pick(topRim(edges, BORES[index]!.x, BORES[index]!.y), views[1]!);
  const annotations: DrawingAnnotation[] = [
    {
      annotationId: id('a'),
      kind: 'datum-feature',
      viewId: frontId,
      leader: pick(stockEdge(edges), views[0]!),
      letter: 'A',
      placementMm: { x: -20, y: -30 }
    },
    {
      annotationId: id('b'),
      kind: 'datum-feature',
      viewId: topId,
      leader: rim(0),
      letter: 'B',
      placementMm: { x: -30, y: -20 }
    },
    {
      annotationId: id('c'),
      kind: 'datum-feature',
      viewId: topId,
      leader: rim(1),
      letter: 'C',
      placementMm: { x: 0, y: -25 }
    },
    {
      annotationId: id('pos'),
      kind: 'feature-control-frame',
      viewId: topId,
      leader: rim(2),
      characteristic: 'position',
      amount: 0.1,
      diameterZone: true,
      datums: [{ letter: 'A' }, { letter: 'C' }, { letter: 'B' }],
      placementMm: { x: 40, y: 30 }
    }
  ];
  return {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views,
    annotations
  };
}

function resolution(
  resolutions: ReadonlyMap<DrawingAnnotationId, AnnotationResolution>,
  name: string
) {
  return resolutions.get(id(name))!;
}

const reason = (
  resolutions: ReadonlyMap<DrawingAnnotationId, AnnotationResolution>,
  name: string
) => {
  const entry = resolution(resolutions, name);
  return entry.ok ? 'ok' : entry.reason;
};

async function bodiesOf(document: ProjectDocument): Promise<AnnotationBodies> {
  const derived = await adapter.syncDocument(document);
  expect(derived.warnings).toEqual([]);
  return derived.bodyRepresentations;
}

describe('#2257 datum on a bore rim', { timeout: 120_000 }, () => {
  it('follows the same bore through a sketch position change', async () => {
    const plate = drilledPlate();
    const before = await bodiesOf(plate.document);
    const sheet = datumSheet(before, plate.bodyId);
    const placed = resolveSheetAnnotations(sheet, before, 'mm');
    for (const name of ['a', 'b', 'c', 'pos'])
      expect(reason(placed, name), name).toBe('ok');

    // The Ø5 circle moves from X 28 to 34 in its own sketch: the same
    // entity, sketch, cut and body, with the Ø8 bore still cut after it.
    const bore = plate.bores[1]!;
    const moved = updateSketchObject(plate.document, {
      sketchId: bore.sketchId,
      objectId: bore.objectId,
      data: { ...bore.data, centerX: 34 } as SketchObjectData
    });
    const after = await bodiesOf(moved);
    const movedRim = topRim(after[plate.bodyId]!.topology!.edges, 34, 10);
    const c = sheet.annotations!.find(
      (annotation) => annotation.annotationId === id('c')
    ) as Extract<DrawingAnnotation, { kind: 'datum-feature' }>;
    // Its rim's geometry changed, so only its lineage can find it.
    expect(movedRim.hash).not.toBe(c.leader!.hash);
    expect(c.leader!.reference).toBeDefined();

    const resolutions = resolveSheetAnnotations(sheet, after, 'mm');
    for (const name of ['a', 'b', 'c', 'pos'])
      expect(reason(resolutions, name), name).toBe('ok');
    // C's leader now points at the moved rim, not where the bore was.
    const resolved = resolution(resolutions, 'c');
    expect(resolved.ok && resolved.resolved.kind).toBe('datum-feature');
    expect(
      resolved.ok &&
        resolved.resolved.kind === 'datum-feature' &&
        resolved.resolved.leaderEdge?.topologyId
    ).toBe(movedRim.topologyId);
  });

  it('breaks the datum of a bore that is gone, and every frame referencing it', async () => {
    const plate = drilledPlate();
    const before = await bodiesOf(plate.document);
    const sheet = datumSheet(before, plate.bodyId);
    // The Ø5 bore's cut suppressed: no rim is left for C to name.
    const gone = setNodeMetadata(plate.document, {
      nodeId: plate.bores[1]!.featureNodeId,
      metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
    const derived = await adapter.syncDocument(gone);
    const after = derived.bodyRepresentations;
    expect(after[plate.bodyId]).toBeDefined();

    const resolutions = resolveSheetAnnotations(sheet, after, 'mm');
    expect(reason(resolutions, 'a')).toBe('ok');
    expect(reason(resolutions, 'b')).toBe('ok');
    expect(reason(resolutions, 'c')).toBe('not-found');
    // The frame's own leader still resolves, but it cannot say what it is
    // measured from: it breaks, naming C.
    const frame = resolution(resolutions, 'pos');
    expect(frame.ok).toBe(false);
    expect(!frame.ok && frame.reason).toBe('datum-broken');
    expect(!frame.ok && frame.message).toMatch(/Datum C\b/);
    // Properties sends the person to C, not to re-pick the frame's own
    // leader, which would leave it broken on another edge.
    if (frame.ok) throw new Error('frame resolved');
    const pos = sheet.annotations!.find(
      (annotation) => annotation.annotationId === id('pos')
    )!;
    expect(brokenAnnotationAdvice(pos, frame)).toMatch(/datum/);
    expect(brokenAnnotationAdvice(pos, frame)).not.toMatch(
      /Re-pick what it measures/
    );
    // And C's repair message names the frame waiting on it.
    const datum = resolution(resolutions, 'c');
    expect(!datum.ok && datum.message).toMatch(
      /The position frame references datum C/
    );
    // The workspace marks the sheet again after hiding leaders: the
    // message says it once.
    const again = markBrokenHosts(sheet, resolutions);
    expect(resolution(again, 'c')).toEqual(datum);
    expect(resolution(again, 'pos')).toEqual(frame);
  });

  it('names every frame waiting on a broken datum, and breaks each one', async () => {
    const plate = drilledPlate();
    const before = await bodiesOf(plate.document);
    const sheet = datumSheet(before, plate.bodyId);
    const front = sheet.annotations!.find(
      (annotation) => annotation.annotationId === id('a')
    ) as Extract<DrawingAnnotation, { kind: 'datum-feature' }>;
    // A parallelism to C on the stock edge, beside the Position frame.
    sheet.annotations!.push({
      annotationId: id('par'),
      kind: 'feature-control-frame',
      viewId: frontId,
      leader: front.leader!,
      characteristic: 'parallelism',
      amount: 0.05,
      datums: [{ letter: 'C' }],
      placementMm: { x: 30, y: -30 }
    });
    const gone = setNodeMetadata(plate.document, {
      nodeId: plate.bores[1]!.featureNodeId,
      metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
    const after = (await adapter.syncDocument(gone)).bodyRepresentations;
    const resolutions = resolveSheetAnnotations(sheet, after, 'mm');
    expect(reason(resolutions, 'pos')).toBe('datum-broken');
    expect(reason(resolutions, 'par')).toBe('datum-broken');
    const datum = resolution(resolutions, 'c');
    expect(!datum.ok && datum.message).toMatch(
      /The position and parallelism frames reference datum C/
    );
    // A second Position frame on C is counted, not folded into the first.
    sheet.annotations!.push({
      ...(sheet.annotations!.find(
        (annotation) => annotation.annotationId === id('pos')
      ) as Extract<DrawingAnnotation, { kind: 'feature-control-frame' }>),
      annotationId: id('pos2'),
      placementMm: { x: 60, y: 30 }
    });
    const twice = resolveSheetAnnotations(sheet, after, 'mm');
    expect(reason(twice, 'pos2')).toBe('datum-broken');
    const counted = resolution(twice, 'c');
    expect(!counted.ok && counted.message).toMatch(
      /The 2 position and parallelism frames reference datum C and stay broken/
    );
  });

  it('sends a cascade’s repair to where it starts, never to a re-pick', async () => {
    const plate = drilledPlate();
    const before = await bodiesOf(plate.document);
    const sheet = datumSheet(before, plate.bodyId);
    const front = sheet.annotations!.find(
      (annotation) => annotation.annotationId === id('a')
    ) as Extract<DrawingAnnotation, { kind: 'datum-feature' }>;
    // Datum D hangs from the Position frame, which references C; a
    // parallelism references D.
    sheet.annotations!.push(
      {
        annotationId: id('d'),
        kind: 'datum-feature',
        viewId: topId,
        attachedTo: id('pos'),
        letter: 'D',
        placementMm: { x: 60, y: 0 }
      },
      {
        annotationId: id('par'),
        kind: 'feature-control-frame',
        viewId: frontId,
        leader: front.leader!,
        characteristic: 'parallelism',
        amount: 0.05,
        datums: [{ letter: 'D' }],
        placementMm: { x: 30, y: -30 }
      }
    );
    const placed = resolveSheetAnnotations(sheet, before, 'mm');
    for (const name of ['c', 'pos', 'd', 'par'])
      expect(reason(placed, name), name).toBe('ok');

    const gone = setNodeMetadata(plate.document, {
      nodeId: plate.bores[1]!.featureNodeId,
      metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
    const after = (await adapter.syncDocument(gone)).bodyRepresentations;
    const resolutions = resolveSheetAnnotations(sheet, after, 'mm');
    // C's rim is gone; the frame on C, D on the frame, and the frame on D
    // all break with it.
    expect(reason(resolutions, 'c')).toBe('not-found');
    expect(reason(resolutions, 'pos')).toBe('datum-broken');
    expect(reason(resolutions, 'd')).toBe('host-broken');
    expect(reason(resolutions, 'par')).toBe('datum-broken');
    // Only C, where the break starts, is told to re-pick: re-picking D
    // would detach it from its frame, and every frame on D would follow.
    const advice = (name: string) => {
      const entry = resolution(resolutions, name);
      if (entry.ok) throw new Error(`${name} resolved`);
      return brokenAnnotationAdvice(
        sheet.annotations!.find(
          (annotation) => annotation.annotationId === id(name)
        )!,
        entry
      );
    };
    expect(advice('c')).toMatch(/Re-pick/);
    for (const name of ['pos', 'd', 'par'])
      expect(advice(name), name).not.toMatch(/re-pick/i);
    // Each says where to go: the frames to their datum, D to its frame.
    expect(advice('pos')).toMatch(/^Repair that datum first/);
    expect(advice('par')).toMatch(/^Repair that datum first/);
    expect(advice('d')).toMatch(/^Repair what it hangs from first/);
  });
});
