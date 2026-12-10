import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  assertStorableDocument,
  createProjectDocument,
  listFeaturesInOrder,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  drawingSetError,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingDistanceDimension,
  type DrawingDistanceTarget,
  type DrawingEdgeRef,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type EdgeTopology,
  type ProjectDocument
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  composeSheetAnnotations,
  resolveSheetAnnotations
} from '../apps/web/src/lib/drawing/annotations';
import { composeSheetPage } from '../apps/web/src/lib/drawing/sheetPage';
import {
  sheetPageToDxf,
  sheetPageToPdf,
  sheetPageToSvg
} from '../apps/web/src/lib/drawing/sheetExport';
import {
  repairedAnnotation,
  startAnnotationTool
} from '../apps/web/src/lib/drawing/annotationPicking';

/**
 * D02 distance dimensions (schema v75): square to a straight edge or a
 * centreline, between parallel lines, and to circles' centres or their
 * near or far sides, read from the kernel bodies.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_dist' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;
const topId = 'dvw_top' as DrawingViewId;
const id = (name: string) => `dann_${name}` as DrawingAnnotationId;
const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
const at = { x: 0, y: 20 };

function ref(bodyId: BodyId, edge: EdgeTopology): DrawingEdgeRef {
  return {
    bodyId,
    hash: edge.hash,
    ...(edge.reference ? { reference: edge.reference } : {})
  };
}

/** A box beside a Ø8 pin, moved 40 along x. */
async function model() {
  let document = createProjectDocument('Distances', toUserId('test'));
  document = addPrimitiveFeature(document, {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 6 }
  });
  document = addPrimitiveFeature(document, {
    name: 'Pin',
    primitiveKind: 'cylinder',
    dimensions: { radius: 4, height: 12 }
  });
  document = transformBody(document, {
    name: 'Move',
    targetBodyId: document.bodyOrder[1]!,
    translation: { x: 40, y: 0, z: 0 }
  }).document;
  const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
  const [boxId, pinId] = document.bodyOrder as [BodyId, BodyId];
  const box = bodies[boxId]!;
  const { min, max } = box.bbox;
  const straight = (match: (a: number[], b: number[]) => boolean) => {
    const found = box.topology!.edges.filter((edge) => {
      const p = edge.points;
      const a = p.slice(0, 3);
      const b = p.slice(p.length - 3);
      return match(a, b) || match(b, a);
    });
    expect(found).toHaveLength(1);
    return ref(boxId, found[0]!);
  };
  const front = (axis: 0 | 2, value: number) =>
    straight(
      (a, b) =>
        near(a[1]!, min.y) &&
        near(b[1]!, min.y) &&
        near(a[axis]!, value) &&
        near(b[axis]!, value)
    );
  // Seen from above, the edges of the box's top face along y.
  const above = (x: number) =>
    straight(
      (a, b) =>
        near(a[0]!, x) &&
        near(b[0]!, x) &&
        near(a[2]!, max.z) &&
        near(b[2]!, max.z)
    );
  const rims = bodies[pinId]!.topology!.edges.filter(
    (edge) => edge.curve?.circle
  );
  const rim = rims.reduce((best, edge) =>
    edge.curve!.circle!.center.z > best.curve!.circle!.center.z ? edge : best
  );
  return {
    document,
    bodies,
    boxId,
    pinId,
    min,
    max,
    pinX: rim.curve!.circle!.center.x,
    rimZ: rim.curve!.circle!.center.z,
    top: front(2, max.z),
    bottom: front(2, min.z),
    left: front(0, min.x),
    right: front(0, max.x),
    aboveRight: above(max.x),
    rim: ref(pinId, rim)
  };
}

function distance(
  name: string,
  viewId: DrawingViewId,
  from: DrawingDistanceTarget,
  to: DrawingDistanceTarget,
  extra: Partial<DrawingDistanceDimension> = {}
): DrawingDistanceDimension {
  return {
    annotationId: id(name),
    kind: 'distance',
    viewId,
    from,
    to,
    placementMm: at,
    ...extra
  };
}

