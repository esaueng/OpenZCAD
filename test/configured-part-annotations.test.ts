import { beforeAll, describe, expect, it } from 'vitest';
import {
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  holeBody,
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DerivedBodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingView,
  type DrawingViewId,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  drawnCoincidence,
  holeCalloutLookup,
  holeCalloutSnapshot,
  partRowBodyKey,
  resolveDrawingAnnotation,
  rowViewBodyKey,
  viewHoleCallouts,
  type AnnotationBodies,
  type HoleCalloutLookup
} from '../apps/web/src/lib/drawing/annotations';
import { partRowCosmeticThreads } from '../apps/web/src/lib/drawing/cosmeticThreads';
import { rowDocument } from '../apps/web/src/lib/drawing/viewConfigurations';

/**
 * #2840 (PR 2): a view drawing an assembly part from the part's own
 * configuration row reads that row's hole callouts, hole table sizes and
 * cosmetic threads for the part's body, from the build its outlines come
 * from; where that row's callouts cannot be read it calls nothing out,
 * never the active row's in their place. On a 40 × 40 × 10 plate with a
 * blind M6 tap drill whose depth and cosmetic thread length are
 * parameters: Wide (active) drills 8 deep and threads 6, Narrow 5 and 3.
 */

const TOP = 'dvw_top' as DrawingViewId;
const PLAIN = 'dvw_plain' as DrawingViewId;

describe('#2840: a part drawn from its own configuration reads its holes there', () => {
  let adapter: ExactKernelAdapter;
  let document: ProjectDocument;
  let narrow: ProjectDocument;
  let plate: BodyId;
  let hole: FeatureId;
  let wideBody: DerivedBodyRepresentation;
  let narrowBody: DerivedBodyRepresentation;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    let doc = setParameter(
      createProjectDocument('Plate', toUserId('user_2840')),
      { name: 'dp', expression: '8' }
    );
    doc = setParameter(doc, { name: 'tl', expression: '6' });
    doc = addPrimitiveFeature(doc, {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 40, depth: 10 }
    });
    plate = doc.bodyOrder.at(-1)!;
    const body = (await adapter.syncDocument(doc)).bodyRepresentations[plate]!;
    const face = body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            body.bbox.max.z
        ) < 1e-6
    )!;
    doc = holeBody(doc, {
      name: 'Tap',
      targetBodyId: plate,
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      diameter: 5,
      depthMode: 'blind',
      depth: 'dp',
      position: { u: 0, v: 0 },
      positionAnchor: 'centroid',
      standard: { system: 'iso', size: 'M6', kind: 'tap-drill' },
      tapped: { cosmetic: true, length: 'tl' }
    }).document;
    hole = listFeaturesInOrder(doc).at(-1)!.featureId;
    plate = doc.bodyOrder.at(-1)!;
    doc = createConfigurations(doc, { rowId: 'wide', name: 'Wide' });
    const [dp, tl] = listParameters(doc).map((parameter) => ({
      kind: 'parameter' as const,
      parameterId: parameter.parameterId
    }));
    doc = addConfigurationColumn(doc, { column: dp! });
    doc = addConfigurationColumn(doc, { column: tl! });
    doc = addConfigurationRow(doc, { rowId: 'narrow', name: 'Narrow' });
    doc = setConfigurationCell(doc, {
      rowId: 'narrow',
      column: dp!,
      value: '5'
    });
    doc = setConfigurationCell(doc, {
      rowId: 'narrow',
      column: tl!,
      value: '3'
    });
    document = doc;
    const row = rowDocument(document, 'narrow');
    if (!row.ok) throw new Error(row.message);
    narrow = row.document;
    wideBody = (await adapter.syncDocument(document)).bodyRepresentations[
      plate
    ]!;
    narrowBody = (await adapter.syncDocument(narrow)).bodyRepresentations[
      plate
    ]!;
  }, 180_000);

  const view = (viewId: DrawingViewId): DrawingView => ({
    viewId,
    orientation: 'top',
    bodyIds: [plate],
    centerMm: { x: 150, y: 150 },
    hiddenLines: false
  });

  /**
   * The bodies the workspace hands annotations: the active row's, and, in
   * `TOP`, the plate as Narrow builds it (`rowViewBodyKey`).
   */
  const bodies = (): AnnotationBodies => ({
    [plate]: wideBody,
    [rowViewBodyKey(TOP, plate)]: narrowBody
  });

  /** `TOP` reads the plate's holes in Narrow, or in `row` when given. */
  const holes = (
    row: HoleCalloutLookup | null = holeCalloutSnapshot(narrow)
  ): HoleCalloutLookup =>
    viewHoleCallouts(
      holeCalloutLookup(document),
      new Map(),
      new Map([[TOP, new Map([[plate, row]])]])
    );

  const table = (viewId: DrawingViewId): DrawingAnnotation => ({
    annotationId: 'dann_holes' as DrawingAnnotationId,
    kind: 'hole-table',
    viewId,
    placementMm: { x: -40, y: -40 }
  });

  it('reads a hole callout by the body, in the row the view draws it from', () => {
    const lookup = holes();
    expect(lookup(hole, TOP, plate)?.depth).toBe(5);
    expect(lookup(hole, PLAIN, plate)?.depth).toBe(8);
    expect(lookup(hole)?.depth).toBe(8);
    // A read in that view that names no body has no one row to read.
    expect(lookup(hole, TOP)).toBeNull();
  });

  it('calls out a diameter on the part’s bore as its row drills it', () => {
    const rim = narrowBody.topology!.edges.find(
      (edge) =>
        edge.curve?.circle &&
        Math.abs(edge.curve.circle.radius - 2.5) < 1e-6 &&
        Math.abs(edge.curve.circle.center.z - narrowBody.bbox.max.z) < 1e-6
    )!;
    expect(rim).toBeTruthy();
    const diameter: DrawingAnnotation = {
      annotationId: 'dann_d' as DrawingAnnotationId,
      kind: 'diameter',
      viewId: TOP,
      edge: {
        bodyId: plate,
        hash: rim.hash,
        ...(rim.reference ? { reference: rim.reference } : {})
      },
      placementMm: { x: 10, y: 10 }
    };
    const read = resolveDrawingAnnotation(
      diameter,
      view(TOP),
      bodies(),
      'mm',
      holes()
    );
    expect(read.ok).toBe(true);
    const text = JSON.stringify(read);
    expect(text).toContain('M6');
    expect(text).toContain('Ø5 × 5 DEEP');
    expect(text).not.toContain('× 8 DEEP');
    // Its row's callouts unread: a plain diameter, never Wide's callout.
    const unread = resolveDrawingAnnotation(
      diameter,
      view(TOP),
      bodies(),
      'mm',
      holes(null)
    );
    expect(unread.ok).toBe(true);
    expect(JSON.stringify(unread)).not.toContain('M6');
  });

  it('lists the part’s bore in a hole table at its row’s size', () => {
    const sizes = (
      viewId: DrawingViewId,
      lookup: HoleCalloutLookup
    ): unknown => {
      const read = resolveDrawingAnnotation(
        table(viewId),
        view(viewId),
        bodies(),
        'mm',
        lookup
      );
      return read.ok && read.resolved.kind === 'hole-table'
        ? read.resolved.rows.map((row) => row[3])
        : read;
    };
    const top = sizes(TOP, holes()) as string[];
    expect(top).toHaveLength(1);
    expect(top).toEqual(['M6×1 × 3 DEEP, Ø5 × 5 DEEP']);
    // The active row's view of the same plate lists Wide's.
    expect(sizes(PLAIN, holes())).toEqual(['M6×1 × 6 DEEP, Ø5 × 8 DEEP']);
    // Its row's callouts unread: never Wide's size beside Narrow's bore.
    const unread = sizes(TOP, holes(null));
    expect(JSON.stringify(unread)).not.toContain('8 DEEP');
  });

  it('draws the part’s cosmetic thread as its row threads it', () => {
    const read = (row: HoleCalloutLookup | null) =>
      partRowCosmeticThreads(
        view(TOP),
        { [plate]: narrowBody },
        holes(row),
        { x: 0, y: 0, z: -1 },
        new Set([plate])
      ).threads;
    const [thread] = read(holeCalloutSnapshot(narrow));
    expect(thread?.holeId).toBe(hole);
    expect(thread?.length).toBeCloseTo(3, 9);
    // Its row's callouts unread: no thread, never Wide's.
    expect(read(null)).toEqual([]);
  });
});

