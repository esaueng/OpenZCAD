import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  findFeature,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  patternBody,
  updateFeature,
  type PatternInput
} from '@openzcad/document-core';
import { pathPatternCurves } from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureId,
  type PatternPath,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import {
  IN_PLACE_TOOL_SPECS,
  type InPlaceContext,
  type InPlaceSlots
} from '../apps/web/src/lib/inPlace/tools';

/**
 * #2128: where a saved Path Pattern starts is a property of the feature,
 * not of the order its guide curves were last picked in. Each case goes
 * through the in-place Path pattern request, as the workspace commits it,
 * and the installed Remus pin, and checks the bores of the built plate
 * against their closed form. The issue's fixture: a Ø7 seed bore at
 * (80, 55) on a 180 × 110 × 12 plate, a line from (80, 55) to (116, 55)
 * and a tangent R24 quarter arc about (116, 79) ending at (140, 79); 7
 * copies 12 apart with copy 4 skipped.
 */

const PLATE = { x: 180, y: 110, z: 12 };
const BORE_R = 3.5;
const SEED = { x: 80, y: 55 };
const COUNT = 7;
const SPACING = 12;
const OPTIONS = { repeat: 'features', skip: '4' } as const;
const user = toUserId('user_m02_path_order');

/** The bores, seed first, when the path starts at the line's free end. */
const FROM_LINE: [number, number][] = [
  [80, 55],
  [92, 55],
  [104, 55],
  [116, 55],
  // Copy 4 (48 along, 12 round the arc) is skipped.
  [116 + 24 * Math.sin(1), 79 - 24 * Math.cos(1)],
  [116 + 24 * Math.sin(1.5), 79 - 24 * Math.cos(1.5)]
];

/**
 * The bores when the path starts at the arc's free end, (140, 79): each
 * copy is the seed moved by the station's offset from that start.
 */
const FROM_ARC: [number, number][] = (() => {
  const station = (distance: number): [number, number] => {
    const along = 24 * (Math.PI / 2);
    if (distance <= along) {
      const angle = -distance / 24;
      return [116 + 24 * Math.cos(angle), 79 + 24 * Math.sin(angle)];
    }
    return [116 - (distance - along), 55];
  };
  const [x0, y0] = station(0);
  return [0, 1, 2, 3, 5, 6].map((index) => {
    const [x, y] = station(SPACING * index);
    return [SEED.x + x - x0, SEED.y + y - y0];
  });
})();

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

interface Fixture {
  document: ProjectDocument;
  bodyId: BodyId;
  holeId: FeatureId;
  sketchId: SketchId;
  lineId: string;
  arcId: string;
}

let fixture: Fixture;

/** The plate, its seed bore and the guide sketch on its top. */
beforeAll(async () => {
  let document = addPrimitiveFeature(createProjectDocument('Plate', user), {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: PLATE.x, height: PLATE.y, depth: PLATE.z }
  });
  const bodyId = document.bodyOrder.at(-1)!;
  const derived = await adapter.syncDocument(document);
  const body = derived.bodyRepresentations[bodyId]!;
  // The fixture's coordinates are the plate's own, from its corner.
  expect(body.bbox.min.x).toBeCloseTo(0, 9);
  expect(body.bbox.min.y).toBeCloseTo(0, 9);
  expect(body.bbox.max.z).toBeCloseTo(PLATE.z, 9);
  const top = body.topology!.faces.find(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.z ?? 0) > 0.999 &&
      Math.abs((face.geometry.centroid ?? face.geometry.center).z - PLATE.z) <
        1e-6
  )!;
  document = holeBody(document, {
    name: 'Hole',
    targetBodyId: bodyId,
    faceHash: top.hash,
    ...(top.reference ? { faceReference: top.reference } : {}),
    style: 'simple',
    diameter: 2 * BORE_R,
    depthMode: 'through',
    position: {
      // The top face's u runs along −y.
      u: PLATE.y / 2 - SEED.y,
      v: SEED.x - PLATE.x / 2
    },
    positionAnchor: 'centroid'
  }).document;
  const holeId = listFeaturesInOrder(document).at(-1)!.featureId;
  // The drilled plate is a new body; the pattern repeats the bore on it.
  const drilledId = document.bodyOrder.at(-1)!;
  const sketched = addSketchFeature(document, {
    name: 'Guide',
    planeRef: { type: 'canonical', plane: 'XY', offset: PLATE.z },
    objects: [
      { objectKind: 'line', x1: 80, y1: 55, x2: 116, y2: 55 },
      {
        objectKind: 'arc',
        centerX: 116,
        centerY: 79,
        radius: 24,
        startAngleDeg: -90,
        endAngleDeg: 0
      }
    ]
  });
  const [lineId, arcId] = findSketch(
    sketched.document,
    sketched.sketchId
  )!.objectIds.map(String);
  fixture = {
    document: sketched.document,
    bodyId: drilledId,
    holeId,
    sketchId: sketched.sketchId,
    lineId: lineId!,
    arcId: arcId!
  };
}, 120_000);