function sheetOf(
  bodyIds: BodyId[],
  annotations: DrawingAnnotation[]
): DrawingSheet {
  return {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: [
      {
        viewId: frontId,
        orientation: 'front',
        bodyIds,
        centerMm: { x: 120, y: 120 },
        hiddenLines: false
      },
      {
        viewId: topId,
        orientation: 'top',
        bodyIds,
        centerMm: { x: 120, y: 220 },
        hiddenLines: false
      }
    ],
    annotations
  };
}

const mm = (value: number) => String(Math.round(value * 100) / 100);

describe('D02 distance dimensions (schema v75)', () => {
  it('claims v75 and validates targets and extents by name', async () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(75);
    const { boxId, top, bottom, rim } = await model();
    const check = (annotations: unknown[]) =>
      drawingSetError({
        sheets: [sheetOf([boxId], annotations as DrawingAnnotation[])]
      });
    expect(
      check([distance('d', frontId, { line: top }, { line: bottom })])
    ).toBeNull();
    const circle = {
      annotationId: id('o'),
      kind: 'centerline',
      viewId: frontId,
      mode: 'circle',
      through: [
        { edge: top, anchor: 'first' },
        { edge: top, anchor: 'second' },
        { edge: bottom, anchor: 'first' }
      ],
      placementMm: at
    };
    const bad: [unknown[], RegExp][] = [
      [
        [
          distance(
            'd',
            frontId,
            { line: top },
            { line: bottom },
            {
              extent: 'min'
            }
          )
        ],
        /side of a circle but names none/
      ],
      [
        [
          distance(
            'd',
            topId,
            { circle: rim },
            { line: top },
            {
              extent: 'mid' as never
            }
          )
        ],
        /unknown extent/
      ],
      [
        [
          distance(
            'd',
            frontId,
            { line: top, circle: rim },
            {
              line: bottom
            }
          )
        ],
        /not one point, line, centreline or circle/
      ],
      [
        [
          distance(
            'd',
            frontId,
            { point: { edge: top, anchor: 'silhouette', side: 'low' } },
            { line: bottom }
          )
        ],
        /through an extreme/
      ],
      [
        [
          circle,
          distance('d', frontId, { centerline: id('o') }, { line: top })
        ],
        /not a straight centreline on its view/
      ]
    ];
    for (const [annotations, message] of bad)
      expect(check(annotations)).toMatch(message);
  });

  it('measures square to lines and centrelines, between parallel lines, and to circles’ sides', async () => {
    const {
      bodies,
      boxId,
      pinId,
      min,
      max,
      pinX,
      rimZ,
      top,
      bottom,
      left,
      right,
      aboveRight,
      rim
    } = await model();
    const annotations: DrawingAnnotation[] = [
      // From the left edge to the top edge's right end: the width.
      distance(
        'pointLine',
        frontId,
        { line: left },
        { point: { edge: top, anchor: 'second' } }
      ),
      distance('lines', frontId, { line: top }, { line: bottom }),
      {
        annotationId: id('mid'),
        kind: 'centerline',
        viewId: frontId,
        mode: 'lines',
        edges: [top, bottom],
        placementMm: at
      },
      distance(
        'toCentreline',
        frontId,
        { centerline: id('mid') },
        {
          line: top
        }
      ),
      distance('centre', topId, { line: aboveRight }, { circle: rim }),
      distance(
        'min',
        topId,
        { line: aboveRight },
        { circle: rim },
        {
          extent: 'min'
        }
      ),
      distance(
        'max',
        topId,
        { circle: rim },
        { line: aboveRight },
        {
          extent: 'max',
          tolerance: { kind: 'symmetric', value: 0.1 }
        }
      ),
      {
        annotationId: id('mark'),
        kind: 'center-mark',
        viewId: topId,
        edge: rim,
        placementMm: at
      },
      distance(
        'toMark',
        topId,
        { point: { anchor: 'mark', annotationId: id('mark') } },
        { line: aboveRight }
      ),
      distance('crossed', frontId, { line: top }, { line: right }),
      distance(
        'onLine',
        frontId,
        { point: { edge: top, anchor: 'first' } },
        { line: top }
      )
    ];
    const sheet = sheetOf([boxId, pinId], annotations);
    expect(drawingSetError({ sheets: [sheet] })).toBeNull();
    const resolutions = resolveSheetAnnotations(sheet, bodies, 'mm');
    const label = (name: string) => {
      const resolution = resolutions.get(id(name))!;
      return resolution.ok ? resolution.resolved.label : resolution.reason;
    };
    expect(label('pointLine')).toBe(mm(max.x - min.x));
    expect(label('lines')).toBe(mm(max.z - min.z));
    expect(label('toCentreline')).toBe(mm((max.z - min.z) / 2));
    // The pin's top rim stands above the box's top edge, so from above
    // these measure the gap the view shows, and say so (#2392).
    expect(rimZ - max.z).toBeGreaterThan(1);
    expect(label('centre')).toBe(`${mm(pinX - max.x)} PROJECTED`);
    expect(label('min')).toBe(`${mm(pinX - 4 - max.x)} PROJECTED`);
    expect(label('max')).toBe(`${mm(pinX + 4 - max.x)} ±0.10 PROJECTED`);
    expect(label('toMark')).toBe(`${mm(pinX - max.x)} PROJECTED`);
    expect(label('crossed')).toBe('not-parallel');
    expect(label('onLine')).toBe('degenerate');

    // Deleting the centreline breaks what measured to it, by name.
    const without = {
      ...sheet,
      annotations: annotations.filter(
        (entry) => entry.annotationId !== id('mid')
      )
    };
    const broken = resolveSheetAnnotations(without, bodies, 'mm').get(
      id('toCentreline')
    )!;
    expect(!broken.ok && broken.reason).toBe('mark-missing');

    // Laid out like an aligned dimension along its span: two arrows and
    // its value.
    const views = sheet.views.map((entry) => ({
      view: entry,
      projection: projectView({
        orientation: entry.orientation,
        hiddenLines: entry.hiddenLines,
        bodies: entry.bodyIds.map((bodyId) =>
          projectionBodyInput(bodies[bodyId]!)!
        )
      })
    }));
    const only = { ...sheet, annotations: [annotations[4]!] };
    const layer = composeSheetAnnotations(
      only,
      views,
      resolveSheetAnnotations(only, bodies, 'mm'),
      'mm'
    );
    expect(layer.strokes.filter((stroke) => stroke.filled)).toHaveLength(2);
    expect(layer.texts.map((text) => text.text)).toEqual([
      `${mm(pinX - max.x)} PROJECTED`
    ]);
  });

  it('keeps a circle extent through a re-pick only while a circle is picked', () => {
    const line: DrawingEdgeRef = { bodyId: 'b' as BodyId, hash: 7 };
    const rim: DrawingEdgeRef = { bodyId: 'b' as BodyId, hash: 8 };
    const previous = distance(
      'd',
      topId,
      { line },
      { circle: rim },
      {
        extent: 'min',
        decimals: 3
      }
    );
    const repick = (targets: DrawingDistanceTarget[]) =>
      repairedAnnotation(previous, {
        ...startAnnotationTool('distance', previous.annotationId, topId),
        targets
      });
    expect(repick([{ line }, { circle: rim }])).toMatchObject({
      extent: 'min',
      decimals: 3
    });
    // Two lines now: no circle to measure a side of, so no extent, and the
    // repaired annotation stays storable.
    const lines = repick([{ line }, { line: { ...line, hash: 9 } }])!;
    expect(lines).not.toHaveProperty('extent');
    expect(lines).toMatchObject({ decimals: 3 });
    expect(
      drawingSetError({ sheets: [sheetOf(['b' as BodyId], [lines])] })
    ).toBeNull();
  });

  it('is stored by one undoable command, gated below v75', async () => {
    const { document, boxId, top, bottom } = await model();
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.addDrawingSheet({ sheet: sheetOf([boxId], []) })
    );
    manager.execute(
      commandFactories.addDrawingAnnotation({
        sheetId,
        annotation: distance('d', frontId, { line: top }, { line: bottom })
      })
    );
    expect(() => assertStorableDocument(manager.document)).not.toThrow();
    expect(() =>
      assertStorableDocument({
        ...manager.document,
        schemaVersion: 74
      })
    ).toThrow(/Distance dimensions require project schema v75/);
    manager.undo();
    expect(manager.document.drawings!.sheets[0]!.annotations ?? []).toEqual([]);
  });
});

