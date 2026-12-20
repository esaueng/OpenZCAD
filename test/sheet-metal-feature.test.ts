import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addSketchFeature,
  assertDocumentContentSchema,
  createProjectDocument,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  normalizeDocument,
  renameParameter,
  setParameter,
  sheetMetalBody,
  type SheetMetalInput
} from '@openzcad/document-core';
import {
  computeSketchRegions,
  frameForPlaneRef,
  profileContainsPoint,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type SheetMetalFlatPattern
} from '@openzcad/kernel-adapter/exact';
import {
  bendZoneStart,
  bentZoneVolume,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  sheetMetalBendMetrics,
  toUserId,
  type BodyId,
  type DerivedState,
  type EntityId,
  type FeatureData,
  type FeatureId,
  type ParamValue,
  type ProjectDocument,
  type SheetMetalBend,
  type SheetMetalBendPosition,
  type SketchConstraintData,
  type SketchId,
  type SketchObjectData,
  type SketchPlaneRef,
  type SketchProfileReference
} from '@openzcad/shared';
import * as webGlimpse from '../apps/web/src/lib/glimpseContract';
import * as workerGlimpse from '../apps/web/worker/glimpseContract';
import { featureValueSummary } from '../apps/web/src/lib/featureSummary';
import { assertFeatureSketchProjectionsValid } from '../packages/kernel-adapter/src/exact-sketch-projection-failures';

/**
 * ROADMAP M16 slice 2: the `sheet-metal` feature kind, its commands and the
 * exact fold build, against analytic values from
 * `docs/plans/sheet-metal-plan.md`.
 */
let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => {
  adapter.dispose();
});

const user = toUserId('user_sheet_metal');
const DEG = Math.PI / 180;

/** The spec's L bracket: 50 × 50 outside from a 96.5239 blank. */
const T = 2;
const R = 2;
const K = 0.44;
const L_BLANK = 96.5239;
const L_LINE = 48.262;
const WIDTH = 40;

interface Sheet {
  document: ProjectDocument;
  bodyId: BodyId;
  featureId: FeatureId;
  sketchId: SketchId;
  /** Sketch object ids in order: the blank's objects, then the bend lines. */
  objectIds: EntityId[];
}