function context(
  document: ProjectDocument,
  saved?: InPlaceContext['saved']
): InPlaceContext {
  return {
    sketchViews: [],
    datumAxes: {},
    datumLabel: () => '',
    linearSnap: null,
    sketchPath: (sketchId, entityIds) => {
      const curves = pathPatternCurves(
        document,
        { sketchId, entityIds: [...entityIds] },
        (value) => Number(value)
      );
      return typeof curves === 'string'
        ? curves
        : {
            curves,
            basis: {
              origin: { x: 0, y: 0, z: PLATE.z },
              u: { x: 1, y: 0, z: 0 },
              v: { x: 0, y: 1, z: 0 },
              normal: { x: 0, y: 0, z: 1 }
            }
          };
    },
    ...(saved ? { saved } : {})
  };
}

/** The bore picked to repeat, and the guide curves in the order given. */
function slots(curveIds: readonly string[]): InPlaceSlots {
  return {
    profiles: [],
    axis: null,
    guide: [],
    bodies: [],
    plane: null,
    edges: [],
    refs: [],
    image: null,
    faces: [
      {
        bodyId: fixture.bodyId,
        hash: 1,
        topologyId: 'seed-bore',
        surfaceType: 'cylinder',
        centroid: { x: SEED.x, y: SEED.y, z: PLATE.z / 2 },
        feature: { featureId: fixture.holeId, name: 'Hole' }
      }
    ],
    path: curveIds.map((entityId) => ({
      sketchId: fixture.sketchId,
      entityId
    }))
  };
}

/** The path the tool would commit for these picks. */
function requestedPath(
  document: ProjectDocument,
  curveIds: readonly string[],
  options: Readonly<Record<string, string>> = OPTIONS,
  saved?: InPlaceContext['saved']
): PatternPath {
  const numbers = { count: COUNT, spacing: SPACING };
  const request = IN_PLACE_TOOL_SPECS['path-pattern'].request(
    slots(curveIds),
    numbers,
    options,
    context(document, saved),
    numbers
  );
  if (request?.tool !== 'pattern' || !request.path) {
    throw new Error('The path pattern made no request.');
  }
  expect(request.skippedInstances).toEqual(['4']);
  return request.path;
}

function created(path: PatternPath): {
  document: ProjectDocument;
  featureId: FeatureId;
} {
  const input: PatternInput = {
    name: 'Path pattern',
    targetBodyId: fixture.bodyId,
    sourceFeatureIds: [fixture.holeId],
    patternKind: 'path',
    count: COUNT,
    spacing: SPACING,
    axis: 'x',
    skippedInstances: ['4'],
    path
  };
  const document = patternBody(fixture.document, input).document;
  return {
    document,
    featureId: listFeaturesInOrder(document).at(-1)!.featureId
  };
}

/** An edit's request with these picks, written back as the edit commits. */
function edited(
  document: ProjectDocument,
  featureId: FeatureId,
  curveIds: readonly string[],
  options: Readonly<Record<string, string>> = { ...OPTIONS, start: 'near' }
): ProjectDocument {
  const saved = findFeature(document, featureId)!.data;
  const path = requestedPath(document, curveIds, options, saved);
  return updateFeature(document, {
    featureId,
    data: { featureKind: 'pattern', path }
  });
}

