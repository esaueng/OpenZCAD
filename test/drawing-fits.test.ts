import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  assertStorableDocument,
  booleanBodies,
  createProjectDocument,
  holeBody,
  holeCallout,
  normalizeDocument,
  threadBody,
  transformBody,
  type HoleInput
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  drawingSetError,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  annotationThreadSystem,
  brokenAnnotationAdvice,
  composeSheetAnnotations,
  drawingNumberFormat,
  generalToleranceTable,
  holeCalloutLookup,
  resolveDrawingAnnotation,
  resolveSheetAnnotations,
  threadClassOptions
} from '../apps/web/src/lib/drawing/annotations';
import { composeSheetPage } from '../apps/web/src/lib/drawing/sheetPage';
import {
  sheetPageToDxf,
  sheetPageToPdf,
  sheetPageToSvg
} from '../apps/web/src/lib/drawing/sheetExport';
import {
  draftAnnotation,
  startAnnotationTool
} from '../apps/web/src/lib/drawing/annotationPicking';
import {
  fitDeviations,
  formatArcMinutes
} from '../apps/web/src/lib/drawing/isoTolerances';
import { auditDrawingDimensions } from '../apps/web/src/lib/drawing/dimensionAudit';
import { planAutoDimensions } from '../apps/web/src/lib/drawing/autoDimension';
import { drawnViews } from './helpers/drawing-auto-dimension-harness';
import {
  createCadDocumentDigest,
  parseCadPatchProposal
} from '@openzcad/ai-contracts';
import { drawingProposalProblems } from '../apps/web/src/lib/drawing/assistantContext';
import { preflightDrawingPatch } from '../apps/web/src/lib/drawing/assistantPreflight';
import { drawingAssistantSource } from '../apps/web/src/lib/drawing/assistantSource';

/**
 * D07 slice B (schema v105): ISO 286 fit classes and ISO 965 / UN thread
 * classes on diameters, and the general-tolerance block (ISO 2768-1, or
 * stated per decimal place).
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_fit' as DrawingSheetId;
const topId = 'dvw_top' as DrawingViewId;
const id = (name: string) => `dann_${name}` as DrawingAnnotationId;
const at = { x: 0, y: 0 };
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

const topView = (bodyId: BodyId) => ({
  viewId: topId,
  orientation: 'top' as const,
  bodyIds: [bodyId],
  centerMm: { x: 120, y: 150 },
  hiddenLines: false
});

function sheetOf(
  bodyId: BodyId,
  annotations: DrawingAnnotation[],
  format?: DrawingSheet['format']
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
    annotations,
    ...(format ? { format } : {})
  };
}

/** A Ø`diameter` pin's top rim, seen face-on from above. */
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
  const bodyId = last(document);
  const rim = bodies[bodyId]!.topology!.edges.find(
    (edge) => edge.curve?.circle && edge.curve.circle.center.z > 6
  )!;
  return {
    document,
    bodies,
    bodyId,
    edge: {
      bodyId,
      hash: rim.hash,
      ...(rim.reference ? { reference: rim.reference } : {})
    }
  };
}

function diameter(
  edge: Awaited<ReturnType<typeof pin>>['edge'],
  extra: Partial<Record<string, unknown>> = {}
): DrawingAnnotation {
  return {
    annotationId: id('d'),
    kind: 'diameter',
    viewId: topId,
    edge,
    placementMm: { x: 20, y: 20 },
    ...extra
  };
}