function line(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchObjectData {
  return { objectKind: 'line', x1, y1, x2, y2, construction: true };
}

function rectangle(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchObjectData {
  return {
    objectKind: 'rectangle',
    width: x1 - x0,
    height: y1 - y0,
    centerX: (x0 + x1) / 2,
    centerY: (y0 + y1) / 2
  };
}

function circle(x: number, y: number, radius: number): SketchObjectData {
  return { objectKind: 'circle', radius, centerX: x, centerY: y };
}

function bend(
  id: string,
  sketchId: SketchId,
  objectId: EntityId,
  overrides: Partial<SheetMetalBend> = {}
): SheetMetalBend {
  return {
    id,
    line: { sketchId, objectId },
    angleDeg: 90,
    direction: 'up',
    ...overrides
  };
}

/** The sketch cell that contains `point`, as a stored region reference. */
function cellAt(
  document: ProjectDocument,
  sketchId: SketchId,
  point: { x: number; y: number }
): SketchProfileReference {
  const sketch = findSketch(document, sketchId)!;
  const objects = sketch.objectIds.flatMap((id) => {
    const node = document.nodes[id];
    return node?.kind === 'sketch-object' ? [{ id, data: node.data }] : [];
  });
  const profile = computeSketchRegions(objects, (value: ParamValue) =>
    Number(value)
  ).find((candidate) => profileContainsPoint(candidate, point))!;
  return {
    profileId: profile.profileId,
    regionFingerprint: profile.regionFingerprint,
    samplePoint: profile.samplePoint,
    sourceArea: profile.area,
    sourceEntityIds: profile.sourceEntityIds
  };
}

/**
 * A sheet-metal part on the XY plane from `blank` (profile objects) and
 * `lines` (construction bend lines). `bends(lineIds)` builds the table.
 * `cells` picks the blank by points inside its cells; without it every cell
 * the blank's objects bound is used.
 */
function sheet(
  blank: SketchObjectData[],
  lines: SketchObjectData[],
  bends: (lineIds: EntityId[], sketchId: SketchId) => SheetMetalBend[],
  overrides: Partial<SheetMetalInput> = {},
  cells?: { x: number; y: number }[],
  base: ProjectDocument = createProjectDocument('Sheet', user)
): Sheet {
  const { document: withSketch, sketchId } = addSketchFeature(base, {
    name: 'Blank',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects: [...blank, ...lines]
  });
  const objectIds = [...(findSketch(withSketch, sketchId)?.objectIds ?? [])];
  const { document, bodyId } = sheetMetalBody(withSketch, {
    name: 'Sheet metal 1',
    sketchId,
    profiles: cells
      ? cells.map((point) => cellAt(withSketch, sketchId, point))
      : [{ all: true, sourceEntityIds: objectIds.slice(0, blank.length) }],
    thickness: T,
    bendRadius: R,
    kFactor: K,
    relief: { shape: 'none' },
    bends: bends(objectIds.slice(blank.length), sketchId),
    ...overrides
  });
  const feature = listFeaturesInOrder(document).find(
    (entry) => entry.bodyId === bodyId
  )!;
  return {
    document,
    bodyId,
    featureId: feature.featureId,
    sketchId,
    objectIds
  };
}

function lBracket(
  bendOverrides: Partial<SheetMetalBend> = {},
  overrides: Partial<SheetMetalInput> = {}
): Sheet {
  return sheet(
    [rectangle(0, 0, L_BLANK, WIDTH)],
    [line(L_LINE, 0, L_LINE, WIDTH)],
    ([lineId], sketchId) => [bend('b1', sketchId, lineId!, bendOverrides)],
    overrides
  );
}

function faceNames(derived: DerivedState, bodyId: BodyId): string[] {
  return derived.bodyRepresentations[bodyId]!.topology!.faces.map(
    (face) => face.reference?.lineageName ?? '(unnamed)'
  ).sort();
}

function refusalCode(derived: DerivedState): string | undefined {
  return derived.featureWarnings?.find((warning) => warning.kernelRefusal)
    ?.kernelRefusal?.code;
}

/** `F`'s volume with each zone's flat volume replaced by its bent volume. */
function foldedVolume(
  flat: number,
  zones: { angleDeg: number; width: number }[],
  thickness = T
): number {
  return zones.reduce((volume, { angleDeg, width }) => {
    const metrics = sheetMetalBendMetrics(angleDeg * DEG, R, thickness, K);
    return (
      volume -
      metrics.bendAllowance * thickness * width +
      bentZoneVolume(angleDeg * DEG, R, thickness, width)
    );
  }, flat);
}

const BA90 = sheetMetalBendMetrics(90 * DEG, R, T, K).bendAllowance;

describe('sheet-metal commands and document', () => {
  function blankDocument(): {
    document: ProjectDocument;
    sketchId: SketchId;
    rectId: EntityId;
    lineId: EntityId;
  } {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Sheet', user),
      {
        name: 'Blank',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          rectangle(0, 0, L_BLANK, WIDTH),
          line(L_LINE, 0, L_LINE, WIDTH)
        ]
      }
    );
    const [rectId, lineId] = findSketch(document, sketchId)!.objectIds;
    return { document, sketchId, rectId: rectId!, lineId: lineId! };
  }

  function input(
    base: ReturnType<typeof blankDocument>,
    overrides: Partial<SheetMetalInput> = {}
  ): SheetMetalInput {
    return {
      name: 'Sheet metal 1',
      sketchId: base.sketchId,
      profiles: [{ all: true, sourceEntityIds: [base.rectId] }],
      thickness: T,
      bendRadius: R,
      kFactor: K,
      bends: [bend('b1', base.sketchId, base.lineId)],
      ...overrides
    };
  }

  it('creates one feature owning one new body on the v58 schema', () => {
    const base = blankDocument();
    const command = commandFactories.sheetMetalBody(input(base));
    expect(() => command.validate(base.document)).not.toThrow();
    const next = command.apply(base.document);
    expect(next.bodyOrder).toHaveLength(1);
    const feature = listFeaturesInOrder(next).at(-1)!;
    expect(feature.featureKind).toBe('sheet-metal');
    expect(feature.bodyId).toBe(next.bodyOrder[0]);
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(58);
    expect(next.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(() => assertDocumentContentSchema(next)).not.toThrow();
  });

  it('accepts a flat sheet with no bends', () => {
    const base = blankDocument();
    expect(() =>
      commandFactories
        .sheetMetalBody(input(base, { bends: [] }))
        .validate(base.document)
    ).not.toThrow();
  });

  it.each<
    [
      string,
      (base: ReturnType<typeof blankDocument>) => Partial<SheetMetalInput>,
      RegExp
    ]
  >([
    [
      'zero thickness',
      () => ({ thickness: 0 }),
      /thickness must be greater than 0/
    ],
    ['zero radius', () => ({ bendRadius: 0 }), /radius must be greater than 0/],
    [
      'K-factor of 1',
      () => ({ kFactor: 1 }),
      /K-factor must be greater than 0 and less than 1/
    ],
    ['K-factor of 0', () => ({ kFactor: 0 }), /K-factor/],
    ['no cells', () => ({ profiles: [] }), /at least one sketch cell/],
    [
      'unknown material',
      () => ({ materialPresetId: 'unobtainium' }),
      /Unknown sheet metal material/
    ],
    [
      'unknown gauge',
      () => ({ gaugeId: 'steel-msg:99' }),
      /Unknown sheet metal gauge/
    ],
    [
      'zero relief width',
      () => ({ relief: { shape: 'rectangular', width: 0 } }),
      /relief width must be greater than 0/
    ],
    [
      'negative relief extension',
      () => ({ relief: { shape: 'obround', extension: -1 } }),
      /extension must not be negative/
    ],
    [
      'angle of 0°',
      (base) => ({
        bends: [bend('b1', base.sketchId, base.lineId, { angleDeg: 0 })]
      }),
      /angle must be greater than 0° and at most 180°/
    ],
    [
      'angle above 180°',
      (base) => ({
        bends: [bend('b1', base.sketchId, base.lineId, { angleDeg: 181 })]
      }),
      /at most 180°/
    ],
    [
      'bend radius of 0',
      (base) => ({
        bends: [bend('b1', base.sketchId, base.lineId, { radius: 0 })]
      }),
      /inside radius must be greater than 0/
    ],
    [
      'bend K-factor above 1',
      (base) => ({
        bends: [bend('b1', base.sketchId, base.lineId, { kFactor: 1.2 })]
      }),
      /K-factor must be greater than 0 and less than 1/
    ],
    [
      'outside mold line at 180°',
      (base) => ({
        bends: [
          bend('b1', base.sketchId, base.lineId, {
            angleDeg: 180,
            position: 'outside-mold-line'
          })
        ]
      }),
      /outside mold line/
    ],
    [
      'a bend on a rectangle',
      (base) => ({ bends: [bend('b1', base.sketchId, base.rectId)] }),
      /needs a straight sketch line/
    ],
    [
      'two bends with one id',
      (base) => ({
        bends: [
          bend('b1', base.sketchId, base.lineId),
          bend('b1', base.sketchId, base.lineId)
        ]
      }),
      /used twice/
    ],
    [
      'two bends on one line',
      (base) => ({
        bends: [
          bend('b1', base.sketchId, base.lineId),
          bend('b2', base.sketchId, base.lineId)
        ]
      }),
      /reuses another bend's line/
    ],
    [
      'a bend id with a bracket',
      (base) => ({ bends: [bend('b[1]', base.sketchId, base.lineId)] }),
      /needs an id/
    ]
  ])('refuses %s', (_label, overrides, message) => {
    const base = blankDocument();
    expect(() =>
      commandFactories
        .sheetMetalBody(input(base, overrides(base)))
        .validate(base.document)
    ).toThrow(message);
  });

  it('undoes, redoes and replays a create and an edit', () => {
    const base = blankDocument();
    const manager = new CommandManager(base.document);
    manager.execute(commandFactories.sheetMetalBody(input(base)));
    const feature = listFeaturesInOrder(manager.document).at(-1)!;
    const created = manager.document;
    manager.execute(
      commandFactories.updateSheetMetal({
        featureId: feature.featureId,
        rule: { thickness: 1.5, materialPresetId: 'mild-steel' },
        bends: [
          bend('b1', base.sketchId, base.lineId, {
            angleDeg: 45,
            direction: 'down'
          })
        ]
      })
    );
    const data = (document: ProjectDocument) =>
      listFeaturesInOrder(document).at(-1)!.data as Extract<
        FeatureData,
        { featureKind: 'sheet-metal' }
      >;
    expect(data(manager.document).thickness).toBe(1.5);
    expect(data(manager.document).bends[0]).toMatchObject({
      angleDeg: 45,
      direction: 'down'
    });
    // One transaction: one undo restores the rule and the bend table.
    manager.undo();
    expect(data(manager.document)).toEqual(data(created));
    manager.undo();
    expect(manager.document.bodyOrder).toHaveLength(0);
    manager.redo();
    manager.redo();
    expect(data(manager.document).materialPresetId).toBe('mild-steel');
    const replayed = replayCommands(base.document, manager.document.commandLog);
    expect(data(replayed)).toEqual(data(manager.document));
  });

  it('clears an optional rule field back to its default', () => {
    const base = blankDocument();
    const manager = new CommandManager(base.document);
    manager.execute(
      commandFactories.sheetMetalBody(
        input(base, { fixedPoint: [10, 10], kFactorMethod: 'din-6935' })
      )
    );
    const feature = listFeaturesInOrder(manager.document).at(-1)!;
    manager.execute(
      commandFactories.updateSheetMetal({
        featureId: feature.featureId,
        clear: ['fixedPoint', 'kFactorMethod']
      })
    );
    const data = listFeaturesInOrder(manager.document).at(-1)!.data;
    expect('fixedPoint' in data).toBe(false);
    expect('kFactorMethod' in data).toBe(false);
  });

  it('refuses an edit that leaves a bend out of range', () => {
    const base = blankDocument();
    const manager = new CommandManager(base.document);
    manager.execute(commandFactories.sheetMetalBody(input(base)));
    const feature = listFeaturesInOrder(manager.document).at(-1)!;
    expect(() =>
      manager.execute(
        commandFactories.updateSheetMetal({
          featureId: feature.featureId,
          bends: [bend('b1', base.sketchId, base.lineId, { angleDeg: 270 })]
        })
      )
    ).toThrow(/at most 180°/);
  });

  it('keeps expressions as stored and rewrites them on a parameter rename', () => {
    const base = blankDocument();
    let document = setParameter(base.document, { name: 't', expression: '2' });
    document = setParameter(document, { name: 'ang', expression: '90' });
    document = setParameter(document, { name: 'k', expression: '0.44' });
    const command = commandFactories.sheetMetalBody(
      input(base, {
        thickness: 't',
        bendRadius: 't',
        kFactor: 'k',
        relief: { shape: 'rectangular', width: 't', extension: 't / 2' },
        bends: [
          bend('b1', base.sketchId, base.lineId, {
            angleDeg: 'ang',
            radius: 't * 1.5',
            kFactor: 'k',
            relief: { shape: 'obround', width: 't' }
          })
        ]
      })
    );
    expect(() => command.validate(document)).not.toThrow();
    const stored = command.apply(document);
    const renamed = renameParameter(stored, { name: 't', newName: 'gauge' });
    const data = listFeaturesInOrder(renamed).at(-1)!.data as Extract<
      FeatureData,
      { featureKind: 'sheet-metal' }
    >;
    expect(data.thickness).toBe('gauge');
    expect(data.bendRadius).toBe('gauge');
    expect(data.kFactor).toBe('k');
    expect(data.relief).toEqual({
      shape: 'rectangular',
      width: 'gauge',
      extension: 'gauge / 2'
    });
    expect(data.bends[0]).toMatchObject({
      angleDeg: 'ang',
      radius: 'gauge * 1.5',
      kFactor: 'k',
      relief: { shape: 'obround', width: 'gauge' }
    });
  });

  it('refuses the feature on a document that declares an older schema', () => {
    const base = blankDocument();
    const older = {
      ...base.document,
      schemaVersion: 57
    } as unknown as ProjectDocument;
    expect(() => sheetMetalBody(older, input(base))).toThrow(
      /Sheet-metal features require project schema v58 or newer/
    );
    const current = sheetMetalBody(base.document, input(base)).document;
    // A stored document that claims v57 but holds the feature is refused...
    expect(() =>
      assertDocumentContentSchema({
        ...current,
        schemaVersion: 57
      } as unknown as ProjectDocument)
    ).toThrow(/schema v58/);
    // ...and a client older than the document refuses the document.
    expect(() =>
      normalizeDocument({
        ...current,
        schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION + 1
      } as unknown as ProjectDocument)
    ).toThrow();
  });

  it('summarises the feature and lists its operation for analytics', () => {
    const base = blankDocument();
    const document = sheetMetalBody(
      base.document,
      input(base, { thickness: 1.5 })
    ).document;
    const feature = listFeaturesInOrder(document).at(-1)!;
    expect(featureValueSummary(feature, {}, 'mm')).toBe('1.5 mm, 1 bend');
    const three = {
      ...feature,
      data: {
        ...feature.data,
        materialPresetId: 'mild-steel',
        bends: ['a', 'b', 'c'].map((id) => bend(id, base.sketchId, base.lineId))
      }
    } as typeof feature;
    expect(featureValueSummary(three, {}, 'mm')).toBe(
      '1.5 mm mild steel, 3 bends'
    );
    for (const contract of [webGlimpse, workerGlimpse]) {
      expect(contract.CAD_OPERATIONS).toContain('feature.sheet-metal');
    }
  });
});

describe('sheet-metal exact build', { timeout: 240_000 }, () => {
  it('builds a flat sheet with no bends', async () => {
    const flat = sheet([rectangle(0, 0, 60, 40)], [], () => []);
    const derived = await adapter.syncDocument(flat.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[flat.bodyId]!;
    expect(body.volume).toBeCloseTo(60 * 40 * T, 6);
    const names = faceNames(derived, flat.bodyId);
    expect(names).toHaveLength(6);
    expect(new Set(names).size).toBe(6);
    expect(names).toEqual(
      expect.arrayContaining([
        'sheet.face.top[fixed]',
        'sheet.face.bottom[fixed]'
      ])
    );
    expect(
      names.filter((name) => name.startsWith('sheet.face.edge[fixed].'))
    ).toHaveLength(4);
  });

  it("folds the spec's L bracket to 50 × 50 outside, every face named once", async () => {
    const bracket = lBracket();
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    // The larger region (x < 48.262) stays fixed; the flange turns up.
    expect(body.bbox.min.x).toBeCloseTo(0, 6);
    expect(body.bbox.max.x).toBeCloseTo(50, 3);
    expect(body.bbox.min.z).toBeCloseTo(0, 6);
    expect(body.bbox.max.z).toBeCloseTo(50, 3);
    expect(body.bbox.max.y - body.bbox.min.y).toBeCloseTo(WIDTH, 6);
    expect(body.volume).toBeCloseTo(
      foldedVolume(L_BLANK * WIDTH * T, [{ angleDeg: 90, width: WIDTH }]),
      5
    );
    const names = faceNames(derived, bracket.bodyId);
    expect(names).not.toContain('(unnamed)');
    expect(new Set(names).size).toBe(names.length);
    const rect = bracket.objectIds[0]!;
    // Two plate faces per region, the bend's two cylinders, and the blank's
    // four edges: the two long ones run on through the bend as one face.
    expect(names).toEqual(
      [
        'sheet.bend[b1].inner',
        'sheet.bend[b1].outer',
        'sheet.face.bottom[b1]',
        'sheet.face.bottom[fixed]',
        'sheet.face.top[b1]',
        'sheet.face.top[fixed]',
        ...[0, 1, 2, 3].map((segment) =>
          segment === 1
            ? `sheet.face.edge[b1].${rect}.${segment}`
            : `sheet.face.edge[fixed].${rect}.${segment}`
        )
      ].sort()
    );
    // Every edge between two of those faces is named from them.
    const edges = body.topology!.edges.map(
      (edge) => edge.reference?.lineageName
    );
    expect(edges).toContain(
      'sheet.edge.between.sheet.bend[b1].inner|sheet.face.top[fixed]'
    );
  });

  it('keeps every name across a thickness edit', async () => {
    const bracket = lBracket();
    const before = await adapter.syncDocument(bracket.document);
    const thicker = commandFactories
      .updateSheetMetal({
        featureId: bracket.featureId,
        rule: { thickness: 3 }
      })
      .apply(bracket.document);
    const after = await adapter.syncDocument(thicker);
    expect(after.warnings).toEqual([]);
    expect(after.bodyRepresentations[bracket.bodyId]!.volume).toBeCloseTo(
      foldedVolume(L_BLANK * WIDTH * 3, [{ angleDeg: 90, width: WIDTH }], 3),
      5
    );
    expect(faceNames(after, bracket.bodyId)).toEqual(
      faceNames(before, bracket.bodyId)
    );
    const edgeNames = (derived: DerivedState) =>
      derived.bodyRepresentations[bracket.bodyId]!.topology!.edges.map(
        (edge) => edge.reference?.lineageName ?? '(unnamed)'
      ).sort();
    expect(edgeNames(after)).toEqual(edgeNames(before));
  });

  it('mirrors the bracket for a down bend', async () => {
    const bracket = lBracket({ direction: 'down' });
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    expect(body.bbox.max.x).toBeCloseTo(50, 3);
    expect(body.bbox.max.z).toBeCloseTo(T, 6);
    expect(body.bbox.min.z).toBeCloseTo(T - 50, 3);
    expect(body.volume).toBeCloseTo(
      foldedVolume(L_BLANK * WIDTH * T, [{ angleDeg: 90, width: WIDTH }]),
      5
    );
  });

  it('builds the sheet below the sketch plane on the negative side', async () => {
    const bracket = lBracket({}, { thicknessSide: 'negative' });
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    expect(body.bbox.min.z).toBeCloseTo(-T, 6);
    expect(body.bbox.max.z).toBeCloseTo(50 - T, 3);
  });

  it('folds a U channel about its web', async () => {
    // Outside 30 / 60 / 30: flat 120 − 2·BD.
    const bd = sheetMetalBendMetrics(90 * DEG, R, T, K).bendDeduction;
    const flat = 120 - 2 * bd;
    const first = 30 - (R + T) + BA90 / 2;
    const channel = sheet(
      [rectangle(0, 0, flat, WIDTH)],
      [
        line(first, 0, first, WIDTH),
        line(flat - first, 0, flat - first, WIDTH)
      ],
      ([a, b], sketchId) => [
        bend('left', sketchId, a!),
        bend('right', sketchId, b!)
      ]
    );
    const derived = await adapter.syncDocument(channel.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[channel.bodyId]!;
    expect(body.bbox.max.x - body.bbox.min.x).toBeCloseTo(60, 6);
    expect(body.bbox.max.z - body.bbox.min.z).toBeCloseTo(30, 6);
    expect(body.volume).toBeCloseTo(
      foldedVolume(flat * WIDTH * T, [
        { angleDeg: 90, width: WIDTH },
        { angleDeg: 90, width: WIDTH }
      ]),
      5
    );
    const names = faceNames(derived, channel.bodyId);
    expect(names).not.toContain('(unnamed)');
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'sheet.face.top[fixed]',
        'sheet.face.top[left]',
        'sheet.face.top[right]',
        'sheet.bend[left].inner',
        'sheet.bend[right].outer'
      ])
    );
  });

  it('folds a 180° bend back over the sheet', async () => {
    const hem = sheet(
      [rectangle(0, 0, 100, 30)],
      [line(60, 0, 60, 30)],
      ([lineId], sketchId) => [
        bend('hem', sketchId, lineId!, { angleDeg: 180 })
      ]
    );
    const derived = await adapter.syncDocument(hem.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[hem.bodyId]!;
    // The flange lies 2R above the sheet: 2T + 2R high in all.
    expect(body.bbox.max.z - body.bbox.min.z).toBeCloseTo(2 * T + 2 * R, 6);
    expect(body.volume).toBeCloseTo(
      foldedVolume(100 * 30 * T, [{ angleDeg: 180, width: 30 }]),
      5
    );
  });

  it.each<SheetMetalBendPosition>([
    'centerline',
    'fixed-side',
    'moving-side',
    'outside-mold-line'
  ])('places a %s bend where bendZoneStart says', async (position) => {
    const bracket = lBracket({ position }, { fixedPoint: [10, 20] });
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const metrics = sheetMetalBendMetrics(90 * DEG, R, T, K);
    const start = bendZoneStart(position, metrics);
    // The zone starts `start` from the line toward the flange; at 90° up the
    // flange's outside face stands R + T beyond it.
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    expect(body.bbox.max.x).toBeCloseTo(L_LINE + start + R + T, 6);
    const pattern = await adapter.sheetMetalFlatPattern(
      bracket.document,
      bracket.featureId
    );
    expect(pattern.bends[0]!.segment[0][0]).toBeCloseTo(
      L_LINE + start + metrics.bendAllowance / 2,
      9
    );
  });

  it('follows the fixed point: the other region stays still', async () => {
    const bracket = lBracket({}, { fixedPoint: [90, 20] });
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    expect(body.bbox.max.x).toBeCloseTo(L_BLANK, 6);
    expect(body.bbox.max.z).toBeCloseTo(50, 3);
    expect(faceNames(derived, bracket.bodyId)).toContain('sheet.face.top[b1]');
  });

  it('builds a tab on a plate with relief, and refuses it without', async () => {
    // Plate x ∈ [0, 40], y ∈ [0, 60]; tab x ∈ [40, 70], y ∈ [20, 40]. The
    // bend line spans the tab's width just inside the plate's edge.
    const outline: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 20],
      [70, 20],
      [70, 40],
      [40, 40],
      [40, 60],
      [0, 60]
    ];
    const blank = outline.map(([x, y], index): SketchObjectData => {
      const [nextX, nextY] = outline[(index + 1) % outline.length]!;
      return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
    });
    const lines = [line(39, 20, 39, 40)];
    const table = ([lineId]: EntityId[], sketchId: SketchId) => [
      bend('tab', sketchId, lineId!)
    ];
    const cells = [{ x: 5, y: 5 }];
    const relieved = sheet(
      blank,
      lines,
      table,
      { relief: { shape: 'rectangular' } },
      cells
    );
    const derived = await adapter.syncDocument(relieved.document);
    expect(derived.warnings).toEqual([]);
    const zoneLo = 39 - BA90 / 2;
    // Each slot is T wide and runs from T behind the zone to the plate edge.
    const flat = (40 * 60 + 30 * 20 - 2 * T * (40 - (zoneLo - T))) * T;
    const body = derived.bodyRepresentations[relieved.bodyId]!;
    expect(body.volume).toBeCloseTo(
      foldedVolume(flat, [{ angleDeg: 90, width: 20 }]),
      5
    );
    expect(faceNames(derived, relieved.bodyId)).toEqual(
      expect.arrayContaining([
        'sheet.face.top[tab]',
        'sheet.bend[tab].inner',
        'sheet.face.edge[fixed].relief[tab].start.far',
        'sheet.face.edge[fixed].relief[tab].end.back'
      ])
    );

    const obround = await adapter.syncDocument(
      sheet(blank, lines, table, { relief: { shape: 'obround' } }, cells)
        .document
    );
    // Its own rounded relief ends are not "a hole near the bend".
    expect(obround.warnings).toEqual([]);

    const attached = await adapter.syncDocument(
      sheet(blank, lines, table, { relief: { shape: 'none' } }, cells).document
    );
    expect(refusalCode(attached)).toBe('sheet-metal:bend-not-separating');
    expect(attached.warnings.join('\n')).toMatch(/add relief/);
  });

  it('keeps holes in the regions and refuses one in a bend zone', async () => {
    const lines = [line(L_LINE, 0, L_LINE, WIDTH)];
    const table = ([lineId]: EntityId[], sketchId: SketchId) => [
      bend('b1', sketchId, lineId!)
    ];
    const holed = sheet(
      [rectangle(0, 0, L_BLANK, WIDTH), circle(20, 20, 4), circle(80, 20, 4)],
      lines,
      table,
      {},
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(holed.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[holed.bodyId]!;
    expect(body.volume).toBeCloseTo(
      foldedVolume((L_BLANK * WIDTH - 2 * Math.PI * 16) * T, [
        { angleDeg: 90, width: WIDTH }
      ]),
      5
    );
    const names = faceNames(derived, holed.bodyId);
    expect(names).not.toContain('(unnamed)');
    expect(names).toEqual(
      expect.arrayContaining([
        `sheet.face.edge[fixed].${holed.objectIds[1]}.circle`,
        `sheet.face.edge[b1].${holed.objectIds[2]}.circle`
      ])
    );

    const blocked = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, L_BLANK, WIDTH), circle(L_LINE, 20, 4)],
        lines,
        table,
        {},
        [{ x: 5, y: 5 }]
      ).document
    );
    expect(refusalCode(blocked)).toBe('sheet-metal:bend-zone-not-clear');
  });

  it('refuses overlapping bend zones', async () => {
    const derived = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, L_BLANK, WIDTH)],
        [line(48, 0, 48, WIDTH), line(50, 0, 50, WIDTH)],
        ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)]
      ).document
    );
    expect(refusalCode(derived)).toBe('sheet-metal:bends-overlap');
  });

  it('names both bends when their zones touch with no flat between them (#2323)', async () => {
    // The issue's fixture: 40° down at X24 and 50° up beside it, R 2.5, K 0.4.
    const settings = { radius: 2.5, kFactor: 0.4 };
    const first = sheetMetalBendMetrics(40 * DEG, 2.5, T, 0.4);
    const second = sheetMetalBendMetrics(50 * DEG, 2.5, T, 0.4);
    const touching = 26.59181393921158;
    expect(touching).toBeCloseTo(
      24 + first.bendAllowance / 2 + second.bendAllowance / 2,
      12
    );
    const pair = (x: number) =>
      adapter.syncDocument(
        sheet(
          [rectangle(0, 0, 40, 60)],
          [line(24, 0, 24, 60), line(x, 0, x, 60)],
          ([a, b], sketchId) => [
            bend('a', sketchId, a!, {
              ...settings,
              angleDeg: 40,
              direction: 'down'
            }),
            bend('b', sketchId, b!, { ...settings, angleDeg: 50 })
          ]
        ).document
      );

    // Only the short-flange advisories: the part builds.
    const separated = await pair(26.65);
    expect(refusalCode(separated)).toBeUndefined();
    expect(Object.keys(separated.bodyRepresentations)).toHaveLength(1);

    const met = await pair(touching);
    expect(refusalCode(met)).toBe('sheet-metal:bends-overlap');
    const message = met.warnings.join('\n');
    expect(message).toMatch(/bend 1 and bend 2/);
    expect(message).toMatch(/no flat/);
    expect(message).not.toMatch(/edge of the sheet/);

    const overlapping = await pair(26.55);
    expect(refusalCode(overlapping)).toBe('sheet-metal:bends-overlap');
    expect(overlapping.warnings.join('\n')).toMatch(/overlap in the flat/);

    // A zone that ends on the blank's own edge keeps the perimeter message.
    const atEdge = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 40, 60)],
        [line(BA90 / 2, 0, BA90 / 2, 60)],
        ([lineId], sketchId) => [bend('b1', sketchId, lineId!)]
      ).document
    );
    expect(refusalCode(atEdge)).toBe('sheet-metal:bend-line-outside');
    expect(atEdge.warnings.join('\n')).toMatch(/edge of the sheet/);
  });

  it('folds touching collinear guides with one setting as one bend (#2308)', async () => {
    const blank = [rectangle(0, 0, 48, 60)];
    const build = async (
      lines: SketchObjectData[],
      overrides: Partial<SheetMetalInput> = {}
    ) => {
      const part = sheet(
        blank,
        lines,
        (ids, sketchId) =>
          ids.map((id, index) => bend(`g${index}`, sketchId, id)),
        overrides
      );
      return {
        part,
        derived: await adapter.syncDocument(part.document),
        pattern: await adapter.sheetMetalFlatPattern(
          part.document,
          part.featureId
        )
      };
    };
    // The outline's straight edges, whichever way round each is listed.
    const outline = (pattern: SheetMetalFlatPattern) =>
      pattern.loops
        .flatMap((loop) => loop.entities)
        .map((entity) => {
          if (entity.kind !== 'line') return entity.kind;
          const ends = [entity.start, entity.end]
            .map((point) =>
              point.map((value) => Math.round(value * 1e9) / 1e9 + 0).join()
            )
            .sort();
          return ends.join(' ');
        })
        .sort();
    for (const overrides of [
      {},
      { relief: { shape: 'rectangular' as const } }
    ]) {
      const single = await build([line(24, 0, 24, 60)], overrides);
      expect(single.derived.warnings).toEqual([]);
      const singleBody =
        single.derived.bodyRepresentations[single.part.bodyId]!;
      for (const lines of [
        [line(24, 0, 24, 30), line(24, 30, 24, 60)],
        // Drawn the other way round, and listed second span first.
        [line(24, 60, 24, 30), line(24, 30, 24, 0)]
      ]) {
        const joined = await build(lines, overrides);
        expect(joined.derived.warnings).toEqual([]);
        const body = joined.derived.bodyRepresentations[joined.part.bodyId]!;
        expect(body.volume).toBeCloseTo(singleBody.volume, 6);
        for (const axis of ['x', 'y', 'z'] as const) {
          expect(body.bbox.min[axis]).toBeCloseTo(singleBody.bbox.min[axis], 9);
          expect(body.bbox.max[axis]).toBeCloseTo(singleBody.bbox.max[axis], 9);
        }
        // One bend, named by the first guide of the chain, and no relief at
        // the joint: the flat outline is the continuous line's.
        const names = (entry: typeof single) =>
          faceNames(entry.derived, entry.part.bodyId).map((name) =>
            name.replace(entry.part.objectIds[0]!, 'blank')
          );
        expect(names(joined)).toEqual(names(single));
        expect(outline(joined.pattern)).toEqual(outline(single.pattern));
        expect(joined.pattern.bends).toHaveLength(1);
        const [chain] = joined.pattern.bends;
        const [whole] = single.pattern.bends;
        expect(chain!.bendId).toBe('g0');
        expect(chain!.lineLength).toBeCloseTo(60, 9);
        expect(chain!.bendAllowance).toBe(whole!.bendAllowance);
        expect(chain!.kFactor).toBe(whole!.kFactor);
        const ends = (segment: [[number, number], [number, number]]) =>
          [...segment].sort((p, q) => p[1] - q[1]).flat();
        ends(chain!.segment).forEach((value, index) =>
          expect(value).toBeCloseTo(ends(whole!.segment)[index]!, 9)
        );
      }
    }
  });

  it('keeps collinear guides apart across a gap, an angle or different settings (#2308)', async () => {
    const blank = [rectangle(0, 0, 48, 60)];
    const gap = await adapter.syncDocument(
      sheet(
        blank,
        [line(24, 0, 24, 29.9), line(24, 30, 24, 60)],
        ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)]
      ).document
    );
    expect(refusalCode(gap)).toBe('sheet-metal:bend-not-separating');

    const angled = await adapter.syncDocument(
      sheet(
        blank,
        [line(24, 0, 24, 30), line(24, 30, 25, 60)],
        ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)]
      ).document
    );
    expect(refusalCode(angled)).toBeDefined();

    for (const other of [
      { angleDeg: 80 },
      { direction: 'down' as const },
      { radius: 3 },
      { kFactor: 0.4 }
    ]) {
      const differing = await adapter.syncDocument(
        sheet(
          blank,
          [line(24, 0, 24, 30), line(24, 30, 24, 60)],
          ([a, b], sketchId) => [
            bend('a', sketchId, a!),
            bend('b', sketchId, b!, other)
          ]
        ).document
      );
      expect(refusalCode(differing)).toBe('sheet-metal:bend-not-separating');
      const message = differing.warnings.join('\n');
      expect(message).toMatch(/bend 1/);
      expect(message).toMatch(/bend 2 continues its line/);
      expect(message).toMatch(/different settings/);
    }
  });

  /** A closed polygon blank of profile lines. */
  function polygon(points: [number, number][]): SketchObjectData[] {
    return points.map(([x, y], index): SketchObjectData => {
      const [nextX, nextY] = points[(index + 1) % points.length]!;
      return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
    });
  }

  it('keeps guides that meet in air between two tabs as two bends (#2308 review)', async () => {
    // A web x ∈ [0, 30] with tabs out to x = 70 at y ∈ [20, 40] and
    // [60, 80]; the guides meet at y = 50, between the tabs.
    const blank = polygon([
      [0, 0],
      [30, 0],
      [30, 20],
      [70, 20],
      [70, 40],
      [30, 40],
      [30, 60],
      [70, 60],
      [70, 80],
      [30, 80],
      [30, 100],
      [0, 100]
    ]);
    const lines = [line(45, 20, 45, 50), line(45, 50, 45, 80)];
    const table = ([a, b]: EntityId[], sketchId: SketchId) => [
      bend('a', sketchId, a!),
      bend('b', sketchId, b!)
    ];
    const cells = [{ x: 5, y: 5 }];
    const plain = sheet(blank, lines, table, {}, cells);
    const derived = await adapter.syncDocument(plain.document);
    expect(refusalCode(derived)).toBeUndefined();
    expect(faceNames(derived, plain.bodyId)).toEqual(
      expect.arrayContaining(['sheet.face.top[a]', 'sheet.face.top[b]'])
    );
    const pattern = await adapter.sheetMetalFlatPattern(
      plain.document,
      plain.featureId
    );
    expect(pattern.bends.map((entry) => entry.bendId)).toEqual(['a', 'b']);

    // Each guide keeps its own reliefs, so the web is notched at y = 48–52.
    const relieved = sheet(
      blank,
      lines,
      table,
      { relief: { shape: 'rectangular', width: 2, extension: 20 } },
      cells
    );
    const withRelief = await adapter.sheetMetalFlatPattern(
      relieved.document,
      relieved.featureId
    );
    const walls = withRelief.loops
      .flatMap((loop) => loop.entities)
      .flatMap((entity) =>
        entity.kind === 'line' &&
        Math.abs(entity.start[1] - entity.end[1]) < 1e-9 &&
        Math.max(entity.start[0], entity.end[0]) <= 30 + 1e-9
          ? [entity.start[1]]
          : []
      );
    expect(walls.some((y) => Math.abs(y - 48) < 1e-9)).toBe(true);
    expect(walls.some((y) => Math.abs(y - 52) < 1e-9)).toBe(true);
    expect(withRelief.bends.map((entry) => entry.bendId)).toEqual(['a', 'b']);
  });

  it('refuses a joined guide that lies wholly off the blank (#2308 review)', async () => {
    const derived = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 48, 60)],
        [line(24, 0, 24, 70), line(24, 70, 24, 80)],
        ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)]
      ).document
    );
    expect(refusalCode(derived)).toBe('sheet-metal:bend-line-outside');
    expect(derived.warnings.join('\n')).toMatch(/bend 2/);
  });

  it('joins guide ends only within the length tolerance (#2308 review)', async () => {
    // The blank's tolerance is 1e-8 of its 76.9 diagonal: 7.7e-7.
    const shifted = (offset: number) =>
      adapter.syncDocument(
        sheet(
          [rectangle(0, 0, 48, 60)],
          [
            line(24, 0, 24, 30),
            line(24 + offset, 30 + offset, 24 + offset, 60)
          ],
          ([a, b], sketchId) => [
            bend('a', sketchId, a!),
            bend('b', sketchId, b!)
          ]
        ).document
      );
    // 6e-7 along and across is 8.5e-7 apart: two lines, as on main.
    const apart = await shifted(6e-7);
    expect(refusalCode(apart)).toBe('sheet-metal:bend-not-separating');
    expect(apart.warnings.join('\n')).not.toMatch(/continues its line/);
    // 4e-7 along and across is 5.7e-7 apart: one guide.
    const joined = await shifted(4e-7);
    expect(refusalCode(joined)).toBeUndefined();
  });

  it('keeps a joined guide’s own touching-zone refusal (#2308 review 2)', async () => {
    const touching = 24 + BA90;
    const continuous = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 48, 60)],
        [line(24, 0, 24, 60), line(touching, 0, touching, 60)],
        ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)]
      ).document
    );
    expect(refusalCode(continuous)).toBe('sheet-metal:bends-overlap');
    // The same zones with the first guide split at y = 30.
    const split = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 48, 60)],
        [
          line(24, 0, 24, 30),
          line(24, 30, 24, 60),
          line(touching, 0, touching, 60)
        ],
        ([a, a2, b], sketchId) => [
          bend('a', sketchId, a!),
          bend('a2', sketchId, a2!),
          bend('b', sketchId, b!)
        ]
      ).document
    );
    expect(refusalCode(split)).toBe('sheet-metal:bends-overlap');
    const message = split.warnings.join('\n');
    expect(message).toMatch(/bend 1 \(joined with bend 2\) and bend 3/);
    expect(message).toMatch(/no flat/);
    expect(message).not.toMatch(/different settings/);
  });

  it('builds as separate lines a split guide whose joined fold refuses (#2308 review 4)', async () => {
    // Joining A and B drops their reliefs at y = 30, which clear C's
    // flange; folded joined, C's flange runs into the plate. Apart, it
    // builds as on main.
    const part = sheet(
      polygon([
        [0, 0],
        [48, 0],
        [48, 60],
        [0, 60],
        [0, 31.8],
        [19, 31.8],
        [19, 30.2],
        [0, 30.2],
        [0, 29.98],
        [18, 29.98],
        [18, 29.75],
        [4.5, 29.75],
        [4.5, 28.3],
        [18, 28.3],
        [18, 28],
        [0, 28]
      ]),
      [
        line(24, 0, 24, 30),
        line(24, 30, 24, 60),
        line(13.5, 28.3, 13.5, 29.75)
      ],
      ([a, b, c], sketchId) => {
        const relief = {
          shape: 'rectangular' as const,
          width: 2,
          extension: 8
        };
        return [
          bend('A', sketchId, a!, { angleDeg: 135, relief }),
          bend('B', sketchId, b!, { angleDeg: 135, relief }),
          bend('C', sketchId, c!, { angleDeg: 135, relief: { shape: 'none' } })
        ];
      },
      { fixedPoint: [19, 10] },
      [{ x: 19, y: 8 }]
    );
    const derived = await adapter.syncDocument(part.document);
    expect(refusalCode(derived)).toBeUndefined();
    const body = derived.bodyRepresentations[part.bodyId]!;
    const pattern = await adapter.sheetMetalFlatPattern(
      part.document,
      part.featureId
    );
    const preview = await adapter.sheetMetalFoldPreview(
      part.document,
      part.featureId,
      1
    );
    // Values from origin/main (6b354fac8), which builds the lines apart.
    expect(body.volume).toBeCloseTo(5601.72783278754, 6);
    expect(body.bbox.max.x).toBeCloseTo(24.607079934123025, 9);
    expect(body.bbox.max.y).toBeCloseTo(60, 9);
    expect(body.bbox.max.z).toBeCloseTo(21.39983308661781, 9);
    expect(preview.volume).toBeCloseTo(body.volume, 9);
    expect(pattern.loops.map((loop) => loop.entities.length)).toEqual([28]);
    // Three bend rows; A and B keep their reliefs at y = 28–32.
    expect(
      pattern.bends.map((entry) => [
        entry.bendId,
        entry.segment.map(([x, y]) => [x, Number(y.toFixed(9))])
      ])
    ).toEqual([
      [
        'A',
        [
          [24, 0],
          [24, 28]
        ]
      ],
      [
        'B',
        [
          [24, 32],
          [24, 60]
        ]
      ],
      [
        'C',
        [
          [13.5, 28.3],
          [13.5, 29.75]
        ]
      ]
    ]);
  });

  it('builds as separate lines a split guide that refuses joined (#2308 review 3)', async () => {
    // A right-edge notch at y ∈ [27.75, 32.25] reaches the zone's far edge.
    // Joined, the zone meets two flat regions on that side; apart, each
    // line's relief at y = 30 frees it, as on main.
    const edge = 24 + BA90 / 2;
    const part = sheet(
      polygon([
        [0, 0],
        [48, 0],
        [48, 27.75],
        [edge, 27.75],
        [edge, 32.25],
        [48, 32.25],
        [48, 60],
        [0, 60]
      ]),
      [line(24, 0, 24, 30), line(24, 30, 24, 60)],
      ([a, b], sketchId) => [bend('a', sketchId, a!), bend('b', sketchId, b!)],
      {
        relief: { shape: 'rectangular', width: 2, extension: 1 },
        fixedPoint: [10, 30]
      },
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(part.document);
    expect(refusalCode(derived)).toBeUndefined();
    expect(Object.keys(derived.bodyRepresentations)).toHaveLength(1);
    const pattern = await adapter.sheetMetalFlatPattern(
      part.document,
      part.featureId
    );
    expect(pattern.bends.map((entry) => entry.bendId)).toEqual(['a', 'b']);
  });

  /** The #2308 review fixture: a web with tabs at y ∈ [20, 40] and [60, 80]. */
  const twoTabs = () =>
    polygon([
      [0, 0],
      [30, 0],
      [30, 20],
      [70, 20],
      [70, 40],
      [30, 40],
      [30, 60],
      [70, 60],
      [70, 80],
      [30, 80],
      [30, 100],
      [0, 100]
    ]);

  /** `twoTabs` with a third tab at y ∈ [100, 120]. */
  const threeTabs = () =>
    polygon([
      [0, 0],
      [30, 0],
      [30, 20],
      [70, 20],
      [70, 40],
      [30, 40],
      [30, 60],
      [70, 60],
      [70, 80],
      [30, 80],
      [30, 100],
      [70, 100],
      [70, 120],
      [30, 120],
      [30, 140],
      [0, 140]
    ]);

  /** Guides at x = 45 over `spans`, one bend row each, named `ids`. */
  const guides = async (
    blank: SketchObjectData[],
    spans: [number, number][],
    ids: string[] = spans.map((_span, index) => 'abcdef'[index]!)
  ) => {
    const part = sheet(
      blank,
      spans.map(([from, to]) => line(45, from, 45, to)),
      (lineIds, sketchId) =>
        lineIds.map((lineId, index) => bend(ids[index]!, sketchId, lineId)),
      {},
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(part.document);
    return {
      derived,
      volume: derived.bodyRepresentations[part.bodyId]?.volume,
      pattern:
        refusalCode(derived) === undefined
          ? await adapter.sheetMetalFlatPattern(part.document, part.featureId)
          : null
    };
  };

  /** Each folded bend's id and the y range it folds, lowest first. */
  const foldedLines = (pattern: SheetMetalFlatPattern | null) =>
    (pattern?.bends ?? [])
      .map((entry) => {
        const ys = entry.segment.map(([, y]) => y).sort((p, q) => p - q);
        return {
          id: entry.bendId,
          from: Number(ys[0]!.toFixed(6)),
          to: Number(ys[1]!.toFixed(6))
        };
      })
      .sort((p, q) => p.from - q.from);

  it('never says lines with one setting differ when a join is kept apart (#2308 review 2)', async () => {
    // The joint at y = 50 is in air, so the guides plan apart, and the
    // first, which starts inside the lower tab, does not part it.
    const { derived } = await guides(twoTabs(), [
      [25, 50],
      [50, 80]
    ]);
    expect(refusalCode(derived)).toBe('sheet-metal:bend-not-separating');
    expect(derived.warnings.join('\n')).not.toMatch(/different settings/);
  });

  it('keeps a chain’s certain joints when another of its joints is in air (#2503)', async () => {
    // The joint at y = 30 is on the lower tab, the one at y = 50 in air:
    // only the second is parted, so the lower tab folds as one bend.
    const issue = await guides(twoTabs(), [
      [20, 30],
      [30, 50],
      [50, 80]
    ]);
    expect(refusalCode(issue.derived)).toBeUndefined();
    expect(foldedLines(issue.pattern)).toEqual([
      { id: 'a', from: 20, to: 40 },
      { id: 'c', from: 60, to: 80 }
    ]);
    // The same part drawn as those two lines.
    const drawn = await guides(twoTabs(), [
      [20, 50],
      [50, 80]
    ]);
    expect(refusalCode(drawn.derived)).toBeUndefined();
    expect(issue.volume).toBeCloseTo(drawn.volume!, 6);

    // With the third guide starting at y = 51 there is no joint in air.
    const gapped = await guides(twoTabs(), [
      [20, 30],
      [30, 50],
      [51, 80]
    ]);
    expect(refusalCode(gapped.derived)).toBeUndefined();
    expect(foldedLines(gapped.pattern)).toEqual([
      { id: 'a', from: 20, to: 40 },
      { id: 'c', from: 60, to: 80 }
    ]);
  });

  it('parts the same joints whatever the order of the bend table (#2503)', async () => {
    const spans: Record<string, [number, number]> = {
      a: [20, 30],
      b: [30, 50],
      c: [50, 80]
    };
    const orders = [
      ['a', 'b', 'c'],
      ['a', 'c', 'b'],
      ['b', 'a', 'c'],
      ['b', 'c', 'a'],
      ['c', 'a', 'b'],
      ['c', 'b', 'a']
    ];
    const ranges = (lines: { from: number; to: number }[]) =>
      lines.map(({ from, to }) => ({ from, to }));
    let reference: number | undefined;
    for (const order of orders) {
      const result = await guides(
        twoTabs(),
        order.map((id) => spans[id]!),
        order
      );
      expect(refusalCode(result.derived), order.join('')).toBeUndefined();
      const lines = foldedLines(result.pattern);
      expect(ranges(lines), order.join('')).toEqual([
        { from: 20, to: 40 },
        { from: 60, to: 80 }
      ]);
      // The joined bend keeps the id of its first row in the table.
      expect(lines[0]!.id).toBe(order.find((id) => id !== 'c'));
      reference ??= result.volume;
      expect(result.volume).toBeCloseTo(reference!, 6);
    }
  });

  it('builds as main does when the chain kept joined refuses (#2503 review)', async () => {
    // The #2308 review 3 plate, with a strip up to a tab at y ∈ [80, 100]
    // and a tail below. The vertical joint at y = 30 is inside the plate,
    // the one at y = 70 in air; kept joined, the 0–70 line meets the notch
    // and refuses. Main parts the vertical guides and keeps the tail's two
    // halves joined, and so must this: with nothing joined the tail's
    // halves do not part it.
    const edge = 24 + BA90 / 2;
    const part = sheet(
      polygon([
        [0, -40],
        [10, -40],
        [10, 0],
        [48, 0],
        [48, 27.75],
        [edge, 27.75],
        [edge, 32.25],
        [48, 32.25],
        [48, 60],
        [10, 60],
        [10, 80],
        [48, 80],
        [48, 100],
        [0, 100]
      ]),
      [
        line(24, 0, 24, 30),
        line(24, 30, 24, 70),
        line(24, 70, 24, 100),
        line(0, -20, 5, -20),
        line(5, -20, 10, -20)
      ],
      ([a, b, c, d, e], sketchId) => [
        bend('a', sketchId, a!),
        bend('b', sketchId, b!),
        bend('c', sketchId, c!),
        bend('d', sketchId, d!, { relief: { shape: 'none' } }),
        bend('e', sketchId, e!, { relief: { shape: 'none' } })
      ],
      {
        relief: { shape: 'rectangular', width: 2, extension: 1 },
        fixedPoint: [5, 50]
      },
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(part.document);
    expect(refusalCode(derived)).toBeUndefined();
    const pattern = await adapter.sheetMetalFlatPattern(
      part.document,
      part.featureId
    );
    expect(pattern.bends.map((entry) => entry.bendId)).toEqual([
      'a',
      'b',
      'c',
      'd'
    ]);
  });

  it('builds as main does when a joint held from one end only refuses joined (#2503 review 2)', async () => {
    // The plate above with its tail run down to y = -10000, so the join
    // tolerance (1e-8 of the diagonal) is 1e-4, and the vertical guides
    // meeting at the plate's top edge: b's end is inside the plate by more
    // than the tolerance, c's is not. Listed c first, main reads c's end,
    // parts the vertical guides and builds; read from b's end the joint
    // holds, and joined, the vertical line meets the notch and refuses.
    const edge = 24 + BA90 / 2;
    const part = sheet(
      polygon([
        [0, -10000],
        [10, -10000],
        [10, 0],
        [48, 0],
        [48, 27.75],
        [edge, 27.75],
        [edge, 32.25],
        [48, 32.25],
        [48, 60],
        [10, 60],
        [10, 80],
        [48, 80],
        [48, 100],
        [0, 100]
      ]),
      [
        line(24, 100, 24, 59.999975),
        line(24, 0, 24, 30),
        line(24, 30, 24, 59.99989),
        line(0, -20, 5, -20),
        line(5, -20, 10, -20)
      ],
      ([c, a, b, d, e], sketchId) => [
        bend('c', sketchId, c!),
        bend('a', sketchId, a!),
        bend('b', sketchId, b!),
        bend('d', sketchId, d!, { relief: { shape: 'none' } }),
        bend('e', sketchId, e!, { relief: { shape: 'none' } })
      ],
      {
        relief: { shape: 'rectangular', width: 2, extension: 1 },
        fixedPoint: [5, 50]
      },
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(part.document);
    expect(refusalCode(derived)).toBeUndefined();
    const pattern = await adapter.sheetMetalFlatPattern(
      part.document,
      part.featureId
    );
    expect(pattern.bends.map((entry) => entry.bendId).sort()).toEqual([
      'a',
      'b',
      'c',
      'd'
    ]);
  });

  it('builds as main does when parting every doubtful joint at once leaves nothing joined (#2503 review 3)', async () => {
    // Both joints start in doubt. Main parts the vertical chain first,
    // which moves its reliefs, and the horizontal joint then holds; parting
    // both at once leaves bend 3 short of the material and nothing joined,
    // so that refusal must still give way to main's plan.
    const part = sheet(
      polygon([
        [0, -10000],
        [10, -10000],
        [10, 0],
        [48, 0],
        [48, 40],
        [10, 40],
        [10, 180],
        [48, 180],
        [48, 220],
        [10, 220],
        [10, 222],
        [48, 222],
        [48, 260],
        [0, 260]
      ]),
      [
        line(24, 0, 24, 110),
        line(24.000095, 110, 24.000095, 220),
        line(0, 230, 20.737986599415347, 230),
        line(20.737986599415347, 230, 48, 230)
      ],
      ([a, b, c, d], sketchId) => {
        const relief = {
          shape: 'rectangular' as const,
          width: 14,
          extension: 1
        };
        return [
          bend('a', sketchId, a!, { relief }),
          bend('b', sketchId, b!, { relief }),
          bend('c', sketchId, c!, { relief: { shape: 'none' } }),
          bend('d', sketchId, d!, { relief: { shape: 'none' } })
        ];
      },
      { fixedPoint: [5, 245] },
      [{ x: 5, y: 5 }]
    );
    const derived = await adapter.syncDocument(part.document);
    expect(refusalCode(derived)).toBeUndefined();
  });

  it('reads a joint from both guides’ ends, whatever the order of the bend table (#2503 review)', async () => {
    // Guide ends 1.25e-6 apart, inside the join tolerance (1e-8 of the
    // blank's diagonal, 1.6e-6), by the lower tab's edge at y = 40: A's end
    // lies inside the tab by more than the tolerance, B's does not. The
    // joint is read from both ends, so A and B join in either order (on
    // main only when A came first); the joint at y = 90 is in air.
    const lines: Record<string, SketchObjectData> = {
      A: line(45, 20, 45, 39.99999825),
      B: line(45, 90, 45, 39.9999995),
      C: line(45, 90, 45, 120)
    };
    const folded = async (ids: string[]) => {
      const part = sheet(
        threeTabs(),
        ids.map((id) => lines[id]!),
        (lineIds, sketchId) =>
          lineIds.map((lineId, index) => bend(ids[index]!, sketchId, lineId)),
        {},
        [{ x: 5, y: 5 }]
      );
      const derived = await adapter.syncDocument(part.document);
      expect(refusalCode(derived), ids.join('')).toBeUndefined();
      return foldedLines(
        await adapter.sheetMetalFlatPattern(part.document, part.featureId)
      ).map(({ from, to }) => ({ from, to }));
    };
    const expected = [
      { from: 20, to: 40 },
      { from: 60, to: 80 },
      { from: 100, to: 120 }
    ];
    for (const ids of [
      ['A', 'B', 'C'],
      ['B', 'A', 'C'],
      ['C', 'B', 'A']
    ]) {
      const lines = await folded(ids);
      expect(lines, ids.join('')).toEqual(expected);
    }
  });

  it('still parts every joint of a chain whose joints all lie in air (#2503)', async () => {
    // A third tab at y ∈ [100, 120]: joints at y = 50 and y = 90 are both
    // in air, so each guide folds its own tab, as before #2503.
    const blank = threeTabs();
    const chain = await guides(blank, [
      [20, 50],
      [50, 90],
      [90, 120]
    ]);
    expect(refusalCode(chain.derived)).toBeUndefined();
    expect(foldedLines(chain.pattern)).toEqual([
      { id: 'a', from: 20, to: 40 },
      { id: 'b', from: 60, to: 80 },
      { id: 'c', from: 100, to: 120 }
    ]);
    // In the air between the tabs, the middle guide alone has nothing to
    // fold: no joint is kept on its account.
    const stranded = await guides(twoTabs(), [
      [20, 45],
      [45, 55],
      [55, 80]
    ]);
    expect(refusalCode(stranded.derived)).toBe('sheet-metal:bend-line-outside');
    expect(stranded.derived.warnings.join('\n')).toMatch(/bend 2/);
  });

  it('names a touching bend only where both zones carry material (#2323 review)', async () => {
    // A web x ∈ [0, 30], y ∈ [0, 60]. A lower tab at y ∈ [0, 20] ends on the
    // far edge of its bend's zone; an upper tab at y ∈ [40, 60] has a guide
    // that runs down to y = 5 through air, its zone against the lower one's.
    const lower = 40;
    const upper = lower + BA90;
    const blank = polygon([
      [0, 0],
      [lower + BA90 / 2, 0],
      [lower + BA90 / 2, 20],
      [30, 20],
      [30, 40],
      [70, 40],
      [70, 60],
      [0, 60]
    ]);
    const derived = await adapter.syncDocument(
      sheet(
        blank,
        [line(upper, 5, upper, 60), line(lower, 0, lower, 20)],
        ([a, b], sketchId) => [
          bend('up', sketchId, a!),
          bend('low', sketchId, b!)
        ],
        {},
        [{ x: 5, y: 5 }]
      ).document
    );
    expect(refusalCode(derived)).toBe('sheet-metal:bend-line-outside');
    expect(derived.warnings.join('\n')).toMatch(
      /zone of bend 2 reaches the edge/
    );
  });

  it('folds one line across a window, and refuses two bends that close a loop', async () => {
    // A frame: 100 × 100 with a 60 × 60 window.
    const blank = [rectangle(0, 0, 100, 100), rectangle(20, 20, 80, 80)];
    const cells = [{ x: 5, y: 5 }];
    const across = sheet(
      blank,
      [line(60, 0, 60, 100)],
      ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
      {},
      cells
    );
    const derived = await adapter.syncDocument(across.document);
    expect(derived.warnings).toEqual([]);
    expect(derived.bodyRepresentations[across.bodyId]!.volume).toBeCloseTo(
      foldedVolume((100 * 100 - 60 * 60) * T, [
        { angleDeg: 90, width: 20 },
        { angleDeg: 90, width: 20 }
      ]),
      5
    );
    expect(faceNames(derived, across.bodyId)).toEqual(
      expect.arrayContaining([
        'sheet.bend[b1.0].inner',
        'sheet.bend[b1.1].inner',
        'sheet.face.top[b1.0]'
      ])
    );

    const loop = await adapter.syncDocument(
      sheet(
        blank,
        [line(60, 0, 60, 20), line(60, 80, 60, 100)],
        ([a, b], sketchId) => [
          bend('a', sketchId, a!),
          bend('b', sketchId, b!)
        ],
        {},
        cells
      ).document
    );
    expect(refusalCode(loop)).toBe('sheet-metal:bend-loop');
  });

  it('refuses flanges that fold through each other', async () => {
    // Spec example: a 20 mm base, two outward 135° up bends, 30 mm flanges.
    const ba = sheetMetalBendMetrics(135 * DEG, R, T, K).bendAllowance;
    const flat = 30 + ba + 20 + ba + 30;
    const first = 30 + ba / 2;
    const second = 30 + ba + 20 + ba / 2;
    const derived = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, flat, 30)],
        [line(first, 0, first, 30), line(second, 0, second, 30)],
        ([a, b], sketchId) => [
          bend('left', sketchId, a!, { angleDeg: 135 }),
          bend('right', sketchId, b!, { angleDeg: 135 })
        ],
        { fixedPoint: [flat / 2, 15] }
      ).document
    );
    expect(refusalCode(derived)).toBe('sheet-metal:folded-overlap');
    const message = derived.warnings.join('\n');
    expect(message).toMatch(/bend 1/);
    expect(message).toMatch(/bend 2/);
  });

  it('refuses a bend line that misses the sheet or lies off its plane', async () => {
    const outside = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 60, 40)],
        [line(80, 0, 80, 40)],
        ([lineId], sketchId) => [bend('b1', sketchId, lineId!)]
      ).document
    );
    expect(refusalCode(outside)).toBe('sheet-metal:bend-line-outside');

    const base = sheet([rectangle(0, 0, 60, 40)], [], () => []);
    const { document: withOther, sketchId: other } = addSketchFeature(
      createProjectDocument('Sheet', user),
      {
        name: 'Elsewhere',
        planeRef: { type: 'canonical', plane: 'XY', offset: 5 },
        objects: [line(30, 0, 30, 40)]
      }
    );
    const otherLine = findSketch(withOther, other)!.objectIds[0]!;
    const lifted = sheet(
      [rectangle(0, 0, 60, 40)],
      [],
      () => [bend('b1', other, otherLine)],
      {},
      undefined,
      withOther
    );
    const derived = await adapter.syncDocument(lifted.document);
    expect(refusalCode(derived)).toBe('sheet-metal:bend-line-not-coplanar');
    expect(base.bodyId).toBeDefined();
  });

  it('resolves expressions and the DIN 6935 K-factor', async () => {
    let base = createProjectDocument('Sheet', user);
    base = setParameter(base, { name: 't', expression: '2' });
    base = setParameter(base, { name: 'ang', expression: '90' });
    const bracket = sheet(
      [rectangle(0, 0, L_BLANK, WIDTH)],
      [line(L_LINE, 0, L_LINE, WIDTH)],
      ([lineId], sketchId) => [
        bend('b1', sketchId, lineId!, { angleDeg: 'ang', radius: 't' })
      ],
      { thickness: 't', bendRadius: 't * 2', kFactor: 't * 0.22' },
      undefined,
      base
    );
    const derived = await adapter.syncDocument(bracket.document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[bracket.bodyId]!;
    expect(body.bbox.max.x).toBeCloseTo(50, 3);

    // DIN 6935 at R = T: K = ½·0.65 = 0.325, so the zone is narrower.
    const din = lBracket(
      {},
      { kFactorMethod: 'din-6935', fixedPoint: [10, 20] }
    );
    const pattern = await adapter.sheetMetalFlatPattern(
      din.document,
      din.featureId
    );
    expect(pattern.bends[0]!.kFactor).toBeCloseTo(0.325, 12);
    expect(pattern.bends[0]!.bendAllowance).toBeCloseTo(
      (Math.PI / 2) * (R + 0.325 * T),
      12
    );
  });

  it('raises shop advisories without refusing', async () => {
    // A 6 mm flange (below 0.7 · 8T), a hole 1 mm from the zone, and a
    // radius below 6061-T6's nominal 3T.
    const metrics = sheetMetalBendMetrics(90 * DEG, R, T, K);
    const zoneLo = 60 - metrics.bendAllowance / 2;
    const derived = await adapter.syncDocument(
      sheet(
        [
          rectangle(0, 0, 60 + metrics.bendAllowance / 2 + 6, WIDTH),
          circle(zoneLo - 1 - 3, 20, 3)
        ],
        [line(60, 0, 60, WIDTH)],
        ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
        { materialPresetId: 'aluminium-6061-t6' },
        [{ x: 5, y: 5 }]
      ).document
    );
    const advisories = (derived.featureWarnings ?? []).filter(
      (warning) => warning.kind === 'advisory'
    );
    expect(derived.featureWarnings?.some((w) => w.kernelRefusal)).toBe(false);
    const text = advisories.map((warning) => warning.message).join('\n');
    expect(text).toMatch(/below the nominal minimum for Aluminium 6061-T6/);
    expect(text).toMatch(/shorter than a press brake usually holds/);
    expect(text).toMatch(/closer than 4 \(2 × thickness\)/);
  });
});

