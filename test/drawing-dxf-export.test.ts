import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { writeDxf } from '@openzcad/io-dxf';
import {
  DRAWING_VIEW_FRAMES,
  toUserId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type EdgeTopology
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  composeSheetPage,
  polylineBendsOnPaper,
  polylineCurvesOnPaper
} from '../apps/web/src/lib/drawing/sheetPage';
import {
  drawingExportFileName,
  dxfTextPieces,
  sheetExportCurvesNote,
  sheetPageToDxf,
  sheetSampledCurveCount
} from '../apps/web/src/lib/drawing/sheetExport';
import { SAMPLED_CURVES_NOTE } from '../apps/web/src/lib/dxfSampledCurves';
import {
  composeSheetAnnotations,
  resolveSheetAnnotations
} from '../apps/web/src/lib/drawing/annotations';
import { importDxfSketch } from '../apps/web/src/lib/dxfImport';

/**
 * D04 drawing DXF export: the composed sheet — views, hidden lines,
 * dimensions with their arrowheads, the title block — as a DXF R12 drawing
 * in paper millimetres, a layer per line kind, deterministic, and readable
 * by a DXF reader (the app's own importer among them).
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;

async function drawn() {
  const document = addPrimitiveFeature(
    createProjectDocument('Bracket', toUserId('test')),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 6 }
    }
  );
  const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
  const bodyId = document.bodyOrder[0]!;
  const body: BodyRepresentation = bodies[bodyId]!;
  const { min, max } = body.bbox;
  const top = body.topology!.edges.find((edge: EdgeTopology) => {
    const p = edge.points;
    return (
      near(p[1]!, min.y) &&
      near(p[p.length - 2]!, min.y) &&
      near(p[2]!, max.z) &&
      near(p[p.length - 1]!, max.z)
    );
  })!;
  const frontId = 'dvw_front' as DrawingViewId;
  const annotations: DrawingAnnotation[] = [
    {
      annotationId: 'dann_w' as DrawingAnnotationId,
      kind: 'linear',
      viewId: frontId,
      direction: 'horizontal',
      from: { edge: { bodyId, hash: top.hash }, anchor: 'first' },
      to: { edge: { bodyId, hash: top.hash }, anchor: 'second' },
      placementMm: { x: 0, y: 14 }
    },
    {
      annotationId: 'dann_n' as DrawingAnnotationId,
      kind: 'note',
      text: 'BREAK EDGES Ø0.5',
      placementMm: { x: 30, y: 40 }
    }
  ];
  const sheet: DrawingSheet = {
    sheetId: 'dsht_dxf' as DrawingSheetId,
    name: 'Sheet 1',
    paper: { size: 'A4', orientation: 'landscape' },
    scale: { numerator: 2, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: { drawingNumber: 'BR-1' },
    source: { fingerprint: 'v1:test' },
    views: [
      {
        viewId: frontId,
        orientation: 'front',
        bodyIds: [bodyId],
        centerMm: { x: 90, y: 120 },
        hiddenLines: false
      },
      {
        viewId: 'dvw_iso' as DrawingViewId,
        orientation: 'iso',
        bodyIds: [bodyId],
        centerMm: { x: 200, y: 120 },
        hiddenLines: true
      }
    ],
    annotations
  };
  const views = sheet.views.map((entry) => ({
    view: entry,
    projection: projectView({
      orientation: entry.orientation,
      hiddenLines: entry.hiddenLines,
      bodies: entry.bodyIds.map((id) => projectionBodyInput(bodies[id]!)!)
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
  return { sheet, page };
}

/** The entity records of a DXF: type and its group pairs. */
function entities(
  dxf: string
): { type: string; groups: Map<number, string[]> }[] {
  const lines = dxf.split('\r\n');
  const start = lines.indexOf('ENTITIES');
  const out: { type: string; groups: Map<number, string[]> }[] = [];
  for (let i = start + 1; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]);
    const value = lines[i + 1]!;
    if (code === 0) {
      if (value === 'ENDSEC') break;
      out.push({ type: value, groups: new Map() });
    } else {
      const groups = out.at(-1)!.groups;
      groups.set(code, [...(groups.get(code) ?? []), value]);
    }
  }
  return out;
}

