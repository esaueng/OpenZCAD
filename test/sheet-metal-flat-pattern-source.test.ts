import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addDatumAxis,
  addPrimitiveFeature,
  addSketchConstraint,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  extrudeSketch,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  loftSections,
  sheetMetalBody,
  transformBody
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
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type EntityId,
  type FeatureId,
  type ParamValue,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData,
  type SketchPlaneRef,
  type SketchProfileReference,
  type SketchProjectionState,
  type SketchPromotion
} from '@openzcad/shared';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import {
  staleProjectionExportBodies,
  staleSheetMetalSource
} from '../apps/web/src/lib/exportOmissions';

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

  /**
   * The trace behind the refusal (`staleSheetMetalSource`), on documents whose
   * projection states are given rather than built: it reads only the stored
   * links and the states the build recorded.
   */
  describe('stale-source trace', () => {
    const plane = planeAt(0);
    /**
     * A Rib and one of its top edges' stored reference. A line below links to
     * `bodyId` with that reference: only the link's body is read here, so a
     * link may name another body than the edge's.
     */
    async function rib(name: string) {
      const document = addPrimitiveFeature(createProjectDocument(name, user), {
        name: 'Rib',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 20, depth: 5 }
      });
      const bodyId = document.bodyOrder.at(-1)!;
      const [edge] = edgesAt(await adapter.syncDocument(document), bodyId, 5);
      return { document, bodyId, reference: edge!.reference! };
    }
    type EdgeReference = Awaited<ReturnType<typeof rib>>['reference'];
    const link = (
      bodyId: BodyId,
      edgeReference: EdgeReference,
      x: number,
      construction: boolean
    ): SketchObjectData => ({
      objectKind: 'line',
      x1: x,
      y1: -10,
      x2: x,
      y2: 10,
      construction,
      projection: { mode: 'linked', source: { bodyId, edgeReference } }
    });
    const rectangle = (centerX: number): SketchObjectData => ({
      objectKind: 'rectangle',
      width: 40,
      height: 20,
      centerX,
      centerY: 0
    });
    /** A region reference with no entity provenance, as saved before it. */
    const regionOnly = (centerX: number): SketchProfileReference => ({
      regionFingerprint: 1,
      samplePoint: { x: centerX + 1, y: 0 },
      sourceArea: 800
    });
    const fold = (
      document: ProjectDocument,
      name: string,
      sketchId: SketchId,
      profile: SketchProfileReference,
      lineId: EntityId
    ) => {
      const folded = sheetMetalBody(document, {
        name,
        sketchId,
        profiles: [profile],
        thickness: 1,
        bendRadius: 1,
        kFactor: 0.44,
        relief: { shape: 'none' },
        bends: [
          {
            id: 'b1',
            line: { sketchId, objectId: lineId },
            angleDeg: 90,
            direction: 'up'
          }
        ]
      });
      const feature = listFeaturesInOrder(folded.document).find(
        (entry) => entry.bodyId === folded.bodyId
      )!;
      return { ...folded, featureId: feature.featureId };
    };
    const withStates = (
      document: ProjectDocument,
      states: Record<string, SketchProjectionState['status']>
    ): ProjectDocument => ({
      ...document,
      derived: {
        ...document.derived,
        sketchProjections: Object.fromEntries(
          Object.entries(states).map(([id, status]) => [
            id,
            status === 'broken'
              ? { status, reason: 'The projected edge is gone.' }
              : { status: 'current' }
          ])
        ),
        // Every body stands, for the STEP note's trace, which names only
        // bodies on screen; the trace reads nothing else of one.
        bodyRepresentations: Object.fromEntries(
          document.bodyOrder.map((bodyId) => [
            bodyId,
            { bodyId, name: bodyId, consumed: false }
          ])
        ) as unknown as ProjectDocument['derived']['bodyRepresentations']
      }
    });

    it('follows a stale construction bend line into a sheet bent on an edge of that sheet', async () => {
      const {
        document: base,
        bodyId: ribId,
        reference
      } = await rib('Flat pattern trace chain');
      // Bracket: a drawn blank saved without provenance, bent on a linked
      // construction line (the shared provenance reads the whole sketch and
      // leaves construction lines out).
      const blank = addSketchFeature(base, {
        name: 'Blank',
        planeRef: plane,
        objects: [rectangle(0), link(ribId, reference, 0, true)]
      });
      const [, bendId] = findSketch(blank.document, blank.sketchId)!.objectIds;
      const bracket = fold(
        blank.document,
        'Bracket',
        blank.sketchId,
        regionOnly(0),
        bendId!
      );
      // Cover: its own drawn blank, bent on a line linked to the Bracket.
      const second = addSketchFeature(bracket.document, {
        name: 'Second',
        planeRef: plane,
        objects: [rectangle(100), link(bracket.bodyId, reference, 100, true)]
      });
      const [coverBlankId, coverBendId] = findSketch(
        second.document,
        second.sketchId
      )!.objectIds;
      const cover = fold(
        second.document,
        'Cover',
        second.sketchId,
        { all: true, sourceEntityIds: [coverBlankId!] },
        coverBendId!
      );
      const sound = withStates(cover.document, {
        [bendId!]: 'current',
        [coverBendId!]: 'current'
      });
      expect(staleSheetMetalSource(sound, bracket.featureId)).toBeNull();
      expect(staleSheetMetalSource(sound, cover.featureId)).toBeNull();

      // The Rib is gone: the Bracket bends on its last valid line, and the
      // Cover's link resolves, but on a Bracket that no longer follows.
      const stale = withStates(cover.document, {
        [bendId!]: 'broken',
        [coverBendId!]: 'current'
      });
      expect(staleSheetMetalSource(stale, bracket.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
      expect(staleSheetMetalSource(stale, cover.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
    });

    /**
     * Blank: a drawn blank, a construction bend line, and an unused linked
     * construction line pinned to a construction line converted from a
     * retired shape, whose conversion record still names the retired id.
     */
    async function retiredTie(name: string) {
      const { document: base, bodyId: blockId, reference } = await rib(name);
      const helper: SketchObjectData = {
        objectKind: 'line',
        x1: 60,
        y1: -10,
        x2: 60,
        y2: 10,
        construction: true
      };
      const bendLine: SketchObjectData = { ...helper, x1: 0, x2: 0 };
      const blank = addSketchFeature(base, {
        name: 'Blank',
        planeRef: plane,
        objects: [
          rectangle(0),
          bendLine,
          helper,
          link(blockId, reference, 60, true)
        ]
      });
      const [blankId, bendId, helperId, linkId] = findSketch(
        blank.document,
        blank.sketchId
      )!.objectIds;
      // The unused link is pinned to a construction line converted from a
      // retired shape: the conversion record still names the retired id.
      const tied = addSketchConstraint(blank.document, {
        sketchId: blank.sketchId,
        constraint: {
          constraintKind: 'coincident',
          a: { objectId: linkId!, point: 'start' },
          b: { objectId: helperId!, point: 'start' }
        }
      }).document;
      const sketch = findSketch(tied, blank.sketchId)!;
      sketch.promotions = [
        {
          promotionId: 'promotion_retired',
          sourceObjectId: 'ent_retired_rectangle',
          edgeIds: [helperId]
        } as unknown as SketchPromotion
      ];
      return {
        document: tied,
        sketchId: blank.sketchId,
        blankId: blankId!,
        bendId: bendId!,
        linkId: linkId!,
        blockId,
        reference
      };
    }

    it('does not count a retired id a relation ties to a broken construction link', async () => {
      const {
        document: tied,
        sketchId,
        blankId,
        bendId,
        linkId
      } = await retiredTie('Flat pattern trace retired id');
      // Named or region-only (a profile saved before entity provenance,
      // which the shared provenance reads as the whole sketch), the blank
      // reads none of it.
      for (const profile of [
        { all: true as const, sourceEntityIds: [blankId] },
        regionOnly(0)
      ]) {
        const bracket = fold(tied, 'Bracket', sketchId, profile, bendId);
        const stale = withStates(bracket.document, { [linkId]: 'broken' });
        expect(staleSheetMetalSource(stale, bracket.featureId)).toBeNull();
      }
    });

    /**
     * Bracket, folded from the retired-id fixture with a region-only blank:
     * the STEP note's trace (the shared provenance, as on main) counts it
     * stale through the retired id; the flat pattern's does not.
     */
    async function retiredBracket(name: string) {
      const fixture = await retiredTie(name);
      const bracket = fold(
        fixture.document,
        'Bracket',
        fixture.sketchId,
        regionOnly(0),
        fixture.bendId
      );
      return { ...fixture, bracket };
    }

    it('does not refuse a sheet bent on a sheet only the STEP note counts stale', async () => {
      const { bracket, linkId, reference } = await retiredBracket(
        'Flat pattern trace kept apart'
      );
      const second = addSketchFeature(bracket.document, {
        name: 'Second',
        planeRef: plane,
        objects: [rectangle(100), link(bracket.bodyId, reference, 100, true)]
      });
      const [coverBlankId, coverBendId] = findSketch(
        second.document,
        second.sketchId
      )!.objectIds;
      const cover = fold(
        second.document,
        'Cover',
        second.sketchId,
        { all: true, sourceEntityIds: [coverBlankId!] },
        coverBendId!
      );
      const stale = withStates(cover.document, {
        [linkId]: 'broken',
        [coverBendId!]: 'current'
      });
      // The STEP note names the Bracket, as main does; neither flat pattern
      // is refused, since neither cuts anything stale.
      expect(staleProjectionExportBodies(stale)).toContainEqual(
        expect.objectContaining({
          bodyId: bracket.bodyId,
          sketchName: 'Blank'
        })
      );
      expect(staleSheetMetalSource(stale, bracket.featureId)).toBeNull();
      expect(staleSheetMetalSource(stale, cover.featureId)).toBeNull();
    });

    it('keeps the STEP note naming a solid built on a projection only it counts stale', async () => {
      const { bracket, linkId, blockId, reference } = await retiredBracket(
        'Flat pattern trace STEP note'
      );
      /** Four lines of a 40 × 20 rectangle at `x`, linked to `bodyId`. */
      const linkedRectangle = (bodyId: BodyId, x: number) =>
        (
          [
            [x - 20, -10, x + 20, -10],
            [x + 20, -10, x + 20, 10],
            [x + 20, 10, x - 20, 10],
            [x - 20, 10, x - 20, -10]
          ] as const
        ).map(([x1, y1, x2, y2]): SketchObjectData => ({
          objectKind: 'line',
          x1,
          y1,
          x2,
          y2,
          projection: {
            mode: 'linked',
            source: { bodyId, edgeReference: reference }
          }
        }));
      // Block: extruded from Outline, whose links are broken, so both
      // traces count it stale and the flat pattern's is not empty.
      const outline = addSketchFeature(bracket.document, {
        name: 'Outline',
        planeRef: plane,
        objects: linkedRectangle(blockId, 200)
      });
      const outlineIds = [
        ...findSketch(outline.document, outline.sketchId)!.objectIds
      ];
      const block = extrudeSketch(outline.document, {
        name: 'Block',
        sketchId: outline.sketchId,
        distance: 3,
        profiles: [{ all: true, sourceEntityIds: outlineIds }]
      });
      // Later: links onto the Bracket, which only the STEP note's trace
      // counts stale; their extrusion is added to the Block.
      const later = addSketchFeature(block.document, {
        name: 'Later',
        planeRef: plane,
        objects: linkedRectangle(bracket.bodyId, 200)
      });
      const laterIds = [
        ...findSketch(later.document, later.sketchId)!.objectIds
      ];
      const joined = extrudeSketch(later.document, {
        name: 'Join',
        sketchId: later.sketchId,
        distance: 3,
        operation: 'add',
        targetBodyId: block.bodyId,
        profiles: [{ all: true, sourceEntityIds: laterIds }]
      });
      const stale = withStates(joined.document, {
        [linkId]: 'broken',
        ...Object.fromEntries(outlineIds.map((id) => [id, 'broken' as const])),
        ...Object.fromEntries(laterIds.map((id) => [id, 'current' as const]))
      });
      // As on main: the Join reads Later's links onto the Bracket itself,
      // the nearest stale read, so its body is named for Blank, not for the
      // Outline its Block input traces to.
      expect(staleProjectionExportBodies(stale)).toContainEqual(
        expect.objectContaining({ bodyId: joined.bodyId, sketchName: 'Blank' })
      );
    });

    /**
     * #2829: Rib → Blank (bent on a linked Rib edge) → Bracket, Block →
     * Second (bent on a linked Block edge) → Cover, an Axis on a Bracket
     * edge, and Turn: Block rotated in place about the Axis, before Second's
     * sketch or after Cover. Edge references and links are real; the
     * projection states are given.
     */
    async function turnedBlock(name: string, turnFirst: boolean) {
      const { document: base, bodyId: ribId, reference } = await rib(name);
      const withBlock = addPrimitiveFeature(base, {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 20, depth: 5 }
      });
      const blockId = withBlock.bodyOrder.at(-1)!;
      const blank = addSketchFeature(withBlock, {
        name: 'Blank',
        planeRef: plane,
        objects: [rectangle(0), link(ribId, reference, 0, true)]
      });
      const [blankId, bendId] = findSketch(
        blank.document,
        blank.sketchId
      )!.objectIds;
      const bracket = fold(
        blank.document,
        'Bracket',
        blank.sketchId,
        { all: true, sourceEntityIds: [blankId!] },
        bendId!
      );
      const turn = (document: ProjectDocument) => {
        const axis = addDatumAxis(document, {
          name: 'Axis',
          definition: {
            kind: 'edge',
            source: {
              type: 'edge',
              bodyId: bracket.bodyId,
              edgeReference: reference
            }
          }
        });
        return transformBody(axis.document, {
          name: 'Turn',
          targetBodyId: blockId,
          translation: { x: 0, y: 0, z: 0 },
          axisRotation: {
            axis: { type: 'datum-axis', datumFeatureId: axis.featureId },
            angleDeg: 90
          }
        }).document;
      };
      const second = addSketchFeature(
        turnFirst ? turn(bracket.document) : bracket.document,
        {
          name: 'Second',
          planeRef: plane,
          objects: [rectangle(100), link(blockId, reference, 100, true)]
        }
      );
      const [coverBlankId, coverBendId] = findSketch(
        second.document,
        second.sketchId
      )!.objectIds;
      const cover = fold(
        second.document,
        'Cover',
        second.sketchId,
        { all: true, sourceEntityIds: [coverBlankId!] },
        coverBendId!
      );
      const document = turnFirst ? cover.document : turn(cover.document);
      return {
        stale: withStates(document, {
          [bendId!]: 'broken',
          [coverBendId!]: 'current'
        }),
        bracket,
        cover,
        blockId
      };
    }

    it('does not reach back from a Move after a sketch to its link (#2829)', async () => {
      const { stale, bracket, cover, blockId } = await turnedBlock(
        'Flat pattern trace turned after',
        false
      );
      expect(staleSheetMetalSource(stale, bracket.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
      // Second's link reads the Block before Turn, which the Bracket does
      // not reach until then: the Cover follows the model.
      expect(staleSheetMetalSource(stale, cover.featureId)).toBeNull();
      const named = staleProjectionExportBodies(stale).map(
        (entry) => entry.bodyId
      );
      expect(named).toContain(bracket.bodyId);
      // The turned Block itself is downstream of the Bracket, and named.
      expect(named).toContain(blockId);
      expect(named).not.toContain(cover.bodyId);
    });

    it('still counts a link to a body a Move turned before the sketch (#2829)', async () => {
      const { stale, cover } = await turnedBlock(
        'Flat pattern trace turned before',
        true
      );
      expect(staleSheetMetalSource(stale, cover.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
      expect(staleProjectionExportBodies(stale)).toContainEqual(
        expect.objectContaining({ bodyId: cover.bodyId, sketchName: 'Blank' })
      );
    });

    /**
     * #2853: Rib → Blank → Bracket (bent on a linked Rib edge), Block, a
     * manually suppressed Hole on the Block (its result id stands in for the
     * Block as it stands there), Second, bent on a linked edge of that
     * stand-in → Cover, and Turn: the Block rotated in place about an Axis on
     * a Bracket edge, before the Hole or after Cover.
     */
    async function suppressedHole(name: string, turnFirst: boolean) {
      const { document: base, bodyId: ribId, reference } = await rib(name);
      const withBlock = addPrimitiveFeature(base, {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 20, depth: 5 }
      });
      const blockId = withBlock.bodyOrder.at(-1)!;
      const blank = addSketchFeature(withBlock, {
        name: 'Blank',
        planeRef: plane,
        objects: [rectangle(0), link(ribId, reference, 0, true)]
      });
      const [blankId, bendId] = findSketch(
        blank.document,
        blank.sketchId
      )!.objectIds;
      const bracket = fold(
        blank.document,
        'Bracket',
        blank.sketchId,
        { all: true, sourceEntityIds: [blankId!] },
        bendId!
      );
      const turn = (document: ProjectDocument) => {
        const axis = addDatumAxis(document, {
          name: 'Axis',
          definition: {
            kind: 'edge',
            source: {
              type: 'edge',
              bodyId: bracket.bodyId,
              edgeReference: reference
            }
          }
        });
        return transformBody(axis.document, {
          name: 'Turn',
          targetBodyId: blockId,
          translation: { x: 0, y: 0, z: 0 },
          axisRotation: {
            axis: { type: 'datum-axis', datumFeatureId: axis.featureId },
            angleDeg: 90
          }
        }).document;
      };
      const drilled = holeBody(
        turnFirst ? turn(bracket.document) : bracket.document,
        {
          name: 'Hole',
          targetBodyId: blockId,
          faceHash: 1,
          style: 'simple',
          diameter: 1,
          depthMode: 'through',
          position: { u: 0, v: 0 }
        }
      );
      const hole = listFeaturesInOrder(drilled.document).at(-1)!;
      const suppressed: ProjectDocument = {
        ...drilled.document,
        nodes: {
          ...drilled.document.nodes,
          [hole.id]: {
            ...hole,
            metadata: {
              ...hole.metadata,
              [FEATURE_SUPPRESSED_METADATA_KEY]: true
            }
          }
        }
      };
      const second = addSketchFeature(suppressed, {
        name: 'Second',
        planeRef: plane,
        objects: [rectangle(100), link(drilled.bodyId, reference, 100, true)]
      });
      const [coverBlankId, coverBendId] = findSketch(
        second.document,
        second.sketchId
      )!.objectIds;
      const cover = fold(
        second.document,
        'Cover',
        second.sketchId,
        { all: true, sourceEntityIds: [coverBlankId!] },
        coverBendId!
      );
      const document = turnFirst ? cover.document : turn(cover.document);
      return {
        stale: withStates(document, {
          [bendId!]: 'broken',
          [coverBendId!]: 'current'
        }),
        bracket,
        cover,
        blockId
      };
    }

    it('does not reach back from a Move to a suppressed step’s stand-in before it (#2853)', async () => {
      const { stale, bracket, cover, blockId } = await suppressedHole(
        'Flat pattern trace stand-in turned after',
        false
      );
      expect(staleSheetMetalSource(stale, bracket.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
      // The Hole hands on the Block as it stands at the Hole, which the
      // Bracket does not reach until Turn: the Cover follows the model.
      expect(staleSheetMetalSource(stale, cover.featureId)).toBeNull();
      const named = staleProjectionExportBodies(stale).map(
        (entry) => entry.bodyId
      );
      expect(named).toContain(bracket.bodyId);
      expect(named).toContain(blockId);
      expect(named).not.toContain(cover.bodyId);
    });

    it('still counts a stand-in for a body a Move turned before the suppressed step (#2853)', async () => {
      const { stale, cover } = await suppressedHole(
        'Flat pattern trace stand-in turned before',
        true
      );
      expect(staleSheetMetalSource(stale, cover.featureId)).toMatchObject({
        sketchName: 'Blank'
      });
      expect(staleProjectionExportBodies(stale)).toContainEqual(
        expect.objectContaining({ bodyId: cover.bodyId, sketchName: 'Blank' })
      );
    });

    /**
     * #2480: Outline links to the Rib, and Pad is extruded from it; Rim
     * links to the Pad, and Cap to the Rib; a Loft runs through Rim and Cap
     * (in that history order, or Cap first), and Copy is a copy of the Loft.
     * With the Rib gone, Outline's and Cap's links are broken and Rim's
     * resolve, on the stale Pad.
     */
    async function loftedCopy(name: string, capFirst: boolean) {
      const { document: base, bodyId: ribId, reference } = await rib(name);
      /** A 40 × 20 rectangle of lines at `x`, each linked to `bodyId`. */
      const linkedRectangle = (bodyId: BodyId, x: number) =>
        (
          [
            [x - 20, -10, x + 20, -10],
            [x + 20, -10, x + 20, 10],
            [x + 20, 10, x - 20, 10],
            [x - 20, 10, x - 20, -10]
          ] as const
        ).map(([x1, y1, x2, y2]): SketchObjectData => ({
          objectKind: 'line',
          x1,
          y1,
          x2,
          y2,
          projection: {
            mode: 'linked',
            source: { bodyId, edgeReference: reference }
          }
        }));
      const sketchIds = (document: ProjectDocument, sketchId: SketchId) => [
        ...findSketch(document, sketchId)!.objectIds
      ];
      const outline = addSketchFeature(base, {
        name: 'Outline',
        planeRef: plane,
        objects: linkedRectangle(ribId, 200)
      });
      const outlineIds = sketchIds(outline.document, outline.sketchId);
      const pad = extrudeSketch(outline.document, {
        name: 'Pad',
        sketchId: outline.sketchId,
        distance: 3,
        profiles: [{ all: true, sourceEntityIds: outlineIds }]
      });
      const section = (
        document: ProjectDocument,
        sketchName: string,
        bodyId: BodyId,
        z: number
      ) => {
        const sketched = addSketchFeature(document, {
          name: sketchName,
          planeRef: planeAt(z),
          objects: linkedRectangle(bodyId, 200)
        });
        return {
          ...sketched,
          ids: sketchIds(sketched.document, sketched.sketchId)
        };
      };
      const [first, second] = capFirst
        ? [
            ['Cap', ribId, 20],
            ['Rim', pad.bodyId, 10]
          ]
        : [
            ['Rim', pad.bodyId, 10],
            ['Cap', ribId, 20]
          ];
      const one = section(pad.document, ...(first as [string, BodyId, number]));
      const two = section(
        one.document,
        ...(second as [string, BodyId, number])
      );
      const [rim, cap] = capFirst ? [two, one] : [one, two];
      const loft = loftSections(two.document, {
        name: 'Loft',
        sections: [rim, cap].map((entry) => ({
          sketchId: entry.sketchId,
          profile: { all: true as const, sourceEntityIds: entry.ids }
        })),
        mode: 'ruled'
      });
      const copy = transformBody(loft.document, {
        name: 'Copy',
        targetBodyId: loft.bodyId,
        translation: { x: 0, y: 0, z: 30 },
        copy: true
      });
      const states = {
        ...Object.fromEntries(
          [...outlineIds, ...cap.ids].map((id) => [id, 'broken' as const])
        ),
        ...Object.fromEntries(rim.ids.map((id) => [id, 'current' as const]))
      };
      return {
        stale: withStates(copy.document, states),
        document: copy.document,
        states,
        reference,
        padId: pad.bodyId,
        loftId: loft.bodyId,
        copyId: copy.bodyId
      };
    }

    it('names a copy of a Loft for the sketch the Loft is named for (#2480)', async () => {
      for (const capFirst of [false, true]) {
        const { stale, padId, loftId, copyId } = await loftedCopy(
          `Stale loft copy ${capFirst ? 'cap first' : 'rim first'}`,
          capFirst
        );
        // The Loft reads Cap's own broken projection, the nearer repair than
        // the Outline the Pad under Rim traces to; its copy follows it,
        // whichever section comes first in history.
        expect(
          staleProjectionExportBodies(stale).map((entry) => [
            entry.bodyId,
            entry.sketchName
          ])
        ).toEqual([
          [padId, 'Outline'],
          [loftId, 'Cap'],
          [copyId, 'Cap']
        ]);
      }
    });

    it('refuses a sheet bent on the copy for the sketch the STEP note names it for (#2971)', async () => {
      for (const capFirst of [false, true]) {
        const { document, states, reference, copyId } = await loftedCopy(
          `Stale loft copy sheet ${capFirst ? 'cap first' : 'rim first'}`,
          capFirst
        );
        // Lid: a drawn blank bent on a line linked to the Copy, whose link
        // resolves, but on a Copy of a Loft that no longer follows.
        const lidSketch = addSketchFeature(document, {
          name: 'Lid sketch',
          planeRef: planeAt(40),
          objects: [rectangle(400), link(copyId, reference, 400, true)]
        });
        const [blankId, bendId] = findSketch(
          lidSketch.document,
          lidSketch.sketchId
        )!.objectIds;
        const lid = fold(
          lidSketch.document,
          'Lid',
          lidSketch.sketchId,
          { all: true, sourceEntityIds: [blankId!] },
          bendId!
        );
        const stale = withStates(lid.document, {
          ...states,
          [bendId!]: 'current'
        });
        // The refusal names the sketch to repair the export note names the
        // Copy for: Cap, the Loft's own broken section, not the Outline the
        // Pad under Rim traces to.
        expect(staleProjectionExportBodies(stale)).toContainEqual(
          expect.objectContaining({ bodyId: copyId, sketchName: 'Cap' })
        );
        expect(staleSheetMetalSource(stale, lid.featureId)).toMatchObject({
          sketchName: 'Cap'
        });
      }
    });

    /**
     * #2971: Outline links to the Rib, Pad is extruded from it, and Copy is
     * a copy of the Pad; Blank (a drawn blank, bent on a construction line
     * linked to the Rib) → Bracket; Lid sketch, bent on a line linked to the
     * Copy → Lid; Cover sketch, bent on a line linked to the Lid → Cover;
     * and Turn: the Copy rotated in place about an Axis on a Bracket edge,
     * before the Lid sketch or after the Cover. The Bracket's
     * blank is saved without provenance (so only the flat pattern's trace
     * counts it stale) or with it (so both traces do).
     */
    async function turnedCopy(
      name: string,
      turnFirst: boolean,
      bracketInNote: boolean
    ) {
      const { document: base, bodyId: ribId, reference } = await rib(name);
      const outline = addSketchFeature(base, {
        name: 'Outline',
        planeRef: plane,
        objects: [link(ribId, reference, 200, false), rectangle(200)]
      });
      const outlineIds = [
        ...findSketch(outline.document, outline.sketchId)!.objectIds
      ];
      const pad = extrudeSketch(outline.document, {
        name: 'Pad',
        sketchId: outline.sketchId,
        distance: 3,
        profiles: [{ all: true, sourceEntityIds: outlineIds }]
      });
      const copy = transformBody(pad.document, {
        name: 'Copy',
        targetBodyId: pad.bodyId,
        translation: { x: 0, y: 0, z: 30 },
        copy: true
      });
      const blank = addSketchFeature(copy.document, {
        name: 'Blank',
        planeRef: plane,
        objects: [rectangle(0), link(ribId, reference, 0, true)]
      });
      const [blankId, bendId] = findSketch(
        blank.document,
        blank.sketchId
      )!.objectIds;
      const bracket = fold(
        blank.document,
        'Bracket',
        blank.sketchId,
        bracketInNote
          ? { all: true, sourceEntityIds: [blankId!] }
          : regionOnly(0),
        bendId!
      );
      const turn = (document: ProjectDocument) => {
        const axis = addDatumAxis(document, {
          name: 'Axis',
          definition: {
            kind: 'edge',
            source: {
              type: 'edge',
              bodyId: bracket.bodyId,
              edgeReference: reference
            }
          }
        });
        return transformBody(axis.document, {
          name: 'Turn',
          targetBodyId: copy.bodyId,
          translation: { x: 0, y: 0, z: 0 },
          axisRotation: {
            axis: { type: 'datum-axis', datumFeatureId: axis.featureId },
            angleDeg: 90
          }
        }).document;
      };
      const lidSketch = addSketchFeature(
        turnFirst ? turn(bracket.document) : bracket.document,
        {
          name: 'Lid sketch',
          planeRef: planeAt(40),
          objects: [rectangle(400), link(copy.bodyId, reference, 400, true)]
        }
      );
      const [lidBlankId, lidBendId] = findSketch(
        lidSketch.document,
        lidSketch.sketchId
      )!.objectIds;
      const lid = fold(
        lidSketch.document,
        'Lid',
        lidSketch.sketchId,
        { all: true, sourceEntityIds: [lidBlankId!] },
        lidBendId!
      );
      const coverSketch = addSketchFeature(lid.document, {
        name: 'Cover sketch',
        planeRef: planeAt(60),
        objects: [rectangle(600), link(lid.bodyId, reference, 600, true)]
      });
      const [coverBlankId, coverBendId] = findSketch(
        coverSketch.document,
        coverSketch.sketchId
      )!.objectIds;
      const cover = fold(
        coverSketch.document,
        'Cover',
        coverSketch.sketchId,
        { all: true, sourceEntityIds: [coverBlankId!] },
        coverBendId!
      );
      return {
        stale: withStates(turnFirst ? cover.document : turn(cover.document), {
          ...Object.fromEntries(
            outlineIds.map((id) => [id, 'broken' as const])
          ),
          [bendId!]: 'broken',
          [lidBendId!]: 'current',
          [coverBendId!]: 'current'
        }),
        bracket,
        lid,
        cover,
        copyId: copy.bodyId
      };
    }

    it('names a sheet bent on a copy for its own source, not a part a later Move turns it about (#2971)', async () => {
      for (const bracketInNote of [false, true]) {
        const { stale, bracket, lid, cover, copyId } = await turnedCopy(
          `Flat pattern copy turned after${bracketInNote ? ', both traces' : ''}`,
          false,
          bracketInNote
        );
        expect(staleSheetMetalSource(stale, bracket.featureId)).toMatchObject({
          sketchName: 'Blank'
        });
        // The Lid sketch reads the Copy before Turn: it is stale through the
        // Pad, so the repair is Outline; mending Blank would not fix the Lid,
        // nor the Cover bent on it. The note names both as the refusal does
        // (#3101: not for the Blank a later Turn reaches the Copy from).
        const named = staleProjectionExportBodies(stale);
        for (const sheet of [lid, cover]) {
          expect(staleSheetMetalSource(stale, sheet.featureId)).toMatchObject({
            sketchName: 'Outline'
          });
          expect(named).toContainEqual(
            expect.objectContaining({
              bodyId: sheet.bodyId,
              sketchName: 'Outline'
            })
          );
        }
        if (!bracketInNote)
          expect(named).toContainEqual(
            expect.objectContaining({ bodyId: copyId, sketchName: 'Outline' })
          );
      }
    });

    it('names a sheet bent on a turned copy as the export note names the copy (#2971)', async () => {
      // Only the flat pattern's trace counts the Bracket: the note names the
      // turned Copy for the Outline the Pad traces to, and so does the Lid.
      const { stale, lid, copyId } = await turnedCopy(
        'Flat pattern copy turned before',
        true,
        false
      );
      expect(staleProjectionExportBodies(stale)).toContainEqual(
        expect.objectContaining({ bodyId: copyId, sketchName: 'Outline' })
      );
      expect(staleSheetMetalSource(stale, lid.featureId)).toMatchObject({
        sketchName: 'Outline'
      });
    });
  });

  it('exports a sound sheet bent on a body a later Move about a stale sheet turns (#2829)', async () => {
    // Rib → Blank → Bracket, bent on a linked Rib edge; Block → Second →
    // Cover, bent on a linked Block edge; then Turn: the Block rotated in
    // place about an Axis on a Bracket edge. With the Rib gone the Bracket
    // folds from Blank's last valid line, and Turn is downstream of it; but
    // Second's link reads the Block before Turn, so the Cover is sound.
    let document = addPrimitiveFeature(
      createProjectDocument('Flat pattern after a turn', user),
      {
        name: 'Rib',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 20, depth: 5 }
      }
    );
    const ribId = document.bodyOrder.at(-1)!;
    const rib = listFeaturesInOrder(document).at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 20, depth: 5 }
    });
    const blockId = document.bodyOrder.at(-1)!;
    const derived = await adapter.syncDocument(document);
    /** A sheet bent on a linked top edge of `bodyId`, across a drawn blank. */
    const sheetOn = (
      from: ProjectDocument,
      bodyId: BodyId,
      sketchName: string,
      sheetName: string
    ) => {
      const [line] = edgesAt(derived, bodyId, 5)
        .map((edge) => linked(edge, bodyId, planeAt(8), true))
        .filter(
          (object) =>
            object.objectKind === 'line' &&
            Math.abs(Number(object.x1) - Number(object.x2)) < 1e-9
        );
      const box = extent([line!]);
      const sketched = addSketchFeature(from, {
        name: sketchName,
        planeRef: planeAt(8),
        objects: [
          {
            objectKind: 'rectangle',
            width: 40,
            height: box.y1 - box.y0,
            centerX: box.x0,
            centerY: (box.y0 + box.y1) / 2
          },
          line!
        ]
      });
      const [blankId, bendId] = findSketch(
        sketched.document,
        sketched.sketchId
      )!.objectIds;
      const folded = sheetMetalBody(sketched.document, {
        name: sheetName,
        sketchId: sketched.sketchId,
        profiles: [{ all: true, sourceEntityIds: [blankId!] }],
        thickness: 1,
        bendRadius: 1,
        kFactor: 0.44,
        relief: { shape: 'none' },
        bends: [
          {
            id: 'b1',
            line: { sketchId: sketched.sketchId, objectId: bendId! },
            angleDeg: 90,
            direction: 'up'
          }
        ]
      });
      const feature = listFeaturesInOrder(folded.document).at(-1)!;
      return { ...folded, featureId: feature.featureId };
    };
    const bracket = sheetOn(document, ribId, 'Blank', 'Bracket');
    const cover = sheetOn(bracket.document, blockId, 'Second', 'Cover');
    const folded = await rebuild(cover.document);
    const edge = folded.derived.bodyRepresentations[
      bracket.bodyId
    ]!.topology!.edges.find(
      (entry) => entry.reference?.witness.curveType === 'LINE'
    )!;
    const axis = addDatumAxis(folded, {
      name: 'Axis',
      definition: {
        kind: 'edge',
        source: {
          type: 'edge',
          bodyId: bracket.bodyId,
          edgeReference: edge.reference!
        }
      }
    });
    const turned = transformBody(axis.document, {
      name: 'Turn',
      targetBodyId: blockId,
      translation: { x: 0, y: 0, z: 0 },
      axisRotation: {
        axis: { type: 'datum-axis', datumFeatureId: axis.featureId },
        angleDeg: 90
      }
    }).document;
    const sound = await rebuild(turned);
    expect(
      (sound.derived.featureWarnings ?? []).filter(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'refusal'
      )
    ).toEqual([]);
    await expect(flatPattern(sound, cover.featureId)).resolves.toMatchObject({
      featureId: cover.featureId
    });

    const stale = await rebuild(
      deleteFeature(sound, { featureId: rib.featureId })
    );
    expect(
      Object.values(stale.derived.sketchProjections ?? {}).map(
        (state) => state.status
      )
    ).toEqual(expect.arrayContaining(['broken', 'current']));
    await expect(flatPattern(stale, bracket.featureId)).rejects.toThrow(
      '“Bracket” is folded from the last valid geometry of “Blank”'
    );
    const pattern = await flatPattern(stale, cover.featureId);
    expect(pattern.bends).toHaveLength(1);
    const [dxf, svg] = files(pattern);
    expect(dxf).toContain('ENTITIES');
    expect(svg).toContain('<svg');
    // No false note for the Cover; the Bracket and the turned Block are
    // built from last-valid geometry and named.
    const named = staleProjectionExportBodies(stale).map(
      (entry) => entry.bodyId
    );
    expect(named).toEqual(expect.arrayContaining([bracket.bodyId, blockId]));
    expect(named).not.toContain(cover.bodyId);
  });
});