describe(
  'sheet-metal fold preview and flat pattern',
  { timeout: 240_000 },
  () => {
    it('returns the flat sheet at fraction 0 and the stored part at 1', async () => {
      const bracket = lBracket();
      const flat = await adapter.sheetMetalFoldPreview(
        bracket.document,
        bracket.featureId,
        0
      );
      expect(flat.volume).toBeCloseTo(L_BLANK * WIDTH * T, 3);
      expect(flat.boundingBox[5] - flat.boundingBox[2]).toBeCloseTo(T, 6);
      expect(flat.indices.length).toBeGreaterThan(0);

      const full = await adapter.sheetMetalFoldPreview(
        bracket.document,
        bracket.featureId,
        1
      );
      expect(full.boundingBox[3]).toBeCloseTo(50, 3);
      expect(full.boundingBox[5]).toBeCloseTo(50, 3);

      // Half way the zone keeps its flat width, so its radius opens up:
      // R' = BA / (θ/2) − K·T.
      const half = await adapter.sheetMetalFoldPreview(
        bracket.document,
        bracket.featureId,
        0.5
      );
      const opened = BA90 / (Math.PI / 4) - K * T;
      const flange = L_BLANK - (L_LINE + BA90 / 2);
      expect(half.boundingBox[5]).toBeCloseTo(
        T +
          opened * (1 - Math.cos(Math.PI / 4)) +
          flange * Math.sin(Math.PI / 4),
        3
      );
      await expect(
        adapter.sheetMetalFoldPreview(bracket.document, bracket.featureId, 1.5)
      ).rejects.toThrow(/between 0 and 1/);
    });

    it('gives the outline, the bend line and the features that changed the body', async () => {
      const bracket = lBracket();
      const pattern = await adapter.sheetMetalFlatPattern(
        bracket.document,
        bracket.featureId
      );
      expect(pattern.thickness).toBe(T);
      expect(pattern.frame).toEqual({
        origin: [0, 0, 0],
        u: [1, 0, 0],
        v: [0, 1, 0],
        normal: [0, 0, 1]
      });
      expect(pattern.loops).toHaveLength(1);
      expect(pattern.loops[0]!.outer).toBe(true);
      const corners = pattern.loops[0]!.entities.flatMap((entity) =>
        entity.kind === 'line' ? [entity.start, entity.end] : []
      );
      expect(pattern.loops[0]!.entities).toHaveLength(4);
      expect(Math.min(...corners.map(([x]) => x))).toBeCloseTo(0, 9);
      expect(Math.max(...corners.map(([x]) => x))).toBeCloseTo(L_BLANK, 9);
      expect(Math.max(...corners.map(([, y]) => y))).toBeCloseTo(WIDTH, 9);
      const metrics = sheetMetalBendMetrics(90 * DEG, R, T, K);
      expect(pattern.bends).toHaveLength(1);
      expect(pattern.bends[0]).toMatchObject({
        bendId: 'b1',
        piece: 0,
        direction: 'up',
        insideRadius: R,
        kFactor: K
      });
      const [bendLine] = pattern.bends;
      expect(bendLine!.angleDeg).toBeCloseTo(90, 9);
      expect(bendLine!.bendAllowance).toBeCloseTo(metrics.bendAllowance, 12);
      expect(bendLine!.bendDeduction).toBeCloseTo(metrics.bendDeduction, 12);
      expect(bendLine!.lineLength).toBeCloseTo(WIDTH, 9);
      expect(bendLine!.segment[0][0]).toBeCloseTo(L_LINE, 9);
      expect(bendLine!.segment[1][0]).toBeCloseTo(L_LINE, 9);
      expect(
        Math.abs(bendLine!.segment[1][1] - bendLine!.segment[0][1])
      ).toBeCloseTo(WIDTH, 9);
      expect(pattern.changedBy).toEqual([]);

      // A hole drilled in the folded part is not in the flat pattern.
      const body = (await adapter.syncDocument(bracket.document))
        .bodyRepresentations[bracket.bodyId]!;
      const top = body.topology!.faces.find(
        (face) => face.reference?.lineageName === 'sheet.face.top[fixed]'
      )!;
      const drilled = holeBody(bracket.document, {
        name: 'Hole 1',
        targetBodyId: bracket.bodyId,
        faceHash: top.hash,
        faceReference: top.reference,
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid',
        diameter: 6,
        depthMode: 'through',
        style: 'simple'
      });
      const changed = await adapter.sheetMetalFlatPattern(
        drilled.document,
        bracket.featureId
      );
      expect(changed.changedBy.map((entry) => entry.name)).toEqual(['Hole 1']);
      expect(changed.loops).toHaveLength(1);
    });

    it('reports a hem with no finite bend deduction and holes as inner loops', async () => {
      const hem = sheet(
        [rectangle(0, 0, 100, 30), circle(20, 15, 5)],
        [line(60, 0, 60, 30)],
        ([lineId], sketchId) => [
          bend('hem', sketchId, lineId!, { angleDeg: 180 })
        ],
        {},
        [{ x: 2, y: 2 }]
      );
      const pattern = await adapter.sheetMetalFlatPattern(
        hem.document,
        hem.featureId
      );
      expect(pattern.bends[0]!.bendDeduction).toBeNull();
      expect(pattern.loops.map((loop) => loop.outer)).toEqual([true, false]);
      expect(pattern.loops[1]!.entities[0]).toMatchObject({
        kind: 'circle',
        radius: 5
      });
    });
  }
);