describe('D07 fits and general tolerances (schema v105)', () => {
  it('reads ISO 286-1 limits for the classes it states', () => {
    // [fit, nominal mm, upper, lower], against ISO 286-2's tables.
    const cases: [string, number, number, number][] = [
      ['H7', 10, 0.015, 0],
      ['g6', 10, -0.005, -0.014],
      ['h6', 10, 0, -0.009],
      ['H7', 25, 0.021, 0],
      ['k6', 25, 0.015, 0.002],
      ['m6', 25, 0.021, 0.008],
      ['n6', 25, 0.028, 0.015],
      ['p6', 25, 0.035, 0.022],
      ['f7', 50, -0.025, -0.05],
      ['F7', 15, 0.034, 0.016],
      ['G7', 25, 0.028, 0.007],
      // ±IT/2 exactly: IT7 at 18–30 mm is 21 µm, and JS7 at 6–10 mm 15.
      ['js7', 25, 0.0105, -0.0105],
      ['JS7', 10, 0.0075, -0.0075],
      ['JS6', 20, 0.0065, -0.0065],
      // k is 0 below IT4 and above IT7.
      ['k8', 25, 0.033, 0],
      // Range edges: 3 is in "up to 3", 500 in the last range.
      ['H7', 3, 0.01, 0],
      ['H7', 3.0001, 0.012, 0],
      ['H11', 500, 0.4, 0],
      ['h9', 120, 0, -0.087]
    ];
    for (const [fit, size, upper, lower] of cases) {
      const found = fitDeviations(fit, size)!;
      expect([fit, size, found.upper]).toEqual([fit, size, upper]);
      expect([fit, size, found.lower]).toEqual([fit, size, lower]);
    }
    expect(fitDeviations('H7', 500.5)).toBeNull();
    expect(fitDeviations('H7', 0)).toBeNull();
    expect(formatArcMinutes(90)).toBe("1°30'");
    expect(formatArcMinutes(30)).toBe("0°30'");
    expect(formatArcMinutes(120)).toBe('2°');
  });

  it('claims v105 and validates fits, thread classes and blocks by name', async () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(105);
    const { bodyId, edge } = await pin(5);
    const check = (annotations: unknown[]) =>
      drawingSetError({
        sheets: [sheetOf(bodyId, annotations as DrawingAnnotation[])]
      });
    const block = {
      annotationId: id('g'),
      kind: 'general-tolerance',
      scheme: 'iso-2768',
      linearClass: 'm',
      geometricClass: 'K',
      placementMm: at
    };
    const stated = {
      annotationId: id('s'),
      kind: 'general-tolerance',
      scheme: 'decimal',
      places: [
        { decimals: 1, amount: 0.1 },
        { decimals: 2, amount: 0.05 }
      ],
      angle: 0.5,
      placementMm: at
    };
    expect(
      check([
        diameter(edge, { fit: 'H7' }),
        { ...diameter(edge, { threadClass: '6H' }), annotationId: id('t') },
        block,
        stated
      ])
    ).toBeNull();
    const bad: [unknown[], RegExp][] = [
      [[diameter(edge, { fit: 'K7' })], /ISO 286 hole F, G, H or JS/],
      [[diameter(edge, { fit: 'H12' })], /grade 5 to 11/],
      [
        [diameter(edge, { fit: 'H7', tolerance: { kind: 'basic' } })],
        /both a fit and a tolerance/
      ],
      [[diameter(edge, { fit: 'H7', reference: true })], /takes no fit/],
      [
        [diameter(edge, { fit: 'H7', threadClass: '6H' })],
        /both a fit and a thread class/
      ],
      [[diameter(edge, { threadClass: '6g' })], /ISO 965 internal/],
      [
        [{ ...diameter(edge, { fit: 'H7' }), kind: 'radius' }],
        /only a diameter/
      ],
      [[{ ...block, viewId: topId }], /has no viewId/],
      [[{ ...block, linearClass: 'x' }], /other than f, m, c or v/],
      [[{ ...block, geometricClass: 'M' }], /other than H, K or L/],
      [[{ ...block, scheme: 'ansi' }], /unknown scheme/],
      [[{ ...stated, places: [] }], /one to four/],
      [
        [
          {
            ...stated,
            places: [
              { decimals: 1, amount: 0.1 },
              { decimals: 1, amount: 0.2 }
            ]
          }
        ],
        /1 decimal places twice/
      ],
      [[{ ...stated, places: [{ decimals: 1, amount: -1 }] }], /positive/],
      [[{ ...stated, angle: 90 }], /under 90°/]
    ];
    for (const [annotations, message] of bad)
      expect(check(annotations)).toMatch(message);
  });

  it('prints a fit with its limits for the size the model has now', async () => {
    const small = await pin(4);
    const view = topView(small.bodyId);
    const fitted = resolveDrawingAnnotation(
      diameter(small.edge, { fit: 'H7' }),
      view,
      small.bodies,
      'mm'
    );
    // Ø8 is in 6–10 mm: IT7 = 15 µm.
    expect(fitted.ok && fitted.resolved.label).toBe('Ø8 H7 +0.015/0');
    const shaft = resolveDrawingAnnotation(
      diameter(small.edge, { fit: 'g6' }),
      view,
      small.bodies,
      'mm'
    );
    expect(shaft.ok && shaft.resolved.label).toBe('Ø8 g6 -0.005/-0.014');
    // A bigger pin reads its own range's limits from the same class.
    const big = await pin(12.5);
    const bigger = resolveDrawingAnnotation(
      diameter(big.edge, { fit: 'g6' }),
      topView(big.bodyId),
      big.bodies,
      'mm'
    );
    expect(bigger.ok && bigger.resolved.label).toBe('Ø25 g6 -0.007/-0.020');
    // Printed in inches, the limits convert; a comma sheet writes commas.
    const inches = resolveDrawingAnnotation(
      diameter(small.edge, { fit: 'H7' }),
      view,
      small.bodies,
      'mm',
      undefined,
      drawingNumberFormat({ units: 'inch' }, 'mm')
    );
    expect(inches.ok && inches.resolved.label).toBe('Ø0.315 H7 +0.000591/0');
    const comma = resolveDrawingAnnotation(
      diameter(small.edge, { fit: 'H7' }),
      view,
      small.bodies,
      'mm',
      undefined,
      drawingNumberFormat({ decimalSeparator: 'comma' }, 'mm')
    );
    expect(comma.ok && comma.resolved.label).toBe('Ø8 H7 +0,015/0');
    // Over 500 mm the tables state nothing: broken by name.
    const huge = await pin(260);
    const out = resolveDrawingAnnotation(
      diameter(huge.edge, { fit: 'H7' }),
      topView(huge.bodyId),
      huge.bodies,
      'mm'
    );
    expect(!out.ok && out.reason).toBe('fit-out-of-range');
  });

  it('classes a tapped hole’s thread, and breaks on a plain or mismatched bore', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 40, depth: 10 }
      }
    );
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const face = body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            body.bbox.max.z
        ) < 1e-6
    )!;
    const tap: HoleInput['standard'] = {
      system: 'iso',
      size: 'M6',
      kind: 'tap-drill'
    };
    const drill = (extra: Partial<HoleInput>) =>
      holeBody(document, {
        name: 'Hole',
        targetBodyId: last(document),
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'simple',
        diameter: 5,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid',
        standard: tap,
        ...extra
      }).document;
    const read = async (
      holed: ProjectDocument,
      extra: Record<string, unknown>
    ) => {
      const bodies = (await adapter.syncDocument(holed)).bodyRepresentations;
      const bodyId = last(holed);
      const rim = bodies[bodyId]!.topology!.edges.find(
        (edge) =>
          edge.curve?.circle &&
          Math.abs(edge.curve.circle.radius - 2.5) < 1e-6 &&
          Math.abs(edge.curve.circle.center.z - 10) < 1e-6
      )!;
      return resolveDrawingAnnotation(
        diameter(
          {
            bodyId,
            hash: rim.hash,
            ...(rim.reference ? { reference: rim.reference } : {})
          },
          extra
        ),
        topView(bodyId),
        bodies,
        'mm',
        (featureId: FeatureId) => holeCallout(holed, featureId)
      );
    };
    const tapped = drill({ tapped: { cosmetic: true } });
    const classed = await read(tapped, { threadClass: '6H' });
    expect(classed.ok && classed.resolved.label).toBe('M6×1-6H THRU');
    const inch = await read(tapped, { threadClass: '2B' });
    expect(!inch.ok && inch.reason).toBe('thread-class-mismatch');
    // A tap drill with no thread has none to class.
    const plain = await read(drill({}), { threadClass: '6H' });
    expect(!plain.ok && plain.reason).toBe('not-threaded');
    // A fit on the bore states the bore, not the callout.
    const reamed = await read(drill({}), { fit: 'H7' });
    expect(reamed.ok && reamed.resolved.label).toBe('Ø5 H7 +0.012/0');
  }, 180_000);

  it('checks a classed tapped bore as covering what the unclassed one does (#2169)', async () => {
    // The issue's 54 × 36 × 8 plate, a cosmetic tapped hole through it.
    const document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 54, height: 36, depth: 8 }
      }
    );
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const face = body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            body.bbox.max.z
        ) < 1e-6
    )!;
    const tapped = async (standard: HoleInput['standard'], size: number) => {
      const holed = holeBody(document, {
        name: 'Hole',
        targetBodyId: last(document),
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'simple',
        diameter: size,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid',
        standard,
        tapped: { cosmetic: true }
      }).document;
      const bodies = (await adapter.syncDocument(holed)).bodyRepresentations;
      const bodyId = last(holed);
      const rim = bodies[bodyId]!.topology!.edges.find(
        (edge) =>
          edge.curve?.circle &&
          Math.abs(edge.curve.circle.radius - size / 2) < 1e-6 &&
          Math.abs(edge.curve.circle.center.z - 8) < 1e-6
      )!;
      const edge = {
        bodyId,
        hash: rim.hash,
        ...(rim.reference ? { reference: rim.reference } : {})
      };
      const holes = (featureId: FeatureId) => holeCallout(holed, featureId);
      const audit = (extra: Record<string, unknown>) => {
        const sheet = sheetOf(bodyId, [diameter(edge, extra)]);
        return {
          label: resolveSheetAnnotations(sheet, bodies, 'mm', holes).get(
            id('d')
          ),
          audit: auditDrawingDimensions(sheet, bodies, 'mm', undefined, holes),
          plan: planAutoDimensions(
            sheet,
            drawnViews(sheet, bodies),
            bodies,
            'mm',
            undefined,
            holes
          ).annotations.filter((annotation) => annotation.kind === 'diameter')
        };
      };
      return audit;
    };
    const coverage = (
      read: ReturnType<Awaited<ReturnType<typeof tapped>>>
    ) => ({
      stated: read.audit.stated,
      required: read.audit.required,
      missing: read.audit.missing.map((entry) => entry.message),
      unchecked: read.audit.unchecked
    });

    // 1/4-20 UNC tap drill: Ø0.201 in (5.11 mm), as in the issue.
    const inch = await tapped(
      { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      0.201 * 25.4
    );
    const none = inch({});
    expect(none.label?.ok && none.label.resolved.label).toBe('1/4-20 UNC THRU');
    expect(none.audit.stated).toBe(1);
    expect(none.audit.unchecked).toEqual([]);
    expect(none.audit.missing.map((entry) => entry.message).join()).not.toMatch(
      /Ø5\.11 diameter/
    );
    expect(none.plan).toEqual([]);
    const classed = inch({ threadClass: '2B' });
    expect(classed.label?.ok && classed.label.resolved.label).toBe(
      '1/4-20 UNC-2B THRU'
    );
    expect(coverage(classed)).toEqual(coverage(none));
    // Auto-dimension sees the bore stated too: no second callout for it.
    expect(classed.plan).toEqual([]);

    // A metric class covers its bore alike.
    const metric = await tapped(
      { system: 'iso', size: 'M6', kind: 'tap-drill' },
      5
    );
    const plain = metric({});
    const six = metric({ threadClass: '6H' });
    expect(six.label?.ok && six.label.resolved.label).toBe('M6×1-6H THRU');
    expect(plain.audit.stated).toBe(1);
    expect(coverage(six)).toEqual(coverage(plain));

    // A class of the other system still measures nothing, as today.
    const mismatched = metric({ threadClass: '2B' });
    expect(mismatched.label?.ok).toBe(false);
    expect(mismatched.audit.stated).toBe(0);
    expect(mismatched.audit.unchecked).toEqual([
      {
        annotationId: id('d'),
        message: 'It does not measure anything in the current model.'
      }
    ]);
  }, 180_000);

  it('has the assistant read a tapped bore’s callout as Dimension Check does (#3201)', async () => {
    // The issue's plate, a cosmetic 1/4-20 UNC tapped hole through it.
    const document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 54, height: 36, depth: 8 }
      }
    );
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const face = body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            body.bbox.max.z
        ) < 1e-6
    )!;
    const size = 0.201 * 25.4;
    const holed = holeBody(document, {
      name: 'Hole',
      targetBodyId: last(document),
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      diameter: size,
      depthMode: 'through',
      position: { u: 0, v: 0 },
      positionAnchor: 'centroid',
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { cosmetic: true }
    }).document;
    const bodies = (await adapter.syncDocument(holed)).bodyRepresentations;
    const bodyId = last(holed);
    const rim = bodies[bodyId]!.topology!.edges.find(
      (edge) =>
        edge.curve?.circle &&
        Math.abs(edge.curve.circle.radius - size / 2) < 1e-6 &&
        Math.abs(edge.curve.circle.center.z - 8) < 1e-6
    )!;
    const edge = {
      bodyId,
      hash: rim.hash,
      ...(rim.reference ? { reference: rim.reference } : {})
    };
    const holes = (featureId: FeatureId) => holeCallout(holed, featureId);
    const empty = sheetOf(bodyId, []);
    const views = drawnViews(empty, bodies);

    for (const [extra, label] of [
      [{}, '1/4-20 UNC THRU'],
      [{ threadClass: '2B' }, '1/4-20 UNC-2B THRU']
    ] as const) {
      const sheet = sheetOf(bodyId, [diameter(edge, extra)]);
      // What the sheet's Dimension Check finds.
      const check = auditDrawingDimensions(
        sheet,
        bodies,
        'mm',
        undefined,
        holes
      );
      expect(check.stated).toBe(1);
      expect(check.missing.map((entry) => entry.message).join()).not.toMatch(
        /Ø5\.11 diameter/
      );
      const source = drawingAssistantSource({
        sheet,
        views,
        bodies,
        units: 'mm',
        ready: true,
        holeCallouts: holes
      });

      // The digest labels the callout as the sheet does, and its check
      // agrees with Dimension Check.
      const digest = source.digest();
      expect(digest.annotations).toEqual([
        expect.objectContaining({ label, broken: null })
      ]);
      expect(digest.audit).toEqual({
        missing: check.missing.map(({ message }) => ({ message })),
        redundant: check.redundant.map(({ annotationId, message }) => ({
          annotationId,
          message
        })),
        unmeasurable: check.unmeasurable.map(({ message }) => ({ message })),
        stated: check.stated,
        required: check.required
      });

      // The proposal check passes the callout as a new annotation.
      expect(
        drawingProposalProblems({
          before: empty,
          after: sheet,
          bodies,
          units: 'mm',
          holes
        })
      ).toEqual([]);

      // The assistant's auto-dimension adds no second callout for the bore,
      // and its preflight passes what it does add.
      expect(
        source.autoDimension!().annotations.filter(
          (annotation) => annotation.kind === 'diameter'
        )
      ).toEqual([]);
      const manager = new CommandManager(holed);
      manager.execute(commandFactories.addDrawingSheet({ sheet }));
      const { sheet: after } = preflightDrawingPatch(
        manager.document,
        parseCadPatchProposal({
          proposalId: 'auto',
          summary: 'Dimension the sheet',
          assumptions: [],
          preserveGeometry: false,
          operations: [
            {
              kind: 'auto_dimension_drawing',
              sheetId,
              viewIds: null,
              dimensionKinds: null
            }
          ]
        }),
        source
      );
      expect(
        (after.annotations ?? []).filter(
          (annotation) => annotation.kind === 'diameter'
        )
      ).toHaveLength(1);

      // A plain Ø the assistant proposes beside the callout repeats it.
      const [bore] = digest.annotations[0]!.edgeRefs;
      expect(() =>
        preflightDrawingPatch(
          manager.document,
          parseCadPatchProposal(
            {
              proposalId: 'again',
              summary: 'Dimension the hole',
              assumptions: [],
              preserveGeometry: false,
              operations: [
                {
                  kind: 'add_drawing_annotations',
                  sheetId,
                  annotations: [
                    {
                      annotationKind: 'diameter',
                      viewId: topId,
                      direction: null,
                      from: null,
                      to: null,
                      edgeRefs: [bore],
                      text: null,
                      placementMm: { x: -20, y: 20 },
                      decimals: null
                    }
                  ]
                }
              ]
            },
            {
              ...createCadDocumentDigest(manager.document, {
                featureIds: [],
                bodyIds: [],
                topologies: []
              }),
              drawing: digest
            }
          ),
          source
        )
      ).toThrow(/repeats a value/);
    }
  }, 180_000);

  it('offers only the tapped thread’s system’s classes, and says so when one is not (#2168)', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('test')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 54, height: 36, depth: 8 }
      }
    );
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const face = body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            body.bbox.max.z
        ) < 1e-6
    )!;
    const tapped = async (standard: HoleInput['standard'], size: number) => {
      const holed = holeBody(document, {
        name: 'Hole',
        targetBodyId: last(document),
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'simple',
        diameter: size,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid',
        standard,
        tapped: { cosmetic: true }
      }).document;
      const bodies = (await adapter.syncDocument(holed)).bodyRepresentations;
      const bodyId = last(holed);
      const rim = bodies[bodyId]!.topology!.edges.find(
        (edge) =>
          edge.curve?.circle &&
          Math.abs(edge.curve.circle.radius - size / 2) < 1e-6 &&
          Math.abs(edge.curve.circle.center.z - 8) < 1e-6
      )!;
      const edge = {
        bodyId,
        hash: rim.hash,
        ...(rim.reference ? { reference: rim.reference } : {})
      };
      return (extra: Record<string, unknown>) => {
        const annotation = diameter(edge, extra);
        const resolution = resolveDrawingAnnotation(
          annotation,
          topView(bodyId),
          bodies,
          'mm',
          (featureId: FeatureId) => holeCallout(holed, featureId)
        );
        const system = annotationThreadSystem(annotation, resolution);
        return {
          resolution,
          system,
          options: threadClassOptions(system),
          advice: resolution.ok
            ? null
            : brokenAnnotationAdvice(annotation, resolution)
        };
      };
    };
    const metric = await tapped(
      { system: 'iso', size: 'M6', kind: 'tap-drill' },
      5
    );
    const inch = await tapped(
      { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      0.201 * 25.4
    );
    const iso965 = ['4H', '5H', '6H', '7H', '8H', '4G', '5G', '6G', '7G', '8G'];

    // The menu offers the thread's own system's classes, classed or not.
    // A toleranced diameter prints no callout but is still on the thread,
    // whose class would replace its tolerance (#2168 review).
    for (const extra of [
      {},
      { threadClass: '6H' },
      { tolerance: { kind: 'symmetric', value: 0.1 } }
    ]) {
      const read = metric(extra);
      expect(read.resolution.ok).toBe(true);
      expect(read.system).toBe('metric');
      expect(read.options).toEqual(iso965);
    }
    for (const extra of [
      {},
      { threadClass: '2B' },
      { tolerance: { kind: 'symmetric', value: 0.1 } }
    ]) {
      const read = inch(extra);
      expect(read.resolution.ok).toBe(true);
      expect(read.system).toBe('inch');
      expect(read.options).toEqual(['1B', '2B', '3B']);
    }

    // A class of the other system already stored (an older file) keeps the
    // system the thread is in, and says to choose its class, not re-pick.
    const stored = metric({ threadClass: '2B' });
    expect(!stored.resolution.ok && stored.resolution.reason).toBe(
      'thread-class-mismatch'
    );
    expect(stored.system).toBe('metric');
    expect(stored.options).toEqual(iso965);
    expect(stored.advice).toBe(
      'Class 2B does not apply to a metric thread; choose an ISO 965 class (4H–8H, 4G–8G) in Thread class.'
    );
    const reverse = inch({ threadClass: '6H' });
    expect(reverse.system).toBe('inch');
    expect(reverse.advice).toBe(
      'Class 6H does not apply to an inch (UN) thread; choose a UN class (1B–3B) in Thread class.'
    );

    // A bore with no thread read offers every class, as before.
    expect(threadClassOptions(null)).toHaveLength(13);
  }, 180_000);

  it('offers no class on a standalone modeled Thread’s mouth, which a class broke (#2213)', async () => {
    // The issue's sleeve: a coaxial subtract cut, then a separate modeled
    // BSPT Thread (left hand, two starts) on its Ø10.7 bore, its fitting
    // end at the top. No Hole.
    let document = addPrimitiveFeature(
      createProjectDocument('Sleeve', toUserId('test')),
      {
        name: 'Sleeve',
        primitiveKind: 'box',
        dimensions: { width: 26, height: 26, depth: 12 }
      }
    );
    const sleeve = document.bodyOrder[0]!;
    document = addPrimitiveFeature(document, {
      name: 'Bore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 10.7 / 2, height: 16 }
    });
    document = transformBody(document, {
      name: 'Place bore',
      targetBodyId: document.bodyOrder.at(-1)!,
      translation: { x: 13, y: 13, z: -2 }
    }).document;
    const cut = booleanBodies(document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [sleeve, document.bodyOrder.at(-1)!]
    });
    const cutBody = (await adapter.syncDocument(cut.document))
      .bodyRepresentations[cut.bodyId]!;
    const wall = cutBody.topology!.faces.find(
      (face) => face.geometry?.surfaceType === 'cylinder'
    )!;
    const threaded = threadBody(cut.document, {
      name: 'Thread',
      targetBodyId: cut.bodyId,
      faceHash: wall.hash,
      ...(wall.reference ? { faceReference: wall.reference } : {}),
      profile: 'bspt',
      anchor: 'end',
      hand: 'left',
      starts: 2
    });
    const derived = await adapter.syncDocument(threaded.document);
    expect(
      derived.featureWarnings!.filter(
        (warning) => warning.kind === 'build-failed'
      )
    ).toEqual([]);
    const bodies = derived.bodyRepresentations;
    const bodyId = threaded.bodyId;
    // The mouth: the widest circle on the top face.
    const mouth = bodies[bodyId]!.topology!.edges.filter(
      (edge) =>
        edge.curve?.circle && Math.abs(edge.curve.circle.center.z - 12) < 1e-6
    ).sort((a, b) => b.curve!.circle!.radius - a.curve!.circle!.radius)[0]!;
    // The tapered thread's wide fitting end: wider than the bore.
    expect(mouth.curve!.circle!.radius).toBeGreaterThan(6.5);
    const holes = holeCalloutLookup(threaded.document);
    const read = (extra: Record<string, unknown>) => {
      const annotation = diameter(
        {
          bodyId,
          hash: mouth.hash,
          ...(mouth.reference ? { reference: mouth.reference } : {})
        },
        extra
      );
      const resolution = resolveDrawingAnnotation(
        annotation,
        topView(bodyId),
        bodies,
        'mm',
        holes
      );
      const system = annotationThreadSystem(annotation, resolution);
      return {
        resolution,
        system,
        options: threadClassOptions(system),
        advice: resolution.ok
          ? null
          : brokenAnnotationAdvice(annotation, resolution)
      };
    };
    // The plain diameter resolves, and its menu offers no class to break it.
    const plain = read({});
    expect(plain.resolution.ok).toBe(true);
    expect(plain.system).toBe('none');
    expect(plain.options).toEqual([]);
    // A tolerance does not change that.
    const toleranced = read({ tolerance: { kind: 'symmetric', value: 0.1 } });
    expect(toleranced.system).toBe('none');
    // A class stored before this fix still breaks it, and says to clear it.
    const classed = read({ threadClass: '2B' });
    expect(!classed.resolution.ok && classed.resolution.reason).toBe(
      'not-threaded'
    );
    expect(classed.system).toBe('none');
    expect(classed.options).toEqual([]);
    expect(classed.advice).toBe('Set Thread class to None, or delete it.');
    // A fit states the diameter before its bore is read: not known here.
    expect(read({ fit: 'H7' }).system).toBeNull();
  }, 240_000);

  it('prints the ISO 2768-1 tables and a stated block', () => {
    const iso = generalToleranceTable(
      {
        annotationId: id('g'),
        kind: 'general-tolerance',
        scheme: 'iso-2768',
        linearClass: 'v',
        geometricClass: 'L',
        placementMm: at
      },
      drawingNumberFormat(undefined, 'mm')
    );
    expect(iso.label).toBe('ISO 2768-vL');
    expect(iso.header).toEqual(['ISO 2768-vL (mm)', 'Tolerance']);
    // Class v states nothing from 0.5 to 3 mm.
    expect(iso.rows.slice(0, 2)).toEqual([
      ['over 3 to 6', '±0.5'],
      ['over 6 to 30', '±1']
    ]);
    expect(iso.rows.slice(-5)).toEqual([
      ['angles, side to 10', '±3°'],
      ['angles, side over 10 to 50', '±2°'],
      ['angles, side over 50 to 120', '±1°'],
      ['angles, side over 120 to 400', "±0°30'"],
      ['angles, side over 400', "±0°20'"]
    ]);
    const medium = generalToleranceTable(
      {
        annotationId: id('g'),
        kind: 'general-tolerance',
        scheme: 'iso-2768',
        linearClass: 'm',
        placementMm: at
      },
      drawingNumberFormat({ decimalSeparator: 'comma' }, 'mm')
    );
    expect(medium.rows[0]).toEqual(['over 0,5 to 3', '±0,1']);
    expect(medium.rows).toHaveLength(13);
    const stated = generalToleranceTable(
      {
        annotationId: id('s'),
        kind: 'general-tolerance',
        scheme: 'decimal',
        places: [
          { decimals: 3, amount: 0.005 },
          { decimals: 2, amount: 0.01 }
        ],
        angle: 0.5,
        placementMm: at
      },
      drawingNumberFormat({ units: 'inch' }, 'mm')
    );
    expect(stated.header).toEqual(['Unless stated (in)', 'Tolerance']);
    expect(stated.rows).toEqual([
      ['X.XX', '±0.01'],
      ['X.XXX', '±0.005'],
      ['Angles', '±0.5°']
    ]);
  });

  it('lays the block out on the paper and exports it', async () => {
    const { document, bodies, bodyId, edge } = await pin(4);
    const sheet = sheetOf(bodyId, [
      diameter(edge, { fit: 'H7' }),
      {
        annotationId: id('g'),
        kind: 'general-tolerance',
        scheme: 'iso-2768',
        linearClass: 'm',
        geometricClass: 'K',
        placementMm: { x: 20, y: 120 }
      }
    ]);
    const { projectView } =
      await import('../apps/web/src/lib/drawing/projectView');
    const { projectionBodyInput } =
      await import('../apps/web/src/lib/drawing/sheetSources');
    const views = sheet.views.map((entry) => ({
      view: entry,
      projection: projectView({
        orientation: entry.orientation,
        hiddenLines: entry.hiddenLines,
        bodies: entry.bodyIds.map((body) => projectionBodyInput(bodies[body]!)!)
      })
    }));
    const layer = composeSheetAnnotations(
      sheet,
      views,
      resolveSheetAnnotations(sheet, bodies, 'mm'),
      'mm'
    );
    const box = layer.boxes.get(id('g'))!;
    // Its top-left corner at the placement; a header and 13 rows of 6 mm.
    expect(box.x).toBe(20);
    expect(box.y + box.height).toBe(120);
    expect(box.height).toBe(14 * 6);
    const page = composeSheetPage(
      sheet,
      views,
      { projectName: document.name, units: 'mm' },
      layer
    );
    const svg = sheetPageToSvg(page, sheet.name);
    expect(svg).toContain('>ISO 2768-mK (mm)<');
    expect(svg).toContain('>Ø8 H7<');
    const pdf = new TextDecoder('latin1').decode(
      sheetPageToPdf(page, sheet.name)
    );
    expect(pdf).toContain('(over 0.5 to 3)');
    expect(sheetPageToDxf(page)).toContain('ISO 2768-mK (mm)');
  });

  it('drafts a block from its tool, stores it undoably, gated below v105', async () => {
    const { document, bodyId, edge } = await pin(4);
    const tool = {
      ...startAnnotationTool('general-tolerance'),
      placed: { x: 20, y: 120 }
    };
    const block = draftAnnotation(tool, id('g'), { x: 20, y: 120 });
    expect(block).toEqual({
      annotationId: id('g'),
      kind: 'general-tolerance',
      scheme: 'iso-2768',
      linearClass: 'm',
      placementMm: { x: 20, y: 120 }
    });
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.addDrawingSheet({ sheet: sheetOf(bodyId, []) })
    );
    for (const annotation of [block!, diameter(edge, { fit: 'h6' })])
      manager.execute(
        commandFactories.addDrawingAnnotation({ sheetId, annotation })
      );
    expect(() => assertStorableDocument(manager.document)).not.toThrow();
    const saved = normalizeDocument(
      JSON.parse(JSON.stringify(manager.document)) as ProjectDocument
    );
    expect(saved.drawings).toEqual(manager.document.drawings);
    expect(() =>
      assertStorableDocument({
        ...manager.document,
        schemaVersion: 104
      })
    ).toThrow(/Fits and general tolerances require project schema v105/);
    manager.undo();
    expect(manager.document.drawings!.sheets[0]!.annotations).toHaveLength(1);
  });
});