describe('D04 drawing DXF export', () => {
  it('writes the page in paper millimetres, a layer per line kind, with arrowheads and text', async () => {
    const { page } = await drawn();
    const dxf = sheetPageToDxf(page);
    expect(dxf).toContain('$INSUNITS\r\n70\r\n4\r\n');
    // The layers the page uses, with the hidden and centre line types.
    for (const layer of [
      'VISIBLE',
      'HIDDEN',
      'BORDER',
      'THIN',
      'DIMENSION',
      'TEXT'
    ])
      expect(dxf).toContain(`\r\n2\r\n${layer}\r\n70\r\n0\r\n62\r\n`);
    expect(dxf).toMatch(/\r\n2\r\nHIDDEN\r\n70\r\n0\r\n3\r\nHidden/);
    expect(dxf).toMatch(
      /\r\n2\r\nHIDDEN\r\n70\r\n0\r\n62\r\n8\r\n6\r\nHIDDEN\r\n/
    );
    const records = entities(dxf);
    const on = (layer: string) =>
      records.filter((record) => record.groups.get(8)?.[0] === layer);
    // Every page stroke and text is there, each on its layer.
    const strokes = page.strokes.filter((stroke) => stroke.points.length >= 4);
    const vertexCarriers = records.filter((record) =>
      ['LINE', 'POLYLINE', 'SOLID'].includes(record.type)
    );
    expect(vertexCarriers).toHaveLength(strokes.length);
    expect(on('TEXT').filter((record) => record.type === 'TEXT')).toHaveLength(
      page.texts.filter((text) => text.text).length
    );
    expect(
      on('DIMENSION').filter((record) => record.type === 'SOLID')
    ).toHaveLength(2);
    expect(on('HIDDEN').length).toBeGreaterThan(0);
    // The dimension's value at its page position, centred; Ø escaped.
    const value = page.texts.find((text) => text.text === '20')!;
    const twenty = on('TEXT').find(
      (record) => record.groups.get(1)?.[0] === '20'
    )!;
    expect(Number(twenty.groups.get(11)![0])).toBeCloseTo(value.x, 6);
    expect(Number(twenty.groups.get(21)![0])).toBeCloseTo(value.y, 6);
    expect(twenty.groups.get(72)).toEqual(['1']);
    expect(dxf).toContain('BREAK EDGES \\U+00D80.5');
    // A visible edge lands where the page draws it.
    const edge = page.strokes.find((stroke) => stroke.kind === 'visible')!;
    const firstVisible = records.find(
      (record) =>
        record.groups.get(8)?.[0] === 'VISIBLE' &&
        (record.type === 'LINE' || record.type === 'POLYLINE')
    )!;
    if (firstVisible.type === 'LINE')
      expect(Number(firstVisible.groups.get(10)![0])).toBeCloseTo(
        edge.points[0]!,
        6
      );
    // Deterministic: the same page writes the same bytes.
    expect(sheetPageToDxf(page)).toBe(dxf);
  });

  it('reads back through a DXF reader: the lines import, the text and arrowheads are counted', async () => {
    const { page } = await drawn();
    const imported = importDxfSketch(sheetPageToDxf(page), 'mm');
    expect(imported.sourceUnit).toBe('millimetres');
    expect(imported.objects.length).toBeGreaterThan(20);
    expect(imported.dropped.TEXT).toBe(
      page.texts.filter((text) => text.text).length
    );
  });

  it('runs dashes on along sampled hidden curves, and splits text longer than a TEXT holds', async () => {
    const { page: drawnPage } = await drawn();
    // A hidden arc sampled into segments far shorter than its 3 mm dash.
    const arc: number[] = [];
    for (let i = 0; i <= 24; i += 1)
      arc.push(
        100 + 5 * Math.cos((Math.PI * i) / 24),
        100 + 5 * Math.sin((Math.PI * i) / 24)
      );
    const page = {
      ...drawnPage,
      strokes: [...drawnPage.strokes, { kind: 'hidden' as const, points: arc }]
    };
    const records = entities(sheetPageToDxf(page));
    // Every hidden polyline carries flag 128; continuous ones do not.
    const hidden = records.filter(
      (record) =>
        record.type === 'POLYLINE' && record.groups.get(8)?.[0] === 'HIDDEN'
    );
    expect(hidden.length).toBeGreaterThan(0);
    for (const record of hidden)
      expect(Number(record.groups.get(70)![0]) & 128).toBe(128);
    for (const record of records.filter(
      (entry) =>
        entry.type === 'POLYLINE' && entry.groups.get(8)?.[0] === 'VISIBLE'
    ))
      expect(Number(record.groups.get(70)![0]) & 128).toBe(0);

    // A valid 200-character note of Ø, each escaped to 7 characters, would
    // overrun one TEXT's 256: it is written as consecutive pieces.
    const note = 'Ø'.repeat(200);
    const long = {
      ...page,
      texts: [{ x: 20, y: 30, sizeMm: 3, text: note, align: 'middle' as const }]
    };
    const pieces = dxfTextPieces(note);
    expect(pieces.join('')).toBe(note);
    expect(pieces.length).toBe(Math.ceil(200 / 36));
    const texts = entities(sheetPageToDxf(long)).filter(
      (record) => record.type === 'TEXT'
    );
    expect(texts).toHaveLength(pieces.length);
    const xs = texts.map((record) => Number(record.groups.get(10)![0]));
    // Centred as a whole: left of the anchor to right of it, in order.
    expect(xs[0]).toBeLessThan(20);
    for (let i = 1; i < xs.length; i += 1)
      expect(xs[i]).toBeGreaterThan(xs[i - 1]!);
    for (const record of texts)
      expect(record.groups.get(1)![0]!.length).toBeLessThanOrEqual(256);
  });

  it('names the file .dxf and keeps the writer’s older layer tables byte-identical', () => {
    expect(drawingExportFileName('Bracket', 'Sheet 1', 'dxf')).toBe(
      'Bracket-Sheet-1.dxf'
    );
    // Flat patterns name only DASHED: its line-type table is unchanged.
    const dashed = writeDxf(
      [{ kind: 'line', layer: 'BEND', start: [0, 0], end: [1, 0] }],
      { layers: [{ name: 'BEND', lineType: 'DASHED' }] }
    );
    expect(dashed).toContain(
      '0\r\nLTYPE\r\n2\r\nDASHED\r\n70\r\n0\r\n3\r\nDashed __ __ __\r\n72\r\n65\r\n73\r\n2\r\n40\r\n0.75\r\n49\r\n0.5\r\n49\r\n-0.25\r\n'
    );
    expect(dashed).toContain('2\r\nLTYPE\r\n70\r\n2\r\n');
    // A SOLID repeats a triangle's last corner, in its 1-2-4-3 order.
    const solid = writeDxf([
      {
        kind: 'solid',
        points: [
          [0, 0],
          [2, 0],
          [1, 1]
        ]
      }
    ]);
    expect(solid).toContain(
      'SOLID\r\n8\r\n0\r\n10\r\n0\r\n20\r\n0\r\n30\r\n0\r\n11\r\n2\r\n21\r\n0\r\n31\r\n0\r\n12\r\n1\r\n22\r\n1\r\n32\r\n0\r\n13\r\n1\r\n23\r\n1\r\n33\r\n0\r\n'
    );
  });
});