/**
 * Regressions from the review of PR #1554 (gpt-6.1-sol): each reproduces the
 * reviewer's scenario.
 */
describe('sheet-metal review regressions', { timeout: 240_000 }, () => {
  const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };

  /**
   * A flat sheet whose 20 × 10 outline is tied by sketch relations to a
   * linked projection of a `w` × 10 × 5 box's top edge, so resizing `w`
   * re-projects the edge and re-solves the outline at rebuild. `locked`
   * pins one corner, which makes that solve unsatisfiable once `w` changes.
   */
  async function linkedSheet(locked = false) {
    const manager = new CommandManager(createProjectDocument('Linked', user));
    manager.execute(
      commandFactories.setParameter({ name: 'w', expression: '20' })
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Source',
        primitiveKind: 'box',
        dimensions: { width: 'w', height: 10, depth: 5 }
      })
    );
    const sourceId = manager.document.bodyOrder[0]!;
    const built = await adapter.syncDocument(manager.document);
    const edge = built.bodyRepresentations[sourceId]!.topology!.edges.find(
      (candidate) => {
        const points = candidate.points;
        const end = points.length - 3;
        return (
          candidate.reference &&
          candidate.curve?.type === 'LINE' &&
          points[1] === 0 &&
          points[end + 1] === 0 &&
          points[2] === 5 &&
          points[end + 2] === 5 &&
          points[0] !== points[end]
        );
      }
    );
    expect(edge, 'verified top-front source edge').toBeDefined();
    const projected = projectEdgeToSketch(
      projectableCurveFromTopology(edge!),
      frameForPlaneRef(plane, Number)
    );
    if (
      projected.status !== 'projected' ||
      projected.data.objectKind !== 'line'
    ) {
      throw new Error('Expected an exact projected source line.');
    }
    const side = (
      x1: number,
      y1: number,
      x2: number,
      y2: number
    ): SketchObjectData => ({ objectKind: 'line', x1, y1, x2, y2 });
    manager.execute(
      commandFactories.addSketch({
        name: 'Linked blank',
        planeRef: plane,
        objects: [
          {
            ...projected.data,
            x1: 0,
            y1: 0,
            x2: 20,
            y2: 0,
            construction: true,
            projection: {
              mode: 'linked',
              source: { bodyId: sourceId, edgeReference: edge!.reference! }
            }
          },
          side(0, 0, 20, 0),
          side(20, 0, 20, 10),
          side(20, 10, 0, 10),
          side(0, 10, 0, 0)
        ]
      })
    );
    const sketchId = manager.document.sketchOrder.at(-1)!;
    const [projectionId, bottom, right, top, left] = findSketch(
      manager.document,
      sketchId
    )!.objectIds as [EntityId, EntityId, EntityId, EntityId, EntityId];
    const constrain = (constraint: SketchConstraintData) =>
      manager.execute(
        commandFactories.addSketchConstraint({ sketchId, constraint })
      );
    const loop = [bottom, right, top, left];
    for (const [index, id] of loop.entries()) {
      constrain({
        constraintKind: 'coincident',
        a: { objectId: id, point: 'end' },
        b: { objectId: loop[(index + 1) % 4]!, point: 'start' }
      });
    }
    for (const point of ['start', 'end'] as const) {
      constrain({
        constraintKind: 'coincident',
        a: { objectId: bottom, point },
        b: { objectId: projectionId, point }
      });
    }
    constrain({ constraintKind: 'horizontal', objectId: top });
    constrain({ constraintKind: 'vertical', objectId: right });
    constrain({ constraintKind: 'vertical', objectId: left });
    constrain({
      constraintKind: 'distance',
      a: { objectId: right, point: 'start' },
      b: { objectId: right, point: 'end' },
      value: 10
    });
    if (locked) {
      constrain({
        constraintKind: 'lock',
        point: { objectId: bottom, point: 'end' },
        x: 20,
        y: 0
      });
    }
    manager.execute(
      commandFactories.sheetMetalBody({
        name: 'Sheet metal 1',
        sketchId,
        profiles: [{ all: true, sourceEntityIds: loop }],
        thickness: T,
        bendRadius: R,
        kFactor: K,
        bends: []
      })
    );
    const bodyId = manager.document.bodyOrder.at(-1)!;
    const featureId = listFeaturesInOrder(manager.document).at(-1)!.featureId;
    return { manager, bodyId, featureId };
  }

  function outlineWidth(
    pattern: Awaited<ReturnType<ExactKernelAdapter['sheetMetalFlatPattern']>>
  ): number {
    const xs = pattern.loops[0]!.entities.flatMap((entity) =>
      entity.kind === 'line' ? [entity.start[0], entity.end[0]] : []
    );
    return Math.max(...xs) - Math.min(...xs);
  }

  it('flat pattern and fold preview follow a re-projected linked outline (finding 1)', async () => {
    const linked = await linkedSheet();
    const before = await adapter.sheetMetalFlatPattern(
      linked.manager.document,
      linked.featureId
    );
    expect(outlineWidth(before)).toBeCloseTo(20, 8);
    linked.manager.execute(
      commandFactories.setParameter({ name: 'w', expression: '32' })
    );
    const resized = linked.manager.document;
    const derived = await adapter.syncDocument(resized);
    // The build re-projects the source edge and re-solves the outline.
    expect(derived.bodyRepresentations[linked.bodyId]!.volume).toBeCloseTo(
      32 * 10 * T,
      6
    );
    const pattern = await adapter.sheetMetalFlatPattern(
      resized,
      linked.featureId
    );
    expect(outlineWidth(pattern)).toBeCloseTo(32, 8);
    const preview = await adapter.sheetMetalFoldPreview(
      resized,
      linked.featureId,
      0
    );
    expect(preview.boundingBox[3] - preview.boundingBox[0]).toBeCloseTo(32, 8);
    expect(preview.volume).toBeCloseTo(32 * 10 * T, 3);
  });

  it('refuses to build or export from a blank whose linked sketch failed to solve (finding 3)', async () => {
    const linked = await linkedSheet(true);
    expect(
      (await adapter.syncDocument(linked.manager.document)).bodyRepresentations[
        linked.bodyId
      ]!.volume
    ).toBeCloseTo(20 * 10 * T, 6);
    linked.manager.execute(
      commandFactories.setParameter({ name: 'w', expression: '32' })
    );
    const resized = linked.manager.document;
    const derived = await adapter.syncDocument(resized);
    // The sketch fails, and the sheet-metal feature refuses with it instead
    // of building the stale 20 × 10 outline.
    expect(derived.featureWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          featureName: 'Linked blank',
          kind: 'build-failed'
        }),
        expect.objectContaining({
          featureName: 'Sheet metal 1',
          kind: 'build-failed',
          message: expect.stringMatching(/linked projections/) as string
        })
      ])
    );
    expect(derived.bodyRepresentations[linked.bodyId]).toBeUndefined();
    await expect(
      adapter.sheetMetalFlatPattern(resized, linked.featureId)
    ).rejects.toThrow(/linked projections/);
    await expect(
      adapter.sheetMetalFoldPreview(resized, linked.featureId, 0)
    ).rejects.toThrow(/linked projections/);
  });

  it('refuses a bend whose line is in a sketch that failed to solve (finding 3)', () => {
    const base = sheet(
      [rectangle(0, 0, 100, 40)],
      [line(60, 0, 60, 40)],
      ([lineId], sketchId) => [bend('b1', sketchId, lineId!)]
    );
    const data = listFeaturesInOrder(base.document).at(-1)!.data;
    const other = 'sketch_other_bend_line' as SketchId;
    const moved = {
      ...data,
      bends: [bend('b1', other, base.objectIds[1]!)]
    } as FeatureData;
    for (const failed of [base.sketchId, other]) {
      expect(() =>
        assertFeatureSketchProjectionsValid(
          { sketchProjectionFailures: new Map([[failed, 'unsatisfied']]) },
          moved
        )
      ).toThrow(/linked projections/);
    }
    expect(() => assertFeatureSketchProjectionsValid({}, moved)).not.toThrow();
  });

  /** The 40 × 60 plate with a 30 × 20 tab, bend at x = 39 across the tab. */
  function tab(overrides: Partial<SheetMetalInput>): Sheet {
    const outline: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 20],
      [70, 20],
      [70, 40],
      [40, 40],
      [40, 60],
      [0, 60]
    ];
    return sheet(
      outline.map(([x, y], index): SketchObjectData => {
        const [nextX, nextY] = outline[(index + 1) % outline.length]!;
        return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
      }),
      [line(39, 20, 39, 40)],
      ([lineId], sketchId) => [bend('tab', sketchId, lineId!)],
      overrides
    );
  }

  it("exempts only a bend's own relief ends from its hole clearance (re-check)", async () => {
    // Bend 1 folds the plate at x = 30; bend 2 folds the tab at x = 39 with
    // obround reliefs whose rounded ends sit about 2.5 from bend 1's zone,
    // inside the 4 (2 × T) clearance. Bend 2's own relief ends stay exempt.
    const outline: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 20],
      [70, 20],
      [70, 40],
      [40, 40],
      [40, 60],
      [0, 60]
    ];
    const twoBends = sheet(
      outline.map(([x, y], index): SketchObjectData => {
        const [nextX, nextY] = outline[(index + 1) % outline.length]!;
        return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
      }),
      [line(30, 0, 30, 60), line(39, 20, 39, 40)],
      ([plateLine, tabLine], sketchId) => [
        bend('plate', sketchId, plateLine!, { direction: 'down' }),
        bend('tab', sketchId, tabLine!, { relief: { shape: 'obround' } })
      ],
      { fixedPoint: [10, 30] }
    );
    const derived = await adapter.syncDocument(twoBends.document);
    const advisories = (derived.featureWarnings ?? [])
      .filter((warning) => warning.kind === 'advisory')
      .map((warning) => warning.message);
    const near = advisories.filter((message) => /closer than/.test(message));
    expect(near).toHaveLength(1);
    expect(near[0]).toMatch(/zone of bend 1\b/);
  });

  it('cuts obround reliefs as rounded slots, never as rectangular ones (finding 2)', async () => {
    const obround = tab({ relief: { shape: 'obround' } });
    const derived = await adapter.syncDocument(obround.document);
    expect(derived.warnings).toEqual([]);
    const zoneLo = 39 - BA90 / 2;
    // Width T = 2 and extension T = 2: the straight part runs from 1 behind
    // the zone to the plate's edge, closed by a semicircle of radius 1.
    const slot =
      T * (40 - (zoneLo - (T - T / 2))) + (Math.PI * (T / 2) ** 2) / 2;
    const rounded = foldedVolume((40 * 60 + 30 * 20 - 2 * slot) * T, [
      { angleDeg: 90, width: 20 }
    ]);
    const body = derived.bodyRepresentations[obround.bodyId]!;
    expect(body.volume).toBeCloseTo(rounded, 5);
    const rectangular = await adapter.syncDocument(
      tab({ relief: { shape: 'rectangular' } }).document
    );
    const square = T * (40 - (zoneLo - T));
    expect(
      rectangular.bodyRepresentations[
        Object.keys(rectangular.bodyRepresentations)[0] as BodyId
      ]!.volume
    ).toBeCloseTo(
      foldedVolume((40 * 60 + 30 * 20 - 2 * square) * T, [
        { angleDeg: 90, width: 20 }
      ]),
      5
    );
    expect(Math.abs(square - slot)).toBeGreaterThan(0.1);
    expect(faceNames(derived, obround.bodyId)).toEqual(
      expect.arrayContaining([
        'sheet.face.edge[fixed].relief[tab].start.round',
        'sheet.face.edge[fixed].relief[tab].end.round'
      ])
    );
  });

  it('decides relief against small material exactly, not by sampling (finding 4)', async () => {
    // A 1 × 0.1 protrusion on the edge beside the bend line's first end,
    // inside the default rectangular relief's footprint.
    const outline: [number, number][] = [
      [0, 0],
      [56, 0],
      [56, -0.1],
      [57, -0.1],
      [57, 0],
      [100, 0],
      [100, 40],
      [0, 40]
    ];
    const build = (relief: SheetMetalInput['relief']) =>
      sheet(
        outline.map(([x, y], index): SketchObjectData => {
          const [nextX, nextY] = outline[(index + 1) % outline.length]!;
          return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
        }),
        [line(60, 0, 60, 40)],
        ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
        { relief }
      );
    const none = build({ shape: 'none' });
    const kept = await adapter.syncDocument(none.document);
    expect(kept.warnings).toEqual([]);
    const withProtrusion = foldedVolume((100 * 40 + 0.1) * T, [
      { angleDeg: 90, width: 40 }
    ]);
    expect(kept.bodyRepresentations[none.bodyId]!.volume).toBeCloseTo(
      withProtrusion,
      5
    );
    const relieved = build({ shape: 'rectangular' });
    const derived = await adapter.syncDocument(relieved.document);
    // The slot covers the protrusion, so the relief removes it: the result
    // is never the unrelieved body.
    expect(derived.warnings).toEqual([]);
    expect(derived.bodyRepresentations[relieved.bodyId]!.volume).toBeCloseTo(
      withProtrusion - 0.1 * T,
      5
    );
  });

  it('accepts a fixed point inside the fixed region but within the centred zone (finding 5)', async () => {
    const derived = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 100, 40)],
        [line(60, 0, 60, 40)],
        ([lineId], sketchId) => [
          bend('b1', sketchId, lineId!, { position: 'moving-side' })
        ],
        { fixedPoint: [59, 20] }
      ).document
    );
    expect(derived.warnings).toEqual([]);
    const body = Object.values(derived.bodyRepresentations)[0]!;
    // The zone starts on the line and the flange stands R + T beyond it.
    expect(body.bbox.min.x).toBeCloseTo(0, 6);
    expect(body.bbox.max.x).toBeCloseTo(60 + R + T, 6);
    // Mirrored: a point just right of the line keeps the right side fixed.
    const mirrored = await adapter.syncDocument(
      sheet(
        [rectangle(0, 0, 100, 40)],
        [line(60, 0, 60, 40)],
        ([lineId], sketchId) => [
          bend('b1', sketchId, lineId!, { position: 'moving-side' })
        ],
        { fixedPoint: [61, 20] }
      ).document
    );
    expect(mirrored.warnings).toEqual([]);
    const other = Object.values(mirrored.bodyRepresentations)[0]!;
    expect(other.bbox.max.x).toBeCloseTo(100, 6);
    expect(other.bbox.min.x).toBeCloseTo(60 - R - T, 6);
  });
});

