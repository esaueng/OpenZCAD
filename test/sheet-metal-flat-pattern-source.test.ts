import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  sheetMetalBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  flatPatternDxf,
  flatPatternSvg,
  type SheetMetalFlatPattern
} from '@openzcad/kernel-adapter/sheet-metal-flat-pattern';
import {
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type EntityId,
  type FeatureId,
  type ProjectDocument,
  type SketchObjectData,
  type SketchPlaneRef
} from '@openzcad/shared';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';

/**
 * #2458 (M16): a flat pattern goes straight to a laser or a punch, so it
 * must come from geometry that is current for the model. A sheet whose
 * blank is a linked projection keeps folding from the projection's last
 * valid geometry when the projected edges go away, with no failure; its
 * flat pattern refuses, naming the sketch, and writes no DXF or SVG.
 */
const user = toUserId('user_flat_pattern_source');

/** The edges of a body's face at height `z`. */
function edgesAt(
  derived: DerivedState,
  bodyId: BodyId,
  z: number
): EdgeTopology[] {
  const edges = derived.bodyRepresentations[bodyId]?.topology?.edges ?? [];
  return edges.filter((edge) => {
    const n = edge.points.length;
    return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - z) < 1e-9;
  });
}

const planeAt = (offset: number): SketchPlaneRef => ({
  type: 'canonical',
  plane: 'XY',
  offset
});

/** A linked projection of `edge` of `bodyId` onto the plane at `onto`. */
function linked(
  edge: EdgeTopology,
  bodyId: BodyId,
  onto: SketchPlaneRef,
  construction = false
): SketchObjectData {
  const outcome = projectEdgeToSketch(
    projectableCurveFromTopology(edge),
    frameForPlaneRef(onto, (value) => Number(value))
  );
  if (outcome.status !== 'projected') throw new Error(outcome.reason);
  return {
    ...outcome.data,
    ...(construction ? { construction: true } : {}),
    projection: {
      mode: 'linked',
      source: { bodyId, edgeReference: edge.reference! }
    }
  } as SketchObjectData;
}

/** The extent of a set of projected lines, in sketch coordinates. */
function extent(objects: readonly SketchObjectData[]) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const object of objects) {
    if (object.objectKind !== 'line') throw new Error('Expected lines.');
    xs.push(Number(object.x1), Number(object.x2));
    ys.push(Number(object.y1), Number(object.y2));
  }
  return {
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    y0: Math.min(...ys),
    y1: Math.max(...ys)
  };
}

/** A construction bend line across the middle of `box`, along y. */
function bendLine(box: ReturnType<typeof extent>): SketchObjectData {
  const x = (box.x0 + box.x1) / 2;
  return {
    objectKind: 'line',
    x1: x,
    y1: box.y0,
    x2: x,
    y2: box.y1,
    construction: true
  };
}

interface Sheet {
  document: ProjectDocument;
  featureId: FeatureId;
  /** The feature that made the projected body: deleting it breaks the link. */
  sourceFeatureId: FeatureId;
}