/**
 * #2877: the sheet's views reach the file as sampled points, so a hole or a
 * fillet is a chain of straight segments in the DXF and SVG. The page marks
 * each view line that bends, and those exports say so in the words every
 * other DXF export uses; the PDF, a print, does not.
 */
describe('#2877 sheet export of sampled curves', () => {
  async function cylinderPage() {
    const document = addPrimitiveFeature(
      createProjectDocument('Pin', toUserId('test')),
      {
        name: 'Pin',
        primitiveKind: 'cylinder',
        dimensions: { radius: 5, height: 10 }
      }
    );
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const bodyId = document.bodyOrder[0]!;
    const sheet: DrawingSheet = {
      sheetId: 'dsht_pin' as DrawingSheetId,
      name: 'Sheet 1',
      paper: { size: 'A4', orientation: 'landscape' },
      scale: { numerator: 2, denominator: 1 },
      projectionAngle: 'third',
      titleBlock: {},
      source: { fingerprint: 'v1:test' },
      views: (['top', 'front', 'iso'] as const).map((orientation, index) => ({
        viewId: `dvw_${orientation}` as DrawingViewId,
        orientation,
        bodyIds: [bodyId],
        centerMm: { x: 60 + 80 * index, y: 120 },
        hiddenLines: true
      })),
      annotations: []
    };
    const views = sheet.views.map((entry) => ({
      view: entry,
      projection: projectView({
        orientation: entry.orientation,
        hiddenLines: entry.hiddenLines,
        bodies: entry.bodyIds.map((id) => projectionBodyInput(bodies[id]!)!)
      })
    }));
    return composeSheetPage(sheet, views, {
      projectName: document.name,
      units: 'mm'
    });
  }

  it('marks the curves a view draws, and only those', async () => {
    const page = await cylinderPage();
    const sampled = page.strokes.filter((stroke) => stroke.sampled);
    // The top view's circle and the iso view's ellipses, at least.
    expect(sampled.length).toBeGreaterThanOrEqual(2);
    expect(sheetSampledCurveCount(page)).toBe(sampled.length);
    for (const stroke of sampled) {
      expect(['visible', 'hidden']).toContain(stroke.kind);
      expect(polylineBendsOnPaper(stroke.points)).toBe(true);
    }
    // A view line that stays straight (the front view's sides, the
    // silhouettes) is not marked; the border and title block never are.
    for (const stroke of page.strokes.filter((entry) => !entry.sampled))
      if (stroke.kind === 'visible' || stroke.kind === 'hidden')
        expect(polylineBendsOnPaper(stroke.points)).toBe(false);
    expect(page.strokes.some((stroke) => stroke.kind === 'border')).toBe(true);
  });

  it('says so on a DXF or SVG save, never on a PDF, and only when a curve was sampled', async () => {
    const curved = await cylinderPage();
    expect(sheetExportCurvesNote(curved, 'dxf')).toBe(
      ` ${SAMPLED_CURVES_NOTE}`
    );
    expect(sheetExportCurvesNote(curved, 'svg')).toBe(
      ` ${SAMPLED_CURVES_NOTE}`
    );
    expect(sheetExportCurvesNote(curved, 'pdf')).toBe('');
    // The file still holds the circle as a polyline, as the note says.
    expect(
      entities(sheetPageToDxf(curved)).some(
        (record) =>
          record.type === 'POLYLINE' && record.groups.get(8)?.[0] === 'VISIBLE'
      )
    ).toBe(true);
    // A box draws nothing but straight lines, hidden ones included.
    const { page: box } = await drawn();
    expect(sheetSampledCurveCount(box)).toBe(0);
    expect(sheetExportCurvesNote(box, 'dxf')).toBe('');
    expect(sheetExportCurvesNote(box, 'svg')).toBe('');
  });

  it('marks no curve on a box section cut from its mesh, and the circle of a cylinder’s (#2877 review)', async () => {
    // The kernel could not cut exactly: the section is cut from the
    // tessellation, its outline one closed line of the cut's crossings.
    const sectioned = async (
      primitive: Parameters<typeof addPrimitiveFeature>[1],
      orientation: 'front' | 'top'
    ) => {
      const document = addPrimitiveFeature(
        createProjectDocument('Cut', toUserId('test')),
        primitive
      );
      const body = (await adapter.syncDocument(document)).bodyRepresentations[
        document.bodyOrder[0]!
      ]!;
      const { direction: d } = DRAWING_VIEW_FRAMES[orientation];
      const { min, max } = body.bbox;
      const middle = {
        x: (min.x + max.x) / 2,
        y: (min.y + max.y) / 2,
        z: (min.z + max.z) / 2
      };
      const view = {
        viewId: 'dvw_cut' as DrawingViewId,
        orientation,
        bodyIds: [document.bodyOrder[0]!],
        centerMm: { x: 150, y: 120 },
        hiddenLines: false
      };
      const projection = projectView({
        orientation,
        hiddenLines: false,
        bodies: [
          {
            ...projectionBodyInput(body)!,
            clip: {
              normal: d,
              depth: d.x * middle.x + d.y * middle.y + d.z * middle.z
            }
          }
        ]
      });
      expect(projection.hatch?.length).toBeGreaterThan(0);
      const sheet: DrawingSheet = {
        sheetId: 'dsht_cut' as DrawingSheetId,
        name: 'Sheet 1',
        paper: { size: 'A4', orientation: 'landscape' },
        scale: { numerator: 2, denominator: 1 },
        projectionAngle: 'third',
        titleBlock: {},
        source: { fingerprint: 'v1:test' },
        views: [view],
        annotations: []
      };
      // As the workspace marks a view any of whose bodies it cut so.
      return composeSheetPage(
        sheet,
        [
          {
            view,
            projection: { ...projection, sectionApproximate: 'mesh cut' }
          }
        ],
        { projectName: 'Cut', units: 'mm' }
      );
    };
    const box = await sectioned(
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 6 }
      },
      'front'
    );
    expect(sheetSampledCurveCount(box)).toBe(0);
    expect(sheetExportCurvesNote(box, 'dxf')).toBe('');
    const pin = await sectioned(
      {
        name: 'Pin',
        primitiveKind: 'cylinder',
        dimensions: { radius: 5, height: 10 }
      },
      'top'
    );
    expect(sheetSampledCurveCount(pin)).toBeGreaterThan(0);
  });

  it('tells a bent line from a straight one on the paper', () => {
    // A straight edge sampled at several points, and one at two.
    expect(polylineBendsOnPaper([0, 0, 1, 1, 2, 2, 3, 3])).toBe(false);
    expect(polylineBendsOnPaper([0, 0, 10, 0])).toBe(false);
    // Off by less than the SVG's thousandth of a millimetre.
    expect(polylineBendsOnPaper([0, 0, 5, 0.0004, 10, 0])).toBe(false);
    // A closed circle starts and ends at one point, and still bends.
    const circle: number[] = [];
    for (let i = 0; i <= 32; i += 1)
      circle.push(
        3 * Math.cos((2 * Math.PI * i) / 32),
        3 * Math.sin((2 * Math.PI * i) / 32)
      );
    expect(polylineBendsOnPaper(circle)).toBe(true);
    // A fillet's quarter arc.
    expect(polylineBendsOnPaper(circle.slice(0, 18))).toBe(true);
    // Repeated points are not a bend.
    expect(polylineBendsOnPaper([1, 1, 1, 1, 1, 1])).toBe(false);
    // A coarse arc of three chords, and one cut by an occlusion mid-chord.
    expect(polylineBendsOnPaper(circle.slice(0, 8))).toBe(true);
    const midChord = [
      (circle[2]! + circle[4]!) / 2,
      (circle[3]! + circle[5]!) / 2
    ];
    expect(
      polylineBendsOnPaper([
        ...circle.slice(0, 4),
        ...midChord,
        ...circle.slice(4, 8)
      ])
    ).toBe(true);
    // An 80 mm rim face-on, cut down to two chords: one turn of 2.8°.
    const twoChords = [2.39932, 79.9411, 0, 80, -2.39932, 79.9411];
    expect(polylineBendsOnPaper(twoChords)).toBe(true);
    expect(polylineCurvesOnPaper(twoChords)).toBe(true);
    // A 100 mm rim 3° off edge-on: the tip of its ellipse turns sharply at
    // its middle samples, and gently beside them.
    const tip: number[] = [];
    for (let k = -2; k <= 2; k += 1) {
      const t = (2 * Math.PI * k) / 100;
      tip.push(
        100 * Math.cos(t),
        100 * Math.sin((3 * Math.PI) / 180) * Math.sin(t)
      );
    }
    expect(polylineBendsOnPaper(tip)).toBe(true);
    expect(polylineCurvesOnPaper(tip)).toBe(true);
    expect(polylineCurvesOnPaper(circle)).toBe(true);
  });

  it('never takes a chain of straight edges for a curve (a mesh-cut section outline)', () => {
    // The cut outline of a box whose section fell back to its mesh: one
    // closed line, square corners, with the crossings along its sides.
    const rectangle = [
      0, 0, 5, 0, 10, 0, 20, 0, 20, 4, 20, 10, 12, 10, 0, 10, 0, 3, 0, 0
    ];
    // It bends, as any line with a corner does; it is not a curve.
    expect(polylineBendsOnPaper(rectangle)).toBe(true);
    expect(polylineCurvesOnPaper(rectangle)).toBe(false);
    // An L, a triangle and a chamfered corner: corners, not curves.
    expect(polylineCurvesOnPaper([0, 0, 10, 0, 10, 10])).toBe(false);
    expect(polylineCurvesOnPaper([0, 0, 10, 0, 5, 8, 0, 0])).toBe(false);
    expect(
      polylineCurvesOnPaper([0, 0, 8, 0, 10, 2, 10, 10, 0, 10, 0, 0])
    ).toBe(false);
    // Float32 rounding along a straight side is not a turn.
    expect(
      polylineCurvesOnPaper([
        0, 0, 3.0000001, 0.0000002, 7, -0.0000001, 10, 0, 10, 5, 0, 5, 0, 0
      ])
    ).toBe(false);
    // A rounded rectangle's corners are curves.
    const rounded: number[] = [0, 2, 0, 8];
    for (let i = 0; i <= 8; i += 1)
      rounded.push(
        2 - 2 * Math.cos((Math.PI / 2) * (i / 8)),
        8 + 2 * Math.sin((Math.PI / 2) * (i / 8))
      );
    rounded.push(10, 10, 10, 0, 0, 0, 0, 2);
    expect(polylineCurvesOnPaper(rounded)).toBe(true);
  });
});