describe(
  'sheet metal in every stored unit (#2416)',
  { timeout: 240_000 },
  () => {
    const MM_PER_UNIT = { mm: 1, cm: 10, inch: 25.4, m: 1000 } as const;
    type Units = keyof typeof MM_PER_UNIT;

    /**
     * `build` at its physical millimetre size in a `units` document: every
     * length it is given is in millimetres and stored in `units`.
     */
    function inUnits(
      units: Units,
      build: (mm: (length: number) => number, base: ProjectDocument) => Sheet
    ): Sheet {
      const per = MM_PER_UNIT[units];
      return build(
        (length) => length / per,
        createProjectDocument('Sheet', user, units)
      );
    }

    const lBracket = (units: Units) =>
      inUnits(units, (mm, base) =>
        sheet(
          [rectangle(0, 0, mm(L_BLANK), mm(WIDTH))],
          [line(mm(L_LINE), 0, mm(L_LINE), mm(WIDTH))],
          ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
          { thickness: mm(T), bendRadius: mm(R) },
          undefined,
          base
        )
      );

    const L_VOLUME = foldedVolume(L_BLANK * WIDTH * T, [
      { angleDeg: 90, width: WIDTH }
    ]);

    it.each(['mm', 'cm', 'inch', 'm'] as const)(
      'builds a tenth-size L bracket a kilometre from the origin in %s',
      async (units) => {
        // Volumes are read at millimetre size near the origin: scaled about
        // the sketch origin, this 0.2 mm sheet sat at 1e6 and lost the
        // digits the 1e-7 check needs.
        const x0 = 1e6;
        const part = inUnits(units, (mm, base) =>
          sheet(
            [rectangle(mm(x0), 0, mm(x0 + L_BLANK / 10), mm(WIDTH / 10))],
            [
              line(
                mm(x0 + L_LINE / 10),
                0,
                mm(x0 + L_LINE / 10),
                mm(WIDTH / 10)
              )
            ],
            ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
            { thickness: mm(T / 10), bendRadius: mm(R / 10) },
            undefined,
            base
          )
        );
        const derived = await adapter.syncDocument(part.document);
        expect(refusalCode(derived)).toBeUndefined();
        expect(derived.bodyRepresentations[part.bodyId]).toBeDefined();
      }
    );

    it.each(['mm', 'cm', 'inch', 'm'] as const)(
      'builds the L bracket stored in %s with its physical volume',
      async (units) => {
        const part = lBracket(units);
        const derived = await adapter.syncDocument(part.document);
        expect(refusalCode(derived)).toBeUndefined();
        expect(derived.warnings).toEqual([]);
        const volume =
          derived.bodyRepresentations[part.bodyId]!.volume *
          MM_PER_UNIT[units] ** 3;
        expect(Math.abs(volume - L_VOLUME) / L_VOLUME).toBeLessThan(1e-7);
      }
    );

    /**
     * The spec's two outward 135° bends from a 20 mm base, with flanges whose
     * inner tip corners fold `cross` mm past the part's middle (negative stops
     * short of it). The inside faces turn about axes at x = ±(10 + R) and
     * leave the arc at 45°, so a flange of flat length `f` reaches
     * 10 + (R - f)·cos 45° from the middle; crossing by e shares a square of
     * diagonal 2e across the 30 mm width, 2e²·30 mm³.
     */
    const folding = (units: Units, cross: number) =>
      inUnits(units, (mm, base) => {
        const ba = sheetMetalBendMetrics(135 * DEG, R, T, K).bendAllowance;
        const flange = R + (10 + cross) / Math.cos(45 * DEG);
        const flat = flange + ba + 20 + ba + flange;
        const first = flange + ba / 2;
        const second = flange + ba + 20 + ba / 2;
        return sheet(
          [rectangle(0, 0, mm(flat), mm(30))],
          [
            line(mm(first), 0, mm(first), mm(30)),
            line(mm(second), 0, mm(second), mm(30))
          ],
          ([a, b], sketchId) => [
            bend('left', sketchId, a!, { angleDeg: 135 }),
            bend('right', sketchId, b!, { angleDeg: 135 })
          ],
          {
            thickness: mm(T),
            bendRadius: mm(R),
            fixedPoint: [mm(flat / 2), mm(15)]
          },
          undefined,
          base
        );
      });

    it.each(['mm', 'm'] as const)(
      'still refuses flanges that fold through each other in %s',
      async (units) => {
        const deep = await adapter.syncDocument(folding(units, 10).document);
        expect(refusalCode(deep)).toBe('sheet-metal:folded-overlap');
        // 0.004 mm past the middle shares 0.00096 mm³, about 1e-6 of a
        // 970 mm³ flange: ten times the check's 1e-7, and still refused.
        const grazing = await adapter.syncDocument(
          folding(units, 0.004).document
        );
        expect(refusalCode(grazing)).toBe('sheet-metal:folded-overlap');
      }
    );

    it.each(['mm', 'm'] as const)(
      'builds flanges that stop 0.02 mm short of each other in %s',
      async (units) => {
        const clear = folding(units, -0.02);
        const derived = await adapter.syncDocument(clear.document);
        expect(refusalCode(derived)).toBeUndefined();
        expect(derived.bodyRepresentations[clear.bodyId]).toBeDefined();
      }
    );
  }
);

