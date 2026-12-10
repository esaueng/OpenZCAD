import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { writeDxf } from '@openzcad/io-dxf';
import {
  DRAWING_VIEW_FRAMES,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type EdgeTopology,
  type ProjectDocument
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import { clipBodyToSection } from '../apps/web/src/lib/drawing/meshSection';
import {
  composeSheetPage,
  polylineBendsOnPaper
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
      return {
        projection,
        page: composeSheetPage(sheet, [{ view, projection }], {
          projectName: 'Cut',
          units: 'mm'
        })
      };
    };
    const { projection, page: box } = await sectioned(
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 6 }
      },
      'front'
    );
    // The cut outline bends at its corners, and the projection says it is
    // straight-sided.
    expect(
      projection.visible.some(
        (line, index) =>
          polylineBendsOnPaper(Array.from(line)) &&
          projection.visibleStraight?.[index] === 1
      )
    ).toBe(true);
    expect(sheetSampledCurveCount(box)).toBe(0);
    expect(sheetExportCurvesNote(box, 'dxf')).toBe('');
    const { page: pin } = await sectioned(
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
    // A 100 mm rim 3° off edge-on: the tip of its ellipse, turning sharply.
    expect(polylineBendsOnPaper(rimTip(2))).toBe(true);
    expect(polylineBendsOnPaper(rimTip(1))).toBe(true);
  });

  it('names a mesh cut outline straight-sided only when it bends nowhere within a face (#2877 review)', async () => {
    const bodyOf = async (
      primitive: Parameters<typeof addPrimitiveFeature>[1] | ProjectDocument
    ) => {
      const document =
        'bodyOrder' in primitive
          ? primitive
          : addPrimitiveFeature(
              createProjectDocument('Cut', toUserId('test')),
              primitive
            );
      const body = (await adapter.syncDocument(document)).bodyRepresentations[
        document.bodyOrder.at(-1)!
      ]!;
      const { min, max } = body.bbox;
      return {
        input: projectionBodyInput(body)!,
        middle: [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2]
      };
    };
    /** The cut through the middle across `normal`, and its outline flags. */
    const cutOutlines = (
      body: Awaited<ReturnType<typeof bodyOf>>,
      normal: [number, number, number],
      withFaces = true
    ) => {
      const length = Math.hypot(...normal);
      const n = {
        x: normal[0] / length,
        y: normal[1] / length,
        z: normal[2] / length
      };
      // Any frame square to the normal.
      const side =
        Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const cross = (a: typeof n, b: typeof n) => ({
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x
      });
      const raw = cross(side, n);
      const xl = Math.hypot(raw.x, raw.y, raw.z);
      const x = { x: raw.x / xl, y: raw.y / xl, z: raw.z / xl };
      const { faces: _faces, ...faceless } = body.input;
      const depth =
        n.x * body.middle[0]! + n.y * body.middle[1]! + n.z * body.middle[2]!;
      const clipped = clipBodyToSection(
        withFaces ? body.input : faceless,
        { normal: n, depth },
        { direction: n, x, up: cross(n, x) }
      );
      expect(clipped.edgeStraightSided).toHaveLength(clipped.edges.length);
      // The cut's own outlines: the edges lying wholly in its plane.
      const outlines: number[] = [];
      clipped.edges.forEach((edge, index) => {
        let onPlane = true;
        for (let i = 0; i + 2 < edge.length; i += 3)
          onPlane &&=
            Math.abs(
              n.x * edge[i]! + n.y * edge[i + 1]! + n.z * edge[i + 2]! - depth
            ) < 1e-6;
        if (onPlane && edge.length >= 12)
          outlines.push(clipped.edgeStraightSided[index]!);
      });
      return outlines;
    };
    const cube = await bodyOf({
      name: 'Cube',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    });
    // An oblique cut of a cube: six straight sides meeting at gentle turns.
    const oblique = cutOutlines(cube, [1, 1, 0.1]);
    expect(oblique).toEqual([1]);
    expect(cutOutlines(cube, [0, 1, 0])).toEqual([1]);
    // Without its faces a body's cut is never taken as straight-sided.
    expect(cutOutlines(cube, [1, 1, 0.1], false)).toEqual([0]);
    // A cylinder's cut across its axis is a circle; one along it is a
    // rectangle whose long sides lie on the curved face, straight.
    const pin = await bodyOf({
      name: 'Pin',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5, height: 10 }
    });
    expect(cutOutlines(pin, [0, 0, 1])).toEqual([0]);
    expect(cutOutlines(pin, [1, 0, 0])).toEqual([1]);
    // A plate bored through (the kernel refuses its cut down the bore's
    // axis, drawing-sections.test.ts): along the axis, two rectangles with
    // a side on the bore; across it, a square and the bore's circle.
    let plate = createProjectDocument('Plate', toUserId('test'));
    plate = addPrimitiveFeature(plate, {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, depth: 30, height: 30 }
    });
    const block = plate.bodyOrder.at(-1)!;
    plate = addPrimitiveFeature(plate, {
      name: 'Bore tool',
      primitiveKind: 'cylinder',
      dimensions: { radius: 6, height: 30 }
    });
    const tool = plate.bodyOrder.at(-1)!;
    plate = transformBody(plate, {
      name: 'Bore position',
      targetBodyId: tool,
      translation: { x: 20, y: 15, z: 0 }
    }).document;
    plate = booleanBodies(plate, {
      name: 'Bore',
      operation: 'subtract',
      targetBodyIds: [block, tool]
    }).document;
    const bored = await bodyOf(plate);
    expect(bored.middle[0]).toBeCloseTo(20, 6);
    expect(cutOutlines(bored, [1, 0, 0])).toEqual([1, 1]);
    expect(cutOutlines(bored, [0, 0, 1]).sort()).toEqual([0, 1]);
    // Drawn on a sheet, with hidden lines or without: no curve to note.
    for (const hiddenLines of [true, false]) {
      const { direction: d } = DRAWING_VIEW_FRAMES.right;
      const view = {
        viewId: 'dvw_bore' as DrawingViewId,
        orientation: 'right' as const,
        bodyIds: [plate.bodyOrder.at(-1)!],
        centerMm: { x: 150, y: 120 },
        hiddenLines
      };
      const projection = projectView({
        orientation: 'right',
        hiddenLines,
        bodies: [
          {
            ...bored.input,
            clip: {
              normal: d,
              depth:
                d.x * bored.middle[0]! +
                d.y * bored.middle[1]! +
                d.z * bored.middle[2]!
            }
          }
        ]
      });
      expect(projection.hatch?.length).toBeGreaterThan(0);
      const page = composeSheetPage(
        {
          sheetId: 'dsht_bore' as DrawingSheetId,
          name: 'Sheet 1',
          paper: { size: 'A4', orientation: 'landscape' },
          scale: { numerator: 2, denominator: 1 },
          projectionAngle: 'third',
          titleBlock: {},
          source: { fingerprint: 'v1:test' },
          views: [view],
          annotations: []
        },
        [{ view, projection }],
        { projectName: 'Plate', units: 'mm' }
      );
      expect(sheetExportCurvesNote(page, 'dxf')).toBe('');
    }
  });

  it('names a shallow sampled arc in a mesh cut a curve (#2877 review)', () => {
    // A prism z ∈ [−1, 1] whose top is a 20 m arc tessellated at −0.004, 0
    // and +0.004 rad: two chords 0.16 mm off their end-to-end line, their
    // facets 0.004 rad apart; the other three sides flat.
    const arc = (t: number): [number, number] => [
      20000 * Math.sin(t),
      20000 * Math.cos(t) - 20000
    ];
    const outline = [
      arc(-0.004),
      arc(0),
      arc(0.004),
      [80, -50] as [number, number],
      [-80, -50] as [number, number]
    ];
    const vertices: number[] = [];
    const indices: number[] = [];
    const faces: { triangleStart: number; triangleCount: number }[] = [];
    const wall = (a: [number, number], b: [number, number]) => {
      const base = vertices.length / 3;
      vertices.push(
        a[0],
        a[1],
        -1,
        b[0],
        b[1],
        -1,
        b[0],
        b[1],
        1,
        a[0],
        a[1],
        1
      );
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    // The arc's two facets are one face; each flat side a face of its own.
    faces.push({ triangleStart: 0, triangleCount: 4 });
    wall(outline[0]!, outline[1]!);
    wall(outline[1]!, outline[2]!);
    for (let k = 2; k < outline.length; k += 1) {
      faces.push({ triangleStart: indices.length / 3, triangleCount: 2 });
      wall(outline[k]!, outline[(k + 1) % outline.length]!);
    }
    const n = { x: 0, y: 0, z: 1 };
    const clipped = clipBodyToSection(
      {
        vertices: Float64Array.from(vertices),
        indices: Uint32Array.from(indices),
        faces,
        edges: []
      },
      { normal: n, depth: 0 },
      { direction: n, x: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } }
    );
    expect(clipped.edges).toHaveLength(1);
    expect(Array.from(clipped.edgeStraightSided)).toEqual([0]);
    // And 20 m out along the cut's normal.
    const out = Float64Array.from(vertices);
    for (let i = 2; i < out.length; i += 3) out[i] = out[i]! + 20000;
    expect(
      Array.from(
        clipBodyToSection(
          {
            vertices: out,
            indices: Uint32Array.from(indices),
            faces,
            edges: []
          },
          { normal: n, depth: 20000 },
          { direction: n, x: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } }
        ).edgeStraightSided
      )
    ).toEqual([0]);
    // The same prism with a flat top is straight-sided.
    const flat = Float64Array.from(vertices);
    for (let i = 1; i < flat.length; i += 3) if (flat[i]! > -1) flat[i] = 0;
    expect(
      Array.from(
        clipBodyToSection(
          {
            vertices: flat,
            indices: Uint32Array.from(indices),
            faces,
            edges: []
          },
          { normal: n, depth: 0 },
          { direction: n, x: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } }
        ).edgeStraightSided
      )
    ).toEqual([1]);
  });

  it('keeps a mesh cut’s curves wherever the part sits (#2877 review)', () => {
    /**
     * A float32 prism z ∈ [z0 − h, z0 + h] over `outline`, its walls one
     * face each except the `curved` ones, which are one face together, cut
     * at z0: whether its outline is straight-sided.
     */
    const straightSided = (
      outline: [number, number][],
      curved: number,
      z0: number,
      h = 1
    ) => {
      const vertices: number[] = [];
      const indices: number[] = [];
      const faces: { triangleStart: number; triangleCount: number }[] = [
        { triangleStart: 0, triangleCount: 2 * curved }
      ];
      outline.forEach((a, k) => {
        const b = outline[(k + 1) % outline.length]!;
        if (k >= curved)
          faces.push({ triangleStart: indices.length / 3, triangleCount: 2 });
        const base = vertices.length / 3;
        vertices.push(
          ...[a[0], a[1], z0 - h, b[0], b[1], z0 - h],
          ...[b[0], b[1], z0 + h, a[0], a[1], z0 + h]
        );
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      });
      const n = { x: 0, y: 0, z: 1 };
      return Array.from(
        clipBodyToSection(
          {
            vertices: Float32Array.from(vertices),
            indices: Uint32Array.from(indices),
            faces,
            edges: []
          },
          { normal: n, depth: z0 },
          { direction: n, x: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } }
        ).edgeStraightSided
      );
    };
    // A Ø12 cylinder of 64 facets, at the origin and 2 m out along its axis.
    const circle = Array.from({ length: 64 }, (_, k): [number, number] => [
      6 * Math.cos((2 * Math.PI * k) / 64),
      6 * Math.sin((2 * Math.PI * k) / 64)
    ]);
    expect(straightSided(circle, 64, 0)).toEqual([0]);
    expect(straightSided(circle, 64, 2000)).toEqual([0]);
    // The 20 m arc's two facets over a flat-sided base, 100 mm deep, 20 m
    // out.
    const arc = (t: number): [number, number] => [
      20000 * Math.sin(t),
      20000 * Math.cos(t) - 20000
    ];
    const shallow: [number, number][] = [
      arc(-0.004),
      arc(0),
      arc(0.004),
      [80, -50],
      [-80, -50]
    ];
    expect(straightSided(shallow, 2, 20000, 50)).toEqual([0]);
    // A box stays straight-sided there too.
    const square: [number, number][] = [
      [-10, -10],
      [10, -10],
      [10, 10],
      [-10, 10]
    ];
    expect(straightSided(square, 0, 2000)).toEqual([1]);
    expect(straightSided(square, 0, 20000)).toEqual([1]);
  });

  it('never takes float32 rounding on a cut grazing a flat face for a bend (#2877 review)', () => {
    // A 20 mm box 1 m out whose near face leans 0.003 and 0.0027 off the
    // cut at x = 1000, so the cut grazes it; float32 rounding of its corners
    // moves the crossings on its diagonal by about 7 µm.
    const near = (y: number, z: number) => 1000.001 + 0.003 * y + 0.0027 * z;
    const corners: [number, number, number][] = [];
    for (const far of [0, 20])
      for (const [y, z] of [
        [-10, -10],
        [10, -10],
        [10, 10],
        [-10, 10]
      ] as const)
        corners.push([near(y, z) + far, y, z]);
    // Near face 0 1 2 3 (its diagonal 0–2), far face 4 5 6 7, four sides.
    const quads = [
      [0, 1, 2, 3],
      [4, 7, 6, 5],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0]
    ];
    const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
    const n = { x: 1, y: 0, z: 0 };
    const clipped = clipBodyToSection(
      {
        vertices: Float32Array.from(corners.flat()),
        indices: Uint32Array.from(indices),
        faces: quads.map((_, k) => ({
          triangleStart: 2 * k,
          triangleCount: 2
        })),
        edges: []
      },
      { normal: n, depth: 1000 },
      { direction: n, x: { x: 0, y: 1, z: 0 }, up: { x: 0, y: 0, z: 1 } }
    );
    expect(clipped.edges).toHaveLength(1);
    expect(Array.from(clipped.edgeStraightSided)).toEqual([1]);
  });

  it('keeps a shallow curve in a thin slab’s mesh cut far from the origin (#3021)', () => {
    // A float32 slab 2 mm thick, 20 m out along the cut's normal, whose
    // curved wall is a 20 m arc in two facets sagging 0.08 mm, one face;
    // its other walls flat. Each facet's diagonal runs some 113 mm across
    // the 2 mm the cut reaches, so its crossing can slide 57 roundings
    // along it, but only along the cut.
    const z0 = 20000;
    const step = Math.sqrt((8 * 0.08) / 20000);
    const arc = (t: number): [number, number] => [
      20000 * Math.sin(t),
      20000 * Math.cos(t) - 20000
    ];
    const slab = (outline: [number, number][], curved: number) => {
      const vertices: number[] = [];
      const indices: number[] = [];
      const faces = [{ triangleStart: 0, triangleCount: 2 * curved }];
      outline.forEach((a, k) => {
        const b = outline[(k + 1) % outline.length]!;
        if (k >= curved)
          faces.push({ triangleStart: indices.length / 3, triangleCount: 2 });
        const base = vertices.length / 3;
        vertices.push(
          ...[a[0], a[1], z0 - 1, b[0], b[1], z0 - 1],
          ...[b[0], b[1], z0 + 1, a[0], a[1], z0 + 1]
        );
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      });
      return {
        vertices: Float32Array.from(vertices),
        indices: Uint32Array.from(indices),
        faces,
        edges: []
      };
    };
    const curved: [number, number][] = [
      arc(-step),
      arc(0),
      arc(step),
      [120, -50],
      [-120, -50]
    ];
    // The same outline with its arc's middle on the chord: flat walls.
    const flat: [number, number][] = curved.map(([x, y], k) =>
      k === 1 ? [x, curved[0]![1]] : [x, y]
    );
    const n = { x: 0, y: 0, z: 1 };
    const frame = {
      direction: n,
      x: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 }
    };
    const outlineOf = (outline: [number, number][], facets: number) =>
      Array.from(
        clipBodyToSection(
          slab(outline, facets),
          { normal: n, depth: z0 },
          frame
        ).edgeStraightSided
      );
    expect(outlineOf(curved, 2)).toEqual([0]);
    expect(outlineOf(flat, 2)).toEqual([1]);
    // On a sheet's DXF or SVG save, the curve is noted; the flat one is not.
    const { direction: d } = DRAWING_VIEW_FRAMES.top;
    const noteOf = (outline: [number, number][]) => {
      const view = {
        viewId: 'dvw_slab' as DrawingViewId,
        orientation: 'top' as const,
        bodyIds: ['body_slab' as BodyId],
        centerMm: { x: 150, y: 120 },
        hiddenLines: false
      };
      const projection = projectView({
        orientation: 'top',
        hiddenLines: false,
        bodies: [
          {
            ...slab(outline, 2),
            clip: { normal: d, depth: d.z * z0 }
          }
        ]
      });
      const page = composeSheetPage(
        {
          sheetId: 'dsht_slab' as DrawingSheetId,
          name: 'Sheet 1',
          paper: { size: 'A4', orientation: 'landscape' },
          scale: { numerator: 1, denominator: 1 },
          projectionAngle: 'third',
          titleBlock: {},
          source: { fingerprint: 'v1:test' },
          views: [view],
          annotations: []
        },
        [{ view, projection }],
        { projectName: 'Slab', units: 'mm' }
      );
      return sheetExportCurvesNote(page, 'dxf');
    };
    expect(noteOf(curved)).toBe(` ${SAMPLED_CURVES_NOTE}`);
    expect(noteOf(flat)).toBe('');
  });

  it('never takes a welded crossing’s shift for a bend on a flat face (#3021 review)', () => {
    // A float64 prism 1 µm tall whose first corners lie 0.1 µm apart, so
    // their crossings weld into one at the first's place: the flat wall
    // from (0, 0) to (10, 0) then seems to bend 0.05 µm at its diagonal.
    const outline: [number, number][] = [
      [-1e-7, -10],
      [-1e-7, -1e-7],
      [0, 0],
      [10, 0],
      [10, -10]
    ];
    const vertices: number[] = [];
    const indices: number[] = [];
    const faces: { triangleStart: number; triangleCount: number }[] = [];
    outline.forEach((a, k) => {
      const b = outline[(k + 1) % outline.length]!;
      faces.push({ triangleStart: indices.length / 3, triangleCount: 2 });
      const base = vertices.length / 3;
      vertices.push(
        ...[a[0], a[1], -5e-7, b[0], b[1], -5e-7],
        ...[b[0], b[1], 5e-7, a[0], a[1], 5e-7]
      );
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    });
    const n = { x: 0, y: 0, z: 1 };
    const clipped = clipBodyToSection(
      {
        vertices: Float64Array.from(vertices),
        indices: Uint32Array.from(indices),
        faces,
        edges: []
      },
      { normal: n, depth: 0 },
      { direction: n, x: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } }
    );
    expect(clipped.edges).toHaveLength(1);
    expect(Array.from(clipped.edgeStraightSided)).toEqual([1]);
  });

  it('keeps the plain bend test for every other line of a view with a mesh cut (#2877 review)', () => {
    const view = {
      viewId: 'dvw_mixed' as DrawingViewId,
      orientation: 'front' as const,
      bodyIds: [],
      centerMm: { x: 150, y: 120 },
      hiddenLines: false
    };
    const sheet: DrawingSheet = {
      sheetId: 'dsht_mixed' as DrawingSheetId,
      name: 'Sheet 1',
      paper: { size: 'A3', orientation: 'landscape' },
      scale: { numerator: 1, denominator: 1 },
      projectionAngle: 'third',
      titleBlock: {},
      source: { fingerprint: 'v1:test' },
      views: [view],
      annotations: []
    };
    // A mesh cut's rectangular outline and, beside it, the three-sample tip
    // of a nearly edge-on rim: one sharp turn.
    const rectangle = Float64Array.from([
      -150, -40, -120, -40, -120, -10, -150, -10, -150, -40
    ]);
    const tip = Float64Array.from(rimTip(1));
    const page = (visibleStraight?: Uint8Array) =>
      composeSheetPage(
        sheet,
        [
          {
            view,
            projection: {
              visible: [rectangle, tip],
              hidden: [],
              bounds: { minU: -150, minV: -40, maxU: 100, maxV: 10 },
              ...(visibleStraight ? { visibleStraight } : {})
            }
          }
        ],
        { projectName: 'Mixed', units: 'mm' }
      ).strokes.filter((stroke) => stroke.kind === 'visible');
    const [outline, rim] = page(Uint8Array.from([1, 0]));
    expect(outline!.sampled).toBeUndefined();
    expect(rim!.sampled).toBe(true);
    // A projection made before the flag was recorded: every line that
    // bends is taken as a curve.
    expect(page().every((stroke) => stroke.sampled)).toBe(true);
  });
});

/** Samples `-n…n` of a 100 mm rim at 100 per turn, seen 3° off edge-on. */
function rimTip(n: number): number[] {
  const tip: number[] = [];
  for (let k = -n; k <= n; k += 1) {
    const t = (2 * Math.PI * k) / 100;
    tip.push(
      100 * Math.cos(t),
      100 * Math.sin((3 * Math.PI) / 180) * Math.sin(t)
    );
  }
  return tip;
}
