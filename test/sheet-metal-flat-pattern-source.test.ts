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
  computeSketchRegions,
  frameForPlaneRef,
  profileContainsPoint,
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
  type ParamValue,
  type ProjectDocument,
  type SketchObjectData,
  type SketchPlaneRef,
  type SketchProfileReference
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
  };
}

/** The extent of a set of lines and rectangles, in sketch coordinates. */
function extent(objects: readonly SketchObjectData[]) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const object of objects) {
    if (object.objectKind === 'rectangle') {
      const [x, y] = [Number(object.centerX), Number(object.centerY)];
      const [w, h] = [Number(object.width) / 2, Number(object.height) / 2];
      xs.push(x - w, x + w);
      ys.push(y - h, y + h);
      continue;
    }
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

/**
 * The saved region reference of the cell at the middle of `box`, without
 * entity or boundary provenance (a profile saved before it existed): the
 * kernel finds the cell by area and sample point alone.
 */
function regionOnly(
  document: ProjectDocument,
  ids: readonly string[],
  box: ReturnType<typeof extent>
): SketchProfileReference {
  const objects = ids.flatMap((id) => {
    const node = document.nodes[id];
    return node?.kind === 'sketch-object' ? [{ id, data: node.data }] : [];
  });
  const point = { x: (box.x0 + box.x1) / 2 + 1, y: (box.y0 + box.y1) / 2 };
  const profile = computeSketchRegions(objects, (value: ParamValue) =>
    Number(value)
  ).find((candidate) => profileContainsPoint(candidate, point));
  if (!profile) throw new Error('No cell at the middle of the blank.');
  return {
    profileId: profile.profileId,
    regionFingerprint: profile.regionFingerprint,
    samplePoint: profile.samplePoint,
    sourceArea: profile.area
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
   * `offset`: `blank` are the blank's outline objects, bent on `line` (a
   * construction line across the blank's middle unless given); `extra`
   * objects are drawn beside them. The saved profile names the blank's
   * objects unless `provenance` is false (a profile saved before entity
   * provenance).
   */
  function sheet(
    document: ProjectDocument,
    offset: number,
    blank: SketchObjectData[],
    {
      extra = [],
      line = bendLine(extent(blank)),
      provenance = true
    }: {
      extra?: SketchObjectData[];
      line?: SketchObjectData;
      provenance?: boolean;
    } = {}
  ) {
    const sketched = addSketchFeature(document, {
      name: 'Blank',
      planeRef: planeAt(offset),
      objects: [...blank, line, ...extra]
    });
    const ids = [
      ...findSketch(sketched.document, sketched.sketchId)!.objectIds
    ];
    const lineId = ids[blank.length] as EntityId;
    const folded = sheetMetalBody(sketched.document, {
      name: 'Bracket',
      sketchId: sketched.sketchId,
      profiles: [
        provenance
          ? { all: true, sourceEntityIds: ids.slice(0, blank.length) }
          : regionOnly(sketched.document, ids, extent(blank))
      ],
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

  /** A drawn 40 × 20 blank in Blank, clear of the Block's projected edges. */
  const drawnBlank: SketchObjectData = {
    objectKind: 'rectangle',
    width: 40,
    height: 20,
    centerX: 100,
    centerY: 0
  };

  /** One of the Block's top edges, projected into Blank beside the blank. */
  async function besideBlank(construction: boolean) {
    const made = await block(
      createProjectDocument('Flat pattern beside a broken link', user)
    );
    const [edge] = edgesAt(
      await adapter.syncDocument(made.document),
      made.bodyId,
      5
    );
    const { document, featureId } = sheet(made.document, 8, [drawnBlank], {
      extra: [linked(edge!, made.bodyId, planeAt(8), construction)],
      line: bendLine({ x0: 80, x1: 120, y0: -10, y1: 10 })
    });
    await expect(
      flatPattern(await rebuild(document), featureId)
    ).resolves.toMatchObject({ featureId });
    const stale = await rebuild(
      deleteFeature(document, { featureId: made.featureId })
    );
    expect(
      Object.values(stale.derived.sketchProjections ?? {}).map(
        (state) => state.status
      )
    ).toEqual(['broken']);
    return { stale, featureId };
  }

  it('still exports a sheet beside a broken construction projection it does not read', async () => {
    const { stale, featureId } = await besideBlank(true);
    const pattern = await flatPattern(stale, featureId);
    expect(pattern.bends).toHaveLength(1);
  });

  it('refuses a sheet whose sketch holds a broken profile curve its saved profile does not name', async () => {
    // The kernel finds the blank's cell by area and sample point among every
    // profile curve of the sketch, so a stale curve can bound or split it
    // whether or not the saved profile names it.
    const { stale, featureId } = await besideBlank(false);
    await expect(flatPattern(stale, featureId)).rejects.toThrow(
      '“Bracket” is folded from the last valid geometry of “Blank”'
    );
  });

  it('refuses a sheet bent on a broken construction projection, its profile saved without provenance', async () => {
    // A narrow Rib whose top edge, projected as a construction line, is the
    // bend line across a drawn blank. The profile names no entity, so the
    // shared read provenance reads the whole sketch and leaves construction
    // geometry out; the bend still reads the line by its id.
    let document = addPrimitiveFeature(
      createProjectDocument('Flat pattern on a linked bend line', user),
      {
        name: 'Rib',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 20, depth: 5 }
      }
    );
    const ribId = document.bodyOrder.at(-1)!;
    const rib = listFeaturesInOrder(document).find(
      (entry) => entry.bodyId === ribId
    )!;
    const across = edgesAt(await adapter.syncDocument(document), ribId, 5)
      .map((edge) => linked(edge, ribId, planeAt(8), true))
      .filter(
        (object) =>
          object.objectKind === 'line' &&
          Math.abs(Number(object.x1) - Number(object.x2)) < 1e-9
      );
    expect(across).toHaveLength(2);
    const line = across[0]!;
    const box = extent([line]);
    const sheetDoc = sheet(
      document,
      8,
      [
        {
          objectKind: 'rectangle',
          width: 40,
          height: box.y1 - box.y0,
          centerX: box.x0,
          centerY: (box.y0 + box.y1) / 2
        }
      ],
      { line, provenance: false }
    );
    document = await rebuild(sheetDoc.document);
    await expect(
      flatPattern(document, sheetDoc.featureId)
    ).resolves.toMatchObject({ featureId: sheetDoc.featureId });

    const stale = await rebuild(
      deleteFeature(document, { featureId: rib.featureId })
    );
    expect(
      Object.values(stale.derived.sketchProjections ?? {}).map(
        (state) => state.status
      )
    ).toEqual(['broken']);
    expect(
      (stale.derived.featureWarnings ?? []).filter(
        (warning) => warning.featureId === sheetDoc.featureId
      )
    ).toEqual([]);
    await expect(flatPattern(stale, sheetDoc.featureId)).rejects.toThrow(
      '“Bracket” is folded from the last valid geometry of “Blank”, whose linked projection is broken'
    );
  });
});