/**
 * #2137, #2138: when the kernel's region boolean declines a split, its
 * fallback sewed each region back from copies of its faces, and sewing
 * rebuilds only straight-edged faces with no holes. A relief cap or a hole
 * anywhere on a region then refused the whole part.
 */
describe(
  'bend-zone splitting keeps circle edges and holes (#2137, #2138)',
  { timeout: 240_000 },
  () => {
    const BA = BA90;
    const segments = (pattern: SheetMetalFlatPattern) =>
      pattern.bends.map((entry) => [entry.bendId, entry.lineLength]);
    const arcs = (pattern: SheetMetalFlatPattern) =>
      pattern.loops.flatMap((loop) =>
        loop.entities.flatMap((entity) =>
          entity.kind === 'arc' || entity.kind === 'circle' ? [entity] : []
        )
      );

    // A 40 × 60 plate with a 30 × 20 tab at y ∈ [20, 40]: a down bend across
    // the plate at x = 24 and an up bend across the tab at x = 39, held at
    // (10, 30). The tab's bend has a 3 mm obround relief.
    const outline: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 20],
      [70, 20],
      [70, 40],
      [40, 40],
      [40, 60],
      [0, 60]
    ];
    const plateWithTab = (extension: number) =>
      sheet(
        outline.map(([x, y], index): SketchObjectData => {
          const [nextX, nextY] = outline[(index + 1) % outline.length]!;
          return { objectKind: 'line', x1: x, y1: y, x2: nextX, y2: nextY };
        }),
        [line(24, 0, 24, 60), line(39, 20, 39, 40)],
        ([plate, tab], sketchId) => [
          bend('b1', sketchId, plate!, { direction: 'down' }),
          bend('b2', sketchId, tab!, {
            relief: { shape: 'obround', width: 3, extension }
          })
        ],
        { fixedPoint: [10, 30] },
        [{ x: 5, y: 5 }]
      );

    it('builds an obround relief shorter than half its width (#2137)', async () => {
      // 0 and 1.5 failed; 2 and 2.5 are the controls that always built.
      for (const extension of [0, 1.5, 2, 2.5]) {
        const part = plateWithTab(extension);
        const derived = await adapter.syncDocument(part.document);
        expect(derived.warnings, `extension ${extension}`).toEqual([]);
        // The straight part runs from max(e − w/2, 0) behind the zone to the
        // plate's edge at x = 40, closed by a semicircle of radius w/2 on
        // the fixed side: below w/2 the semicircle is centred on the zone's
        // fixed edge.
        const back = 39 - BA / 2 - Math.max(extension - 1.5, 0);
        const slot = 3 * (40 - back) + (Math.PI * 1.5 ** 2) / 2;
        expect(
          derived.bodyRepresentations[part.bodyId]!.volume,
          `extension ${extension}`
        ).toBeCloseTo(
          foldedVolume((40 * 60 + 30 * 20 - 2 * slot) * T, [
            { angleDeg: 90, width: 60 },
            { angleDeg: 90, width: 20 }
          ]),
          5
        );
        expect(faceNames(derived, part.bodyId)).toEqual(
          expect.arrayContaining([
            'sheet.face.edge[b1].relief[b2].start.round',
            'sheet.face.edge[b1].relief[b2].end.round'
          ])
        );

        const pattern = await adapter.sheetMetalFlatPattern(
          part.document,
          part.featureId
        );
        expect(segments(pattern)).toEqual([
          ['b1', expect.closeTo(60, 9)],
          ['b2', expect.closeTo(20, 9)]
        ]);
        // Each cap is a semicircle on the fixed side (the outline writes it
        // as two quarter arcs, as it always has for these reliefs).
        const caps = arcs(pattern);
        for (const y of [18.5, 41.5]) {
          const cap = caps.filter((arc) => Math.abs(arc.center[1] - y) < 1);
          let sweep = 0;
          for (const arc of cap) {
            if (arc.kind !== 'arc') throw new Error('a cap is not an arc');
            expect(arc.radius).toBeCloseTo(1.5, 9);
            expect(arc.center[0]).toBeCloseTo(back, 9);
            expect(arc.center[1]).toBeCloseTo(y, 9);
            const span =
              (((arc.endAngleDeg - arc.startAngleDeg) % 360) + 360) % 360;
            const middle = (arc.startAngleDeg + span / 2) * DEG;
            expect(Math.cos(middle)).toBeLessThan(0);
            sweep += span;
          }
          expect(sweep).toBeCloseTo(180, 9);
        }
        // No other curve: the outline is otherwise straight.
        expect(
          caps.every((arc) =>
            [18.5, 41.5].some((y) => Math.abs(arc.center[1] - y) < 1)
          )
        ).toBe(true);
      }
    });

    it('keeps a hole away from a bend that a window interrupts (#2138)', async () => {
      // 120 × 100 with a window x ∈ [28, 88], y ∈ [22, 65]; one bend at
      // x = 60 across it. The Ø8 hole at (18, 75) failed; without it is the
      // control that always built.
      for (const hole of [true, false]) {
        const part = sheet(
          [
            rectangle(0, 0, 120, 100),
            rectangle(28, 22, 88, 65),
            ...(hole ? [circle(18, 75, 4)] : [])
          ],
          [line(60, 0, 60, 100)],
          ([lineId], sketchId) => [bend('b1', sketchId, lineId!)],
          {},
          [{ x: 5, y: 5 }]
        );
        const derived = await adapter.syncDocument(part.document);
        expect(derived.warnings, `hole ${hole}`).toEqual([]);
        const holeArea = hole ? Math.PI * 16 : 0;
        expect(
          derived.bodyRepresentations[part.bodyId]!.volume,
          `hole ${hole}`
        ).toBeCloseTo(
          foldedVolume((120 * 100 - 60 * 43 - holeArea) * T, [
            { angleDeg: 90, width: 22 },
            { angleDeg: 90, width: 35 }
          ]),
          5
        );
        const names = faceNames(derived, part.bodyId);
        expect(names).not.toContain('(unnamed)');
        if (hole) {
          expect(
            names.filter((name) =>
              name.endsWith(`.${part.objectIds[2]}.circle`)
            )
          ).toHaveLength(1);
        }

        const pattern = await adapter.sheetMetalFlatPattern(
          part.document,
          part.featureId
        );
        expect(segments(pattern)).toEqual([
          ['b1', expect.closeTo(22, 9)],
          ['b1', expect.closeTo(35, 9)]
        ]);
        expect(pattern.loops.map((loop) => loop.outer)).toEqual(
          hole ? [true, false, false] : [true, false]
        );
        const circles = arcs(pattern);
        expect(circles).toHaveLength(hole ? 1 : 0);
        if (hole) {
          expect(circles[0]).toMatchObject({ kind: 'circle' });
          expect(circles[0]!.radius).toBeCloseTo(4, 9);
          expect(circles[0]!.center[0]).toBeCloseTo(18, 9);
          expect(circles[0]!.center[1]).toBeCloseTo(75, 9);
        }
      }
    });
  }
);