describe('#2840: a leader’s drawn coincidence is the drawn body’s', () => {
  const box = (size: number) =>
    ({
      bbox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: size, y: 0, z: 0 }
      }
    }) as DerivedBodyRepresentation;
  const part = 'body_part' as BodyId;
  const view = { viewId: TOP, bodyIds: [part] };
  /** The part drawn in `TOP` from its own row, `drawn` long. */
  const pinned = (drawn: number) => ({
    [rowViewBodyKey(TOP, part)]: box(drawn),
    [partRowBodyKey(TOP, part)]: box(drawn)
  });

  it('sizes a pinned part’s body drawn from its own row as that row builds it (review)', () => {
    // The active row builds the part 2000 long; the view draws it, from
    // its part's row, 40 long. At 1:1 the drawn body's tolerance is the
    // paper's 0.05 mm, never 2 mm off the active row's, which would take a
    // neighbouring edge 0.1 mm away for the one a leader names.
    expect(
      drawnCoincidence({ [part]: box(2000), ...pinned(40) }, view, part, 1)
    ).toBeCloseTo(0.05, 9);
    // Drawn 4000 long where the active row builds it 20 long, or not at
    // all: 4 mm, what any view of that row gives the same geometry.
    expect(
      drawnCoincidence({ [part]: box(20), ...pinned(4000) }, view, part, 1)
    ).toBeCloseTo(4, 9);
    expect(drawnCoincidence(pinned(4000), view, part, 1)).toBeCloseTo(4, 9);
    // A view drawing the active row's body keeps that body's.
    expect(
      drawnCoincidence(
        { [part]: box(2000), ...pinned(40) },
        { viewId: PLAIN },
        part,
        1
      )
    ).toBeCloseTo(2, 9);
  });

  it('keeps a view on another row’s tolerance as it was (re-check)', () => {
    // A view with its own Configuration (F06) is sized by the model's
    // bodies, whatever its row builds: 2 mm, 0.05 mm and 0.05 mm, as on
    // main, never 0.05, 4 or 4.
    const f06 = (drawn: number) => ({
      [rowViewBodyKey(TOP, part)]: box(drawn)
    });
    expect(
      drawnCoincidence({ [part]: box(2000), ...f06(40) }, view, part, 1)
    ).toBeCloseTo(2, 9);
    expect(
      drawnCoincidence({ [part]: box(20), ...f06(4000) }, view, part, 1)
    ).toBeCloseTo(0.05, 9);
    expect(drawnCoincidence(f06(4000), view, part, 1)).toBeCloseTo(0.05, 9);
  });
});