/** World (x, y) of every Ø7 bore's axis, sorted by x then y. */
function bores(derived: DerivedState, bodyId: BodyId): [number, number][] {
  return derived.bodyRepresentations[bodyId]!.topology!.faces.filter(
    (face) =>
      face.geometry?.surfaceType === 'cylinder' &&
      Math.abs(face.geometry.area - 2 * Math.PI * BORE_R * PLATE.z) < 1e-6
  )
    .map((face) => {
      const at = face.geometry!.axisStart!;
      return [at.x, at.y] as [number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

async function expectBores(
  document: ProjectDocument,
  expected: readonly [number, number][]
): Promise<void> {
  const derived = await adapter.syncDocument(document);
  expect(derived.warnings).toEqual([]);
  expect(derived.featureWarnings ?? []).toEqual([]);
  // The pattern's result is the plate's newest body.
  const actual = bores(derived, document.bodyOrder.at(-1)!);
  const sorted = [...expected].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  expect(actual).toHaveLength(sorted.length);
  actual.forEach(([x, y], index) => {
    expect(x).toBeCloseTo(sorted[index]![0], 6);
    expect(y).toBeCloseTo(sorted[index]![1], 6);
  });
}

describe('#2128: a saved Path Pattern keeps its start across pick order', () => {
  it('the two stored forms replay as on main', async () => {
    const { lineId, arcId, sketchId } = fixture;
    // The earliest-listed end curve's free end is the start; reversed
    // takes the other end. Neither the build nor these stored documents
    // change with the fix.
    await expectBores(
      created({ sketchId, entityIds: [lineId, arcId] }).document,
      FROM_LINE
    );
    await expectBores(
      created({ sketchId, entityIds: [arcId, lineId], reversed: true })
        .document,
      FROM_LINE
    );
    await expectBores(
      created({ sketchId, entityIds: [arcId, lineId] }).document,
      FROM_ARC
    );
    expect(FROM_ARC[1]![0]).toBeCloseTo(77.062, 3);
    expect(FROM_ARC[1]![1]).toBeCloseTo(43.494, 3);
  }, 120_000);

  it('either pick order of the open chain makes the same pattern', async () => {
    const { lineId, arcId } = fixture;
    for (const order of [
      [lineId, arcId],
      [arcId, lineId]
    ]) {
      const { document } = created(requestedPath(fixture.document, order));
      await expectBores(document, FROM_LINE);
    }
  }, 120_000);

  it('removing and restoring a guide curve keeps every copy', async () => {
    const { lineId, arcId } = fixture;
    // The issue: line picked first, then the arc; copy 1 at (92, 55).
    const first = created(requestedPath(fixture.document, [lineId, arcId]));
    await expectBores(first.document, FROM_LINE);
    // Edit: click the line off and on again, so it is now listed last.
    const restored = edited(first.document, first.featureId, [arcId, lineId]);
    await expectBores(restored, FROM_LINE);
    // Re-picking in the stored order, or none changed, is the same.
    const same = edited(first.document, first.featureId, [lineId, arcId]);
    await expectBores(same, FROM_LINE);
    // Other end is still the user's to choose, and it is honoured.
    const flipped = edited(first.document, first.featureId, [arcId, lineId], {
      ...OPTIONS,
      start: 'far'
    });
    await expectBores(flipped, FROM_ARC);
  }, 120_000);

  it('an arc-first pattern saved on main keeps its start when re-picked', async () => {
    const { lineId, arcId, sketchId } = fixture;
    // Main stored an arc-first pick as arc–line, reversed, to start at
    // the line's free end, nearer the seed.
    expect(requestedPath(fixture.document, [arcId, lineId])).toEqual({
      sketchId,
      entityIds: [arcId, lineId],
      reversed: true
    });
    const saved = created({
      sketchId,
      entityIds: [arcId, lineId],
      reversed: true
    });
    for (const order of [
      [lineId, arcId],
      [arcId, lineId]
    ]) {
      await expectBores(
        edited(saved.document, saved.featureId, order),
        FROM_LINE
      );
    }
  }, 120_000);
});