describe('flat-pattern source validity (#2458)', { timeout: 240_000 }, () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  const rebuild = async (document: ProjectDocument) => ({
    ...document,
    derived: await adapter.syncDocument(document)
  });

  async function block(document: ProjectDocument) {
    const next = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 5 }
    });
    const bodyId = next.bodyOrder.at(-1)!;
    const feature = listFeaturesInOrder(next).find(
      (entry) => entry.bodyId === bodyId
    )!;
    return { document: next, bodyId, featureId: feature.featureId };
  }

  /**
   * A sheet "Bracket" folded once from a blank in sketch "Blank" at
   * `offset`: `blank` are the blank's outline objects, and a construction
   * bend line crosses the middle of `box`; `extra` objects are drawn beside
   * them.
   */
  function sheet(
    document: ProjectDocument,
    offset: number,
    blank: SketchObjectData[],
    extra: SketchObjectData[] = [],
    box = extent(blank)
  ) {
    const sketched = addSketchFeature(document, {
      name: 'Blank',
      planeRef: planeAt(offset),
      objects: [...blank, bendLine(box), ...extra]
    });
    const ids = [
      ...findSketch(sketched.document, sketched.sketchId)!.objectIds
    ];
    const lineId = ids[blank.length] as EntityId;
    const folded = sheetMetalBody(sketched.document, {
      name: 'Bracket',
      sketchId: sketched.sketchId,
      profiles: [{ all: true, sourceEntityIds: ids.slice(0, blank.length) }],
      thickness: 1,
      bendRadius: 1,
      kFactor: 0.44,
      relief: { shape: 'none' },
      bends: [
        {
          id: 'b1',
          line: { sketchId: sketched.sketchId, objectId: lineId },
          angleDeg: 90,
          direction: 'up'
        }
      ]
    });
    const feature = listFeaturesInOrder(folded.document).find(
      (entry) => entry.bodyId === folded.bodyId
    )!;
    return { document: folded.document, featureId: feature.featureId };
  }

  /** A sheet whose blank is the Block's top edges, linked. */
  async function linkedSheet(): Promise<Sheet> {
    const made = await block(
      createProjectDocument('Flat pattern source', user)
    );
    const edges = edgesAt(
      await adapter.syncDocument(made.document),
      made.bodyId,
      5
    );
    expect(edges).toHaveLength(4);
    const { document, featureId } = sheet(
      made.document,
      8,
      edges.map((edge) => linked(edge, made.bodyId, planeAt(8)))
    );
    return {
      document: await rebuild(document),
      featureId,
      sourceFeatureId: made.featureId
    };
  }

  const flatPattern = (document: ProjectDocument, featureId: FeatureId) =>
    adapter.sheetMetalFlatPattern(document, featureId, {
      failures: exportFailureReader
    });

  /** The files the dialog would offer for `pattern`. */
  const files = (pattern: SheetMetalFlatPattern) => [
    flatPatternDxf(pattern, 'mm'),
    flatPatternSvg(pattern, { units: 'mm' })
  ];

  it('exports a sheet whose linked blank resolves', async () => {
    const { document, featureId } = await linkedSheet();
    expect(
      Object.values(document.derived.sketchProjections ?? {}).every(
        (state) => state.status !== 'broken'
      )
    ).toBe(true);
    const pattern = await flatPattern(document, featureId);
    expect(pattern.bends).toHaveLength(1);
    for (const text of files(pattern)) expect(text.length).toBeGreaterThan(0);
  });

  it('refuses a sheet folded from a broken linked projection, and writes no file', async () => {
    const { document, featureId, sourceFeatureId } = await linkedSheet();
    // The projected edges' body is gone: Blank keeps its last valid outline
    // and the sheet still folds from it, with no failure.
    const stale = await rebuild(
      deleteFeature(document, { featureId: sourceFeatureId })
    );
    expect(
      Object.values(stale.derived.sketchProjections ?? {}).filter(
        (state) => state.status === 'broken'
      )
    ).toHaveLength(4);
    expect(
      (stale.derived.featureWarnings ?? []).filter(
        (warning) => warning.featureId === featureId
      )
    ).toEqual([]);
    expect(
      Object.values(stale.derived.bodyRepresentations).map((body) => body.name)
    ).toEqual(['Bracket']);

    let written: string[] = [];
    await expect(
      flatPattern(stale, featureId).then((pattern) => {
        written = files(pattern);
        return pattern;
      })
    ).rejects.toThrow(
      '“Bracket” is folded from the last valid geometry of “Blank”, whose linked projection is broken, so its flat pattern does not follow the edited model. Re-pick or unlink the broken projection to export it.'
    );
    expect(written).toEqual([]);
  });

  it('refuses a sheet whose blank follows a solid built from a broken projection', async () => {
    // Block → Outline (linked to Block's top) → Plate, and the sheet's
    // Blank is linked to the Plate's top. With the Block gone, Outline is
    // broken and the Plate keeps its last outline; Blank's links resolve,
    // but to a Plate that no longer follows the model.
    const made = await block(
      createProjectDocument('Flat pattern source chain', user)
    );
    const blockEdges = edgesAt(
      await adapter.syncDocument(made.document),
      made.bodyId,
      5
    );
    const outline = addSketchFeature(made.document, {
      name: 'Outline',
      planeRef: planeAt(8),
      objects: blockEdges.map((edge) => linked(edge, made.bodyId, planeAt(8)))
    });
    const outlineIds = [
      ...findSketch(outline.document, outline.sketchId)!.objectIds
    ];
    const plate = extrudeSketch(outline.document, {
      name: 'Plate',
      sketchId: outline.sketchId,
      distance: 3,
      profiles: [{ all: true, sourceEntityIds: outlineIds }]
    });
    const plateEdges = edgesAt(
      await adapter.syncDocument(plate.document),
      plate.bodyId,
      11
    );
    expect(plateEdges).toHaveLength(4);
    const { document, featureId } = sheet(
      plate.document,
      14,
      plateEdges.map((edge) => linked(edge, plate.bodyId, planeAt(14)))
    );
    const sound = await rebuild(document);
    await expect(flatPattern(sound, featureId)).resolves.toMatchObject({
      featureId
    });

    const stale = await rebuild(
      deleteFeature(sound, { featureId: made.featureId })
    );
    await expect(flatPattern(stale, featureId)).rejects.toThrow(
      '“Bracket” is folded from the last valid geometry of “Outline”, whose linked projection is broken, so its flat pattern does not follow the edited model. Re-pick or unlink the broken projection to export it.'
    );
  });

  it('still exports a sheet beside a broken construction projection it does not read', async () => {
    const made = await block(
      createProjectDocument('Flat pattern beside a broken link', user)
    );
    const [edge] = edgesAt(
      await adapter.syncDocument(made.document),
      made.bodyId,
      5
    );
    // A drawn blank; a construction projection of a Block edge beside it.
    const { document, featureId } = sheet(
      made.document,
      8,
      [
        {
          objectKind: 'rectangle',
          width: 40,
          height: 20,
          centerX: 0,
          centerY: 0
        }
      ],
      [linked(edge!, made.bodyId, planeAt(8), true)],
      { x0: -20, x1: 20, y0: -10, y1: 10 }
    );
    const stale = await rebuild(
      deleteFeature(await rebuild(document), { featureId: made.featureId })
    );
    expect(
      Object.values(stale.derived.sketchProjections ?? {}).map(
        (state) => state.status
      )
    ).toEqual(['broken']);
    const pattern = await flatPattern(stale, featureId);
    expect(pattern.bends).toHaveLength(1);
  });
});