/**
 * #2392: two 40 × 6 × 4 rails, the second moved 26 along y. Seen from
 * above, a Distance between their facing long top edges reads the 20 mm
 * gap. Lifting the second rail 15 in z leaves that view-plane gap 20 while
 * the edges are 25 apart in space: the dimension then says it is projected.
 */
describe('#2392 a Distance across a depth difference is marked projected', () => {
  type Ref = { bodyId: BodyId; hash: number };

  function railsDocument() {
    let document = createProjectDocument('Rails', toUserId('test'));
    for (const name of ['Rail A', 'Rail B'])
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 40, height: 6, depth: 4 }
      });
    return transformBody(document, {
      name: 'Move B',
      targetBodyId: document.bodyOrder[1]!,
      translation: { x: 0, y: 26, z: 0 }
    }).document;
  }

  /** The issue's edit: the Move's z, changed in History. */
  function lifted(document: ProjectDocument, z: number) {
    const move = listFeaturesInOrder(document).find(
      (feature) => feature.name === 'Move B'
    )!;
    return updateFeature(document, {
      featureId: move.featureId,
      data: {
        featureKind: 'transform',
        transform: {
          translation: { x: 0, y: 26, z },
          rotationDeg: { x: 0, y: 0, z: 0 }
        }
      }
    });
  }

  async function rails(lift: number, base = railsDocument()) {
    const document = lift === 0 ? base : lifted(base, lift);
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const [aId, bId] = document.bodyOrder as [BodyId, BodyId];
    // The long (x) edge of a rail's top face on side y = `y`.
    const longTop = (bodyId: BodyId, side: 'min' | 'max'): Ref => {
      const body = bodies[bodyId]!;
      const y = body.bbox[side].y;
      const z = body.bbox.max.z;
      const found = body.topology!.edges.filter((edge) => {
        const p = edge.points;
        const a = p.slice(0, 3);
        const b = p.slice(p.length - 3);
        return (
          near(a[1]!, y) &&
          near(b[1]!, y) &&
          near(a[2]!, z) &&
          near(b[2]!, z) &&
          !near(a[0]!, b[0]!)
        );
      });
      expect(found).toHaveLength(1);
      return ref(bodyId, found[0]!);
    };
    const a = longTop(aId, 'max');
    const b = longTop(bId, 'min');
    const gap = bodies[bId]!.bbox.min.y - bodies[aId]!.bbox.max.y;
    const rise = bodies[bId]!.bbox.max.z - bodies[aId]!.bbox.max.z;
    return { document, bodies, aId, bId, a, b, gap, rise };
  }

  const railDistance = (a: Ref, b: Ref, extra = {}) =>
    distance('rails', topId, { line: a }, { line: b }, extra);

  /** A Distance from the centreline midway between `a` and `b` to `a`. */
  const midline = (a: Ref, b: Ref): DrawingAnnotation[] => [
    {
      annotationId: id('mid'),
      kind: 'centerline',
      viewId: topId,
      mode: 'lines',
      edges: [a, b],
      placementMm: at
    },
    distance('rails', topId, { centerline: id('mid') }, { line: a })
  ];

  function labelOf(
    sheet: DrawingSheet,
    bodies: Awaited<ReturnType<typeof rails>>['bodies']
  ) {
    const resolution = resolveSheetAnnotations(sheet, bodies, 'mm').get(
      id('rails')
    )!;
    return resolution.ok ? resolution.resolved.label : resolution.reason;
  }

  it('keeps a Distance between edges at one depth an ordinary dimension', async () => {
    const { bodies, aId, bId, a, b, gap, rise } = await rails(0);
    expect(gap).toBeCloseTo(20, 9);
    expect(rise).toBeCloseTo(0, 9);
    const sheet = sheetOf([aId, bId], [railDistance(a, b)]);
    expect(drawingSetError({ sheets: [sheet] })).toBeNull();
    expect(labelOf(sheet, bodies)).toBe('20');
    // To the centreline midway between them, too.
    expect(labelOf(sheetOf([aId, bId], midline(a, b)), bodies)).toBe('10');
  });

  it('marks the view-plane gap projected once one edge lies deeper', async () => {
    const { bodies, aId, bId, a, b, gap, rise } = await rails(15);
    expect(gap).toBeCloseTo(20, 9);
    expect(rise).toBeCloseTo(15, 9);
    const both = (extra: Partial<DrawingDistanceDimension>) =>
      labelOf(sheetOf([aId, bId], [railDistance(a, b, extra)]), bodies);
    // The value stays the 20 mm the view shows, never the 25 in space.
    expect(both({})).toBe('20 PROJECTED');
    // After the user's own suffix, and inside a reference's brackets.
    expect(both({ suffix: 'TYP' })).toBe('20 TYP PROJECTED');
    expect(both({ reference: true })).toBe('(20 PROJECTED)');
    // Either way round.
    expect(
      labelOf(
        sheetOf(
          [aId, bId],
          [distance('rails', topId, { line: b }, { line: a })]
        ),
        bodies
      )
    ).toBe('20 PROJECTED');
    // A centreline midway between edges at different depths lies in no
    // one plane parallel to the view, even to the edge at its own depth.
    expect(labelOf(sheetOf([aId, bId], midline(a, b)), bodies)).toBe(
      '10 PROJECTED'
    );
  });

  it('qualifies the same annotation after the Move is edited in z', async () => {
    const base = railsDocument();
    const before = await rails(0, base);
    const sheet = sheetOf(
      [before.aId, before.bId],
      [railDistance(before.a, before.b)]
    );
    expect(labelOf(sheet, before.bodies)).toBe('20');
    // The annotation the sheet already holds, read against the edited
    // model: its edges are still found, and it now says it is projected.
    const after = await rails(15, base);
    expect(after.rise).toBeCloseTo(15, 9);
    expect(labelOf(sheet, after.bodies)).toBe('20 PROJECTED');
    // Moving the rail back level makes it an ordinary dimension again.
    const back = await rails(0, lifted(lifted(base, 15), 0));
    expect(labelOf(sheet, back.bodies)).toBe('20');
  });

  it('reads depths independent of pick order and of the near-tolerance slope of a line', async () => {
    const { bodies, aId, bId, b } = await rails(0);
    // Straight edges added to the first rail, by hash.
    let next = 9000;
    const extra: EdgeTopology[] = [];
    const edge = (from: number[], to: number[]): Ref => {
      next += 1;
      extra.push({
        topologyId: `extra-${next}`,
        hash: next,
        curve: { type: 'LINE' },
        vertexIds: [next * 2, next * 2 + 1],
        points: [...from, ...to]
      });
      return { bodyId: aId, hash: next };
    };
    const resolveIn = (annotations: DrawingAnnotation[]) => {
      const body = bodies[aId]!;
      const withExtra = {
        ...bodies,
        [aId]: {
          ...body,
          topology: {
            ...body.topology!,
            edges: [...body.topology!.edges, ...extra]
          }
        }
      };
      return labelOf(sheetOf([aId, bId], annotations), withExtra);
    };
    const top = bodies[bId]!.bbox.max.z;
    const rows = 20 + bodies[bId]!.bbox.min.y;

    // An intersection mark where a level edge crosses one 15 above it on
    // the page: the point has no one depth, whichever edge was picked first.
    const level = edge([-5, rows, top], [45, rows, top]);
    const lifted = edge([10, rows - 5, top + 15], [10, rows + 5, top + 15]);
    const flat = edge([10, rows - 5, top], [10, rows + 5, top]);
    const fromMark = (edges: [Ref, Ref]) =>
      resolveIn([
        {
          annotationId: id('x'),
          kind: 'intersection-mark',
          viewId: topId,
          edges,
          placementMm: at
        },
        distance(
          'rails',
          topId,
          { point: { anchor: 'mark', annotationId: id('x') } },
          { line: b }
        )
      ]);
    expect(fromMark([level, lifted])).toBe('20 PROJECTED');
    expect(fromMark([lifted, level])).toBe('20 PROJECTED');
    expect(fromMark([level, flat])).toBe('20');
    expect(fromMark([flat, level])).toBe('20');
    // Between two points the span must lie in one plane parallel to the
    // view: a mark across a depth difference is refused in either order.
    const onRow = edge([30, rows, top], [40, rows, top]);
    const toPoint = (edges: [Ref, Ref]) =>
      resolveIn([
        {
          annotationId: id('x'),
          kind: 'intersection-mark',
          viewId: topId,
          edges,
          placementMm: at
        },
        distance(
          'rails',
          topId,
          { point: { anchor: 'mark', annotationId: id('x') } },
          { point: { edge: onRow, anchor: 'first' } }
        )
      ]);
    expect(toPoint([level, lifted])).toBe('foreshortened');
    expect(toPoint([lifted, level])).toBe('foreshortened');
    expect(toPoint([level, flat])).toBe('20');
    expect(toPoint([flat, level])).toBe('20');

    // Two long lines, each level within the tolerance of its own length,
    // whose page-left ends differ in depth by more than that tolerance
    // while their middles do not.
    const long1 = edge([0, 100, 0], [1000, 100, 0.0008]);
    const long2 = edge([250, 120, 0.0012], [1250, 120, 0.0004]);
    expect(
      resolveIn([distance('rails', topId, { line: long1 }, { line: long2 })])
    ).toBe('20');

    // A centreline between a level edge and one sloping into the view past
    // a line's tolerance: projected, whichever edge it names first.
    const even = edge([0, 200, 0], [100, 200, 0]);
    const tilted = edge([0, 240, 0.00009], [100, 240, -0.00009]);
    const toCentreline = (edges: [Ref, Ref]) =>
      resolveIn([
        {
          annotationId: id('mid'),
          kind: 'centerline',
          viewId: topId,
          mode: 'lines',
          edges,
          placementMm: at
        },
        distance('rails', topId, { centerline: id('mid') }, { line: even })
      ]);
    expect(toCentreline([even, tilted])).toBe('20 PROJECTED');
    expect(toCentreline([tilted, even])).toBe('20 PROJECTED');
  });

  it('carries the qualifier into SVG, DXF and PDF exports', async () => {
    const exports = async (lift: number) => {
      const { document, bodies, aId, bId, a, b } = await rails(lift);
      const sheet = sheetOf([aId, bId], [railDistance(a, b)]);
      const views = sheet.views.map((entry) => ({
        view: entry,
        projection: projectView({
          orientation: entry.orientation,
          hiddenLines: entry.hiddenLines,
          bodies: entry.bodyIds.map((bodyId) =>
            projectionBodyInput(bodies[bodyId]!)!
          )
        })
      }));
      const page = composeSheetPage(
        sheet,
        views,
        { projectName: document.name, units: 'mm' },
        composeSheetAnnotations(
          sheet,
          views,
          resolveSheetAnnotations(sheet, bodies, 'mm'),
          'mm'
        )
      );
      return {
        svg: sheetPageToSvg(page, sheet.name),
        dxf: sheetPageToDxf(page),
        pdf: new TextDecoder('latin1').decode(sheetPageToPdf(page, sheet.name))
      };
    };
    const flat = await exports(0);
    expect(flat.svg).toMatch(/>20<\/text>/);
    expect(flat.svg).not.toContain('PROJECTED');
    expect(flat.dxf).not.toContain('PROJECTED');
    expect(flat.pdf).not.toContain('PROJECTED');
    const lifted = await exports(15);
    expect(lifted.svg).toMatch(/>20 PROJECTED<\/text>/);
    expect(lifted.dxf).toMatch(/\n20 PROJECTED\r?\n/);
    expect(lifted.pdf).toMatch(/\(20 PROJECTED\) Tj/);
  });
});
