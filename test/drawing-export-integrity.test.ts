import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  normalizeDocument
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  DRAWING_VIEW_FRAMES,
  drawingPaperMm,
  toUserId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type EdgeCurve,
  type EdgeTopology,
  type ProjectDocument
} from '@openzcad/shared';
import {
  bodySilhouettes,
  HIDDEN_CURVE_CIRCLE,
  HIDDEN_CURVE_LINE,
  projectedCurveClasses,
  sameProjectedCurves,
  triangleSag,
  projectView,
  type ProjectionBodyInput,
  type ViewProjection
} from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  composeSheetPage,
  joinHiddenRuns,
  sectionCaption,
  sectionNoteRefusal,
  SECTION_APPROXIMATE_NOTE,
  SHEET_HIDDEN_DASH_MM,
  sheetBoxOnPaper,
  sheetMarksOnPaper,
  textWidthMm,
  titleBlockBox,
  viewPageBox,
  viewPlacementIssue,
  type ComposedView,
  type HiddenCurvesOnPaper,
  type SheetPage
} from '../apps/web/src/lib/drawing/sheetPage';
import {
  sheetPageToDxf,
  sheetPageToPdf,
  sheetPageToSvg
} from '../apps/web/src/lib/drawing/sheetExport';
import {
  composeSheetAnnotations,
  resolveSheetAnnotations
} from '../apps/web/src/lib/drawing/annotations';
import {
  sheetFailedBodies,
  sheetSourceFailureMessage
} from '../apps/web/src/lib/drawing/sourceFailure';

/**
 * Drawing export integrity: an exported sheet says what its paper says.
 * Every annotation the sheet lists prints whole or the export refuses
 * (#2166); hidden edges print dashed however finely hidden-line removal cut
 * them (#2073); a section cut from the tessellation says so on the paper
 * (#2110); and a sheet of a model that failed to rebuild names the failure
 * (#2382). Each is read back out of the SVG, PDF and DXF the writers make.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

function svgTexts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
}

/** The elements of one stroke kind's SVG group. */
function svgGroup(svg: string, kind: string): string[] {
  const group = new RegExp(`<g class="${kind}"[^>]*>([\\s\\S]*?)</g>`).exec(
    svg
  );
  return group
    ? [...group[1]!.matchAll(/<(polyline|polygon)[^>]*\/>/g)].map((m) => m[0])
    : [];
}

function svgPoints(element: string): [number, number][] {
  const points = /points="([^"]*)"/.exec(element)![1]!;
  return points
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split(',').map(Number) as [number, number]);
}

function perimeter(points: [number, number][], closed: boolean): number {
  let length = 0;
  const path = closed ? [...points, points[0]!] : points;
  for (let i = 1; i < path.length; i += 1)
    length += Math.hypot(
      path[i]![0] - path[i - 1]![0],
      path[i]![1] - path[i - 1]![1]
    );
  return length;
}

/** The PDF content stream's paths drawn under the hidden-line dash. */
function pdfHiddenPaths(pdf: string): string[] {
  const lines = pdf.split('\n');
  // 3 mm and 1.5 mm in points: SHEET_HIDDEN_DASH_MM.
  const start = lines.findIndex((line) => line === '[8.504 4.252] 0 d');
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/ w$/.test(line) || / d$/.test(line) || line.startsWith('BT')) break;
    if (/ [sS]$/.test(line)) out.push(line);
  }
  return out;
}

/** The DXF's entities: their type and group-code values. */
function dxfEntities(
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
      continue;
    }
    const groups = out.at(-1)?.groups;
    if (groups) groups.set(code, [...(groups.get(code) ?? []), value]);
  }
  return out;
}

function dxfTexts(dxf: string): string[] {
  return dxfEntities(dxf)
    .filter((entity) => entity.type === 'TEXT')
    .map((entity) => entity.groups.get(1)![0]!);
}

function pdfText(page: SheetPage, title: string): string {
  return new TextDecoder('latin1').decode(sheetPageToPdf(page, title));
}

const sheetId = 'dsht_integrity' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;
const sectionId = 'dvw_section' as DrawingViewId;

function view(
  viewId: DrawingViewId,
  orientation: DrawingView['orientation'],
  extra: Partial<DrawingView> = {}
): DrawingView {
  return {
    viewId,
    orientation,
    bodyIds: [],
    centerMm: { x: 120, y: 150 },
    hiddenLines: true,
    ...extra
  };
}

function sheetOf(views: DrawingView[]): DrawingSheet {
  return {
    sheetId,
    name: 'Integrity',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views
  };
}

/** A square outline, `half` either side of the origin, as one polyline. */
function square(half: number): Float64Array {
  return Float64Array.from([
    -half,
    -half,
    half,
    -half,
    half,
    half,
    -half,
    half,
    -half,
    -half
  ]);
}

describe('hidden edges export as hidden (#2073)', () => {
  /**
   * A Ø14 hidden port as hidden-line removal hands it over on a real
   * housing: its 120 chords each cut in two, and more than a third of the
   * pieces repeated backwards (the edge, and the bore's silhouette along
   * it) — 373 polylines, every one shorter than a 3 mm dash.
   */
  function fragmentedPort(): Float64Array[] {
    const n = 120;
    const r = 7;
    const at = (i: number) => {
      const a = (2 * Math.PI * i) / n;
      return [r * Math.cos(a), r * Math.sin(a)] as const;
    };
    const pieces: Float64Array[] = [];
    for (let i = 0; i < n; i += 1) {
      const [x0, y0] = at(i);
      const [x1, y1] = at(i + 1);
      const mx = (x0 + x1) / 2;
      const my = (y0 + y1) / 2;
      pieces.push(Float64Array.from([x0, y0, mx, my]));
      pieces.push(Float64Array.from([mx, my, x1, y1]));
    }
    const repeated = pieces
      .filter((_, index) => index % 2 === 0 || index % 5 === 0)
      .slice(0, 133)
      .map((piece) =>
        Float64Array.from([piece[2]!, piece[3]!, piece[0]!, piece[1]!])
      );
    return [...pieces, ...repeated];
  }

  function portPage(hidden: Float64Array[]): SheetPage {
    const left = view(frontId, 'left');
    const projection: ViewProjection = {
      visible: [square(30)],
      hidden,
      bounds: { minU: -30, minV: -30, maxU: 30, maxV: 30 }
    };
    return composeSheetPage(sheetOf([left]), [{ view: left, projection }], {
      projectName: 'Housing',
      units: 'mm'
    });
  }

  it('draws a finely cut hidden circle as one dashed run in SVG, PDF and DXF', () => {
    const pieces = fragmentedPort();
    expect(pieces).toHaveLength(373);
    expect(
      pieces.every(
        (piece) => Math.hypot(piece[2]! - piece[0]!, piece[3]! - piece[1]!) < 3
      )
    ).toBe(true);
    const page = portPage(pieces);

    const svg = sheetPageToSvg(page, 'Integrity');
    expect(svg).toContain('<g class="hidden"');
    expect(svg).toMatch(/<g class="hidden"[^>]*stroke-dasharray="3 1.5"/);
    const hidden = svgGroup(svg, 'hidden');
    // One closed run, the circle's whole circumference: the dash pattern
    // runs on around it, leaving gaps a reader sees.
    expect(hidden).toHaveLength(1);
    expect(hidden[0]).toMatch(/^<polygon /);
    const length = perimeter(svgPoints(hidden[0]!), true);
    expect(length).toBeCloseTo(2 * 7 * 120 * Math.sin(Math.PI / 120), 2);
    expect(length / (3 + 1.5)).toBeGreaterThan(9);
    // Every chord once: no repeated piece restarts the pattern on top.
    expect(svgPoints(hidden[0]!)).toHaveLength(240);

    const pdf = pdfText(page, 'Integrity');
    const paths = pdfHiddenPaths(pdf);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/ s$/);

    const dxf = sheetPageToDxf(page);
    const hiddenEntities = dxfEntities(dxf).filter(
      (entity) =>
        entity.type === 'POLYLINE' && entity.groups.get(8)?.[0] === 'HIDDEN'
    );
    expect(hiddenEntities).toHaveLength(1);
  });

  it('keeps hidden runs that do not meet apart, and visible lines as drawn', () => {
    const page = portPage([
      Float64Array.from([-10, -10, -5, -10]),
      Float64Array.from([-5, -10, -5, -5]),
      Float64Array.from([5, 5, 10, 5]),
      Float64Array.from([5, 5, 10, 5])
    ]);
    const svg = sheetPageToSvg(page, 'Integrity');
    const hidden = svgGroup(svg, 'hidden');
    // The two edges of the corner stay two runs; the far piece, drawn
    // twice, is once.
    expect(hidden).toHaveLength(3);
    expect(hidden.map((element) => svgPoints(element).length)).toEqual([
      2, 2, 2
    ]);
    expect(svgGroup(svg, 'visible')).toHaveLength(1);
  });

  it('never joins two edges that only share a corner', () => {
    // A 3.2 mm hidden edge, then a 0.9 mm one square to it. As one run the
    // 3 mm dash ends on the first and its 1.5 mm gap swallows the second.
    const corner = [
      [0, 0, 3.2, 0],
      [3.2, 0, 3.2, 0.9]
    ];
    expect(joinHiddenRuns(corner)).toEqual([
      { points: [0, 0, 3.2, 0], closed: false },
      { points: [3.2, 0, 3.2, 0.9], closed: false }
    ]);
    const page = portPage(corner.map((line) => Float64Array.from(line)));
    const hidden = svgGroup(sheetPageToSvg(page, 'Integrity'), 'hidden').map(
      (element) => perimeter(svgPoints(element), false)
    );
    expect(hidden).toHaveLength(2);
    expect(hidden[0]).toBeCloseTo(3.2, 9);
    expect(hidden[1]).toBeCloseTo(0.9, 9);
    // A sharp corner on a loop is where its run starts and ends.
    expect(
      joinHiddenRuns([
        [5, 5, 6, 5],
        [6, 5, 6, 6],
        [6, 6, 5, 5]
      ])
    ).toEqual([
      { points: [5, 5, 6, 5], closed: false },
      { points: [6, 5, 6, 6], closed: false },
      { points: [6, 6, 5, 5], closed: false }
    ]);
    // The coarsest tessellation's chords (0.24 rad apart) still join.
    const arc = [0, 1, 2, 3].map((i) => [
      Math.cos(0.24 * i),
      Math.sin(0.24 * i),
      Math.cos(0.24 * (i + 1)),
      Math.sin(0.24 * (i + 1))
    ]);
    expect(joinHiddenRuns(arc)).toHaveLength(1);
  });

  it('measures the joining tolerance along the line between the ends', () => {
    // 0.8 µm on each axis is 1.13 µm apart: not one point.
    expect(
      joinHiddenRuns([
        [0, 0, 1, 0],
        [1.0008, 0.0008, 2, 0]
      ])
    ).toHaveLength(2);
    expect(
      joinHiddenRuns([
        [0, 0, 1, 0],
        [1.0007, 0.0007, 2, 0]
      ])
    ).toHaveLength(1);
  });

  it('joins pieces end to end, stops at branches and keeps the same order', () => {
    // A 36-sided ring: every joint turns 10 degrees, so it is one loop.
    const ring = Array.from({ length: 36 }, (_, i) => {
      const at = (k: number) => [
        5 + Math.cos((Math.PI * k) / 18),
        5 + Math.sin((Math.PI * k) / 18)
      ];
      return [...at(i), ...at(i + 1)];
    });
    const lines = [[0, 0, 1, 0], [1, 0, 2, 0], [1, 0, 1, 1], ...ring];
    const runs = joinHiddenRuns(lines);
    expect(runs.slice(0, 3)).toEqual([
      { points: [0, 0, 1, 0], closed: false },
      { points: [1, 0, 2, 0], closed: false },
      { points: [1, 0, 1, 1], closed: false }
    ]);
    expect(runs).toHaveLength(4);
    expect(runs[3]!.closed).toBe(true);
    expect(runs[3]!.points).toHaveLength(72);
    expect(runs[3]!.points.slice(0, 2)).toEqual([6, 5]);
    expect(joinHiddenRuns(lines)).toEqual(runs);
    // Ends a micron apart are one point; a piece of no length is none.
    expect(
      joinHiddenRuns([
        [0, 0, 1, 0],
        [1.0004, 0.0004, 2, 0],
        [3, 3, 3, 3]
      ])
    ).toEqual([{ points: [0, 0, 1, 0, 2, 0], closed: false }]);
  });

  /**
   * A circular rim sampled every 12 degrees, seen so nearly edge-on that it
   * projects to a 1.5 x 0.3 mm ellipse: its 30 chords turn by up to 55
   * degrees at the ellipse's two ends, and the whole of it is as long as one
   * dash and its gap.
   */
  const rimPoint = (i: number): [number, number] => [
    0.75 * Math.cos((Math.PI * i) / 15),
    0.15 * Math.sin((Math.PI * i) / 15)
  ];
  const rimChords = Array.from({ length: 30 }, (_, i) => [
    ...rimPoint(i),
    ...rimPoint(i + 1)
  ]);

  it('joins every piece of one projected edge, however sharply its projection turns', () => {
    const turns = rimChords.map((chord, i) => {
      const next = rimChords[(i + 1) % 30]!;
      const [ax, ay] = [chord[2]! - chord[0]!, chord[3]! - chord[1]!];
      const [bx, by] = [next[2]! - next[0]!, next[3]! - next[1]!];
      return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
    });
    expect(Math.max(...turns)).toBeGreaterThan((50 * Math.PI) / 180);
    // Handed over chord by chord, all of one edge: one closed run.
    const pieces = joinHiddenRuns(
      rimChords,
      rimChords.map(() => 7)
    );
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.closed).toBe(true);
    expect(pieces[0]!.points).toHaveLength(60);
    // Handed over whole, with no record of its edge: a polyline is one
    // edge's, and stays one run.
    const whole = joinHiddenRuns([
      Array.from({ length: 31 }, (_, i) => rimPoint(i)).flat()
    ]);
    expect(whole).toHaveLength(1);
    expect(whole[0]!.closed).toBe(true);
    expect(whole[0]!.points).toHaveLength(60);
    // Two pieces of one edge and a piece of another meeting them part-way:
    // the branch still ends the runs.
    expect(
      joinHiddenRuns(
        [
          [0, 0, 1, 0],
          [1, 0, 1, 1],
          [1, 0, 2, -1]
        ],
        [3, 3, 4]
      )
    ).toHaveLength(3);
  });

  it('joins two different edges only where the line carries straight on', () => {
    const corner = (degrees: number) => {
      const turn = (degrees * Math.PI) / 180;
      return [
        [0, 0, 4, 0],
        [4, 0, 4 + 4 * Math.cos(turn), 4 * Math.sin(turn)]
      ];
    };
    // A 15 degree corner is a corner: more than any smooth curve's chords
    // turn (0.24 rad, 13.75 degrees), whether or not the edges are known.
    expect(joinHiddenRuns(corner(15), [1, 2])).toHaveLength(2);
    expect(joinHiddenRuns(corner(15))).toHaveLength(2);
    // Two halves of one curve, split at a seam, still read as one line.
    expect(joinHiddenRuns(corner(13.7), [1, 2])).toHaveLength(1);
    // The same 15 degrees inside one edge is that edge's own shape.
    expect(joinHiddenRuns(corner(15), [5, 5])).toHaveLength(1);
  });

  it('carries each hidden line’s edge from the projection to the exported page', () => {
    // A 10 mm cube with a Ø1.5 rim inside it, tilted until the Front view
    // sees it as a 1.5 x 0.3 mm ellipse: wholly hidden.
    const corners = [
      [-5, -5, -5],
      [5, -5, -5],
      [5, 5, -5],
      [-5, 5, -5],
      [-5, -5, 5],
      [5, -5, 5],
      [5, 5, 5],
      [-5, 5, 5]
    ];
    const quads = [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [2, 3, 7, 6],
      [1, 2, 6, 5],
      [0, 4, 7, 3]
    ];
    const tilt = Math.sqrt(1 - 0.2 ** 2);
    const rim = Array.from({ length: 31 }, (_, i) => {
      const a = (Math.PI * (i % 30)) / 15;
      // Front looks along y: x across the page, z up it.
      return [
        0.75 * Math.cos(a),
        0.75 * Math.sin(a) * tilt,
        0.75 * Math.sin(a) * 0.2
      ];
    }).flat();
    const front = view(frontId, 'front');
    const projection = projectView({
      orientation: 'front',
      hiddenLines: true,
      bodies: [
        {
          vertices: Float64Array.from(corners.flat()),
          indices: Uint32Array.from(
            quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])
          ),
          edges: [
            rim,
            ...[
              [0, 1],
              [1, 2],
              [2, 3],
              [3, 0],
              [4, 5],
              [5, 6],
              [6, 7],
              [7, 4],
              [0, 4],
              [1, 5],
              [2, 6],
              [3, 7]
            ].map(([a, b]) => [...corners[a!]!, ...corners[b!]!])
          ]
        }
      ]
    });
    // One edge id per hidden line, and the rim's lines share one.
    expect(projection.hiddenSources).toHaveLength(projection.hidden.length);
    const rimLines = projection.hidden.flatMap((line, index) =>
      Math.abs(line[0]!) < 1 && Math.abs(line[1]!) < 1 ? [index] : []
    );
    expect(rimLines.length).toBeGreaterThan(0);
    expect(
      new Set(rimLines.map((index) => projection.hiddenSources![index])).size
    ).toBe(1);

    const page = composeSheetPage(
      sheetOf([front]),
      [{ view: front, projection }],
      {
        projectName: 'Rim',
        units: 'mm'
      }
    );
    // The rim alone lies within a millimetre of the view's centre (the SVG
    // counts y down the page).
    const a3 = drawingPaperMm({ size: 'A3', orientation: 'landscape' });
    const near = (points: [number, number][]) =>
      points.every(
        ([x, y]) =>
          Math.abs(x - 120) < 1 &&
          Math.min(Math.abs(y - 150), Math.abs(a3.height - y - 150)) < 1
      );
    const svgRim = svgGroup(sheetPageToSvg(page, 'Integrity'), 'hidden').filter(
      (element) => near(svgPoints(element))
    );
    // One closed dashed path, 3.2 mm round: not six solid slivers.
    expect(svgRim).toHaveLength(1);
    expect(svgRim[0]).toMatch(/^<polygon /);
    expect(svgPoints(svgRim[0]!)).toHaveLength(30);
    expect(perimeter(svgPoints(svgRim[0]!), true)).toBeGreaterThan(3);
    const drawn = page.strokes.filter(
      (stroke) =>
        stroke.kind === 'hidden' &&
        stroke.points.every((value, index) =>
          index % 2 === 0
            ? Math.abs(value - 120) < 1
            : Math.abs(value - 150) < 1
        )
    );
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.closed).toBe(true);
  });

  /** The length of a run, round to its start when it is closed. */
  function runLength(run: { points: number[]; closed: boolean }): number {
    const points: [number, number][] = [];
    for (let i = 0; i + 1 < run.points.length; i += 2)
      points.push([run.points[i]!, run.points[i + 1]!]);
    return perimeter(points, run.closed);
  }

  /** `count` chords of a circle about the origin, as one polyline. */
  function arc(
    radius: number,
    from: number,
    to: number,
    count: number,
    wobble = 0
  ): number[] {
    return Array.from({ length: count + 1 }, (_, k) => {
      const a = from + ((to - from) * k) / count;
      // Off the circle by as much as a kernel's approximated curve is.
      const r = radius + (k % count === 0 ? 0 : wobble * Math.sin(7 * k));
      return [r * Math.cos(a), r * Math.sin(a)];
    }).flat();
  }

  it('draws two edges that project onto one curve once', () => {
    // A radial port seen along its axis: its rim, and the saddle it cuts in
    // the bore, both on one Ø16 circle. The rim is 105 chords from the top;
    // the saddle is two edges, 127 and 196 chords the other way round, each
    // sampled at its own points and 0.7 µm off the circle here and there.
    const rim = arc(8, Math.PI / 2, Math.PI / 2 + 2 * Math.PI, 105);
    const quarter = arc(8, Math.PI / 2, 0, 127, 7e-4);
    const rest = arc(8, 2 * Math.PI, Math.PI / 2, 196, 7e-4);
    const runs = joinHiddenRuns([rim, quarter, rest], [14, 17, 18]);
    // One closed loop: the longest edge, whole.
    expect(runs).toHaveLength(1);
    expect(runs[0]!.closed).toBe(true);
    expect(runs[0]!.points).toHaveLength(2 * 105);
    expect(runLength(runs[0]!)).toBeCloseTo(
      2 * 8 * 105 * Math.sin(Math.PI / 105)
    );
    // Drawn in any order, it is the same loop.
    expect(joinHiddenRuns([quarter, rest, rim], [17, 18, 14])).toEqual(runs);
  });

  it('draws an edge that doubles back over itself once', () => {
    // The saddle seen from the side: out along a 100 degree arc in 60
    // chords and back along it in 47, as one edge.
    const out = arc(20, 0, 1.75, 60);
    const back = arc(20, 1.75, 0, 47, 5e-4);
    const runs = joinHiddenRuns([[...out, ...back.slice(2)]], [18]);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.closed).toBe(false);
    expect(runs[0]!.points).toEqual(out);
    expect(runLength(runs[0]!)).toBeCloseTo(20 * 1.75, 1);
  });

  /** Whether a closed run is a ring of this radius about the origin. */
  function isRing(run: { points: number[]; closed: boolean }, radius: number) {
    const { points } = run;
    for (let i = 0; i + 1 < points.length; i += 2)
      if (Math.abs(Math.hypot(points[i]!, points[i + 1]!) - radius) > 1e-4)
        return false;
    return run.closed;
  }

  /**
   * The curves of `joinHiddenRuns`: each line's, by index into `circles`,
   * each a circle `c + a·cos t + b·sin t` on the paper, about the origin
   * unless said.
   */
  function onCircles(
    classOf: number[],
    circles: {
      a: [number, number];
      b: [number, number];
      c?: [number, number];
    }[]
  ): HiddenCurvesOnPaper {
    return {
      classOf,
      shapes: circles.flatMap(({ a, b, c = [0, 0] }) => [
        HIDDEN_CURVE_CIRCLE,
        ...c,
        ...a,
        ...b
      ])
    };
  }
  const round = (radius: number) => ({
    a: [radius, 0] as [number, number],
    b: [0, radius] as [number, number]
  });

  it('keeps two curves a visible distance apart, however coarsely sampled', () => {
    // The inner and outer wall of a tube, half a millimetre apart on the
    // paper, in 30 chords each: either's chords sit 0.23 mm inside its
    // circle, more than the walls are apart.
    const outer = arc(42, 0, 2 * Math.PI, 30);
    const inner = arc(41.5, 0.1, 0.1 + 2 * Math.PI, 30);
    for (const curves of [
      undefined,
      onCircles([0, 1], [round(42), round(41.5)])
    ]) {
      const runs = joinHiddenRuns([outer, inner], [1, 2], undefined, curves);
      expect(runs).toHaveLength(2);
      // Each drawn whole, through the points the kernel gave it.
      expect(isRing(runs[0]!, 42)).toBe(true);
      expect(isRing(runs[1]!, 41.5)).toBe(true);
      expect(runs[0]!.points).toEqual(outer.slice(0, -2));
    }
  });

  it('draws the kernel’s own points, at any scale (#2439)', () => {
    // A Ø80 circle on the paper in 105 chords, as a Ø8 port at 10:1, and a
    // straight line: each drawn as sampled.
    const ring = arc(40, 0, 2 * Math.PI, 105);
    const [drawn] = joinHiddenRuns(
      [ring],
      [1],
      undefined,
      onCircles([0], [round(40)])
    );
    expect(isRing(drawn!, 40)).toBe(true);
    expect(drawn!.points).toEqual(ring.slice(0, -2));
    expect(joinHiddenRuns([[0, 0, 50, 0]], [1])).toEqual([
      { points: [0, 0, 50, 0], closed: false }
    ]);
  });

  it('keeps concentric rings apart that the hidden pen would print as two (#2439)', () => {
    // Ø20 and Ø20.2 rings, 0.1 mm apart, in 27 chords each: every chord
    // sits up to 0.07 mm inside its circle, so the two pass within half
    // the default pen of each other. They are two edges, and two rings.
    const outer = arc(10.1, 0, 2 * Math.PI, 27);
    const inner = arc(10, 0, 2 * Math.PI, 27);
    const runs = joinHiddenRuns([outer, inner], [1, 2]);
    expect(runs).toHaveLength(2);
    expect(isRing(runs[0]!, 10.1)).toBe(true);
    expect(isRing(runs[1]!, 10)).toBe(true);
    // Ø20.0 and Ø20.1, 0.05 mm apart, in 27 chords 0.067 mm inside them:
    // still two, whether or not their circles are known.
    const wide = arc(10.05, 0, 2 * Math.PI, 27);
    const narrow = arc(10, 0, 2 * Math.PI, 27);
    expect(10 * (1 - Math.cos(Math.PI / 27))).toBeGreaterThan(0.05);
    for (const curves of [
      undefined,
      onCircles([0, 1], [round(10.05), round(10)])
    ]) {
      const rings = joinHiddenRuns([wide, narrow], [1, 2], undefined, curves);
      expect(rings).toHaveLength(2);
      expect(isRing(rings[0]!, 10.05)).toBe(true);
      expect(isRing(rings[1]!, 10)).toBe(true);
    }
    // So on a 10:1 sheet of Ø2.0 and Ø2.01 rings, sampled as the kernel
    // samples them in the model.
    const front = view(frontId, 'front');
    const projection: ViewProjection = {
      visible: [],
      hidden: [
        Float64Array.from(arc(1.005, 0, 2 * Math.PI, 27)),
        Float64Array.from(arc(1, 0, 2 * Math.PI, 27))
      ],
      hiddenSources: Uint32Array.from([1, 2]),
      bounds: { minU: -1.1, minV: -1.1, maxU: 1.1, maxV: 1.1 }
    };
    const enlarged: DrawingSheet = {
      ...sheetOf([front]),
      scale: { numerator: 10, denominator: 1 }
    };
    const drawn = composeSheetPage(enlarged, [{ view: front, projection }], {
      projectName: 'Rings',
      units: 'mm'
    }).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(drawn).toHaveLength(2);
    expect(drawn.every((stroke) => stroke.closed)).toBe(true);
  });

  it('keeps concentric rings apart whose gap is under their chords’ sag (#2439)', () => {
    // Ø40 and Ø40.2 rings on the paper, 0.1 mm apart, in 30 aligned chords
    // each: every chord sits 0.11 mm inside its circle, more than the gap,
    // and within half the default 0.25 mm pen. Two edges, two rings.
    const outer = arc(20.1, 0, 2 * Math.PI, 30);
    const inner = arc(20, 0, 2 * Math.PI, 30);
    expect(20 * (1 - Math.cos(Math.PI / 30))).toBeGreaterThan(0.1);
    const runs = joinHiddenRuns([outer, inner], [1, 2]);
    expect(runs).toHaveLength(2);
    expect(isRing(runs[0]!, 20.1)).toBe(true);
    expect(isRing(runs[1]!, 20)).toBe(true);
    // So on the page, with the sheet's default pen.
    const front = view(frontId, 'front');
    const projection: ViewProjection = {
      visible: [],
      hidden: [Float64Array.from(outer), Float64Array.from(inner)],
      hiddenSources: Uint32Array.from([1, 2]),
      bounds: { minU: -21, minV: -21, maxU: 21, maxV: 21 }
    };
    const hidden = composeSheetPage(
      sheetOf([front]),
      [{ view: front, projection }],
      { projectName: 'Rings', units: 'mm' }
    ).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(hidden).toHaveLength(2);
  });

  it('keeps concentric rims of two circles apart at 1:5, 15 µm apart on the paper (#2439)', () => {
    // Ø50.00 and Ø50.15 rims at 1:5: Ø10 and Ø10.03 on the paper, 15 µm
    // apart, in 27 aligned chords that sit 67 µm inside them, under the
    // default 0.25 mm pen. Two circles in space: two loops.
    const front = view(frontId, 'front');
    const rims = [25, 25.075];
    const projection: ViewProjection = {
      visible: [],
      hidden: rims.map((radius) =>
        Float64Array.from(arc(radius, 0, 2 * Math.PI, 27))
      ),
      hiddenSources: Uint32Array.from([1, 2]),
      hiddenCurves: Int32Array.from([0, 1]),
      hiddenCurveShapes: Float64Array.from(
        rims.flatMap((radius) => [
          HIDDEN_CURVE_CIRCLE,
          0,
          0,
          radius,
          0,
          0,
          radius
        ])
      ),
      bounds: { minU: -26, minV: -26, maxU: 26, maxV: 26 }
    };
    const sheet: DrawingSheet = {
      ...sheetOf([front]),
      scale: { numerator: 1, denominator: 5 }
    };
    const hidden = composeSheetPage(sheet, [{ view: front, projection }], {
      projectName: 'Rims',
      units: 'mm'
    }).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(hidden).toHaveLength(2);
    expect(hidden.every((stroke) => stroke.closed)).toBe(true);
    const radii = hidden.map((stroke) =>
      Math.hypot(stroke.points[0]! - 120, stroke.points[1]! - 150)
    );
    expect(radii[0]).toBeCloseTo(5, 6);
    expect(radii[1]).toBeCloseTo(5.015, 6);
  });

  it('draws one circle once by the curve it lies on, at any scale (#2439)', () => {
    // One Ø40 circle sampled by two edges in 30 chords half a chord out of
    // step: each passes 0.11 mm from the other's chords. Known to be one
    // circle, it is drawn once.
    const step = Math.PI / 15;
    const first = arc(20, 0, 2 * Math.PI, 30);
    const second = arc(20, step / 2, step / 2 + 2 * Math.PI, 30);
    const once = joinHiddenRuns(
      [first, second],
      [1, 2],
      undefined,
      onCircles([0, 0], [round(20)])
    );
    expect(once).toHaveLength(1);
    expect(isRing(once[0]!, 20)).toBe(true);
    expect(once[0]!.points).toEqual(first.slice(0, -2));
    // With nothing known of them, 0.11 mm apart is two lines, not two
    // samplings of one place; and so is a second circle 0.05 mm out.
    expect(joinHiddenRuns([first, second], [1, 2])).toHaveLength(2);
    const out = arc(20.05, step / 2, step / 2 + 2 * Math.PI, 30);
    expect(
      joinHiddenRuns(
        [first, out],
        [1, 2],
        undefined,
        onCircles([0, 1], [round(20), round(20.05)])
      )
    ).toHaveLength(2);
    // 8 µm apart, lines on no known curve coincide, unless the sheet's
    // hidden pen is finer than twice that, when they are two on the paper.
    const near = [
      [0, 0, 10, 0],
      [0, 0.008, 10, 0.008]
    ];
    expect(joinHiddenRuns(near, [1, 2])).toHaveLength(1);
    expect(joinHiddenRuns(near, [1, 2], 0.015)).toHaveLength(2);
    // The page reads the pen from the sheet's format.
    const front = view(frontId, 'front');
    const projection: ViewProjection = {
      visible: [],
      hidden: near.map((line) => Float64Array.from(line)),
      hiddenSources: Uint32Array.from([1, 2]),
      bounds: { minU: -20, minV: -20, maxU: 20, maxV: 20 }
    };
    const hiddenOf = (sheet: DrawingSheet) =>
      composeSheetPage(sheet, [{ view: front, projection }], {
        projectName: 'Pen',
        units: 'mm'
      }).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(hiddenOf(sheetOf([front]))).toHaveLength(1);
    const thin: DrawingSheet = {
      ...sheetOf([front]),
      format: { lineWidthsMm: { hidden: 0.015 } }
    };
    expect(hiddenOf(thin)).toHaveLength(2);
  });

  it('draws two samplings of one projected ellipse as one loop, with no fragment (#2439)', () => {
    // An 80 × 16 mm ellipse on the paper (a Ø80 rim seen steeply), sampled
    // by two edges in 55 chords each, half a chord out of step. Near its
    // ends the two sets of chords lie far apart; they are still one curve.
    const ellipse = (from: number, count: number) =>
      Array.from({ length: count + 1 }, (_, k) => {
        const t = from + (2 * Math.PI * k) / count;
        return [120 + 40 * Math.cos(t), 150 + 8 * Math.sin(t)];
      }).flat();
    const step = (2 * Math.PI) / 55;
    const first = ellipse(0, 55);
    const second = ellipse(step / 2, 55);
    const curves = onCircles(
      [0, 0],
      [{ c: [120, 150], a: [40, 0], b: [0, 8] }]
    );
    const runs = joinHiddenRuns([first, second], [1, 2], undefined, curves);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.closed).toBe(true);
    expect(runs[0]!.points).toEqual(first.slice(0, -2));
    // So on the page, from the projection's own record of the curve.
    const front = view(frontId, 'front');
    const projection: ViewProjection = {
      visible: [],
      hidden: [first, second].map((line) =>
        Float64Array.from(line, (value, i) => value - (i % 2 ? 150 : 120))
      ),
      hiddenSources: Uint32Array.from([1, 2]),
      hiddenCurves: Int32Array.from([0, 0]),
      hiddenCurveShapes: Float64Array.from([
        HIDDEN_CURVE_CIRCLE,
        0,
        0,
        40,
        0,
        0,
        8
      ]),
      bounds: { minU: -40, minV: -8, maxU: 40, maxV: 8 }
    };
    const hidden = composeSheetPage(
      sheetOf([front]),
      [{ view: front, projection }],
      { projectName: 'Ellipse', units: 'mm' }
    ).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(hidden).toHaveLength(1);
    expect(hidden[0]!.closed).toBe(true);
  });

  it('draws a rim seen edge-on once, its near half over its far one (#2439)', () => {
    // A Ø20 rim seen edge-on: a 20 mm line, out along its near half and
    // back along its far one in chords at their own points.
    const near = arc(10, 0, Math.PI, 20).map((value, i) => (i % 2 ? 0 : value));
    const far = arc(10, Math.PI, 2 * Math.PI, 17).map((value, i) =>
      i % 2 ? 0 : value
    );
    const runs = joinHiddenRuns(
      [near, far],
      [1, 2],
      undefined,
      onCircles([0, 0], [{ a: [10, 0], b: [0, 0] }])
    );
    expect(runs).toHaveLength(1);
    expect(runLength(runs[0]!)).toBeCloseTo(20, 6);
  });

  it('composes a dense hole pattern’s hidden lines as fast as its visible ones (#2439)', () => {
    // An A3 sheet of a plate with a 20 × 20 pattern of stepped bores, three
    // hidden rims each (Ø10, Ø7 and Ø4), in the chords the kernel gives a
    // display mesh (0.24 rad, finer on the larger rims), each a circle of
    // its own. Drawn hidden they must cost no more than the same lines
    // drawn as plain visible strokes, as every sheet drew them before.
    const front = view(frontId, 'front');
    const hidden: Float64Array[] = [];
    const shapes: number[] = [];
    for (let i = 0; i < 20; i += 1)
      for (let j = 0; j < 20; j += 1)
        for (const [radius, chords] of [
          [5, 106],
          [3.5, 90],
          [2, 64]
        ] as const) {
          const [cx, cy] = [-114 + 12 * i, -114 + 12 * j];
          hidden.push(
            Float64Array.from(
              arc(radius, 0, 2 * Math.PI, chords).map(
                (value, k) => value + (k % 2 ? cy : cx)
              )
            )
          );
          shapes.push(HIDDEN_CURVE_CIRCLE, cx, cy, radius, 0, 0, radius);
        }
    const bounds = { minU: -125, minV: -125, maxU: 125, maxV: 125 };
    const asHidden: ViewProjection = {
      visible: [],
      hidden,
      hiddenSources: Uint32Array.from(hidden, (_, index) => index),
      hiddenCurves: Int32Array.from(hidden, (_, index) => index),
      hiddenCurveShapes: Float64Array.from(shapes),
      bounds
    };
    // And with one silhouette on no named curve beside the first bore: only
    // the rims it comes near are looked at for it.
    const silhouette = Float64Array.from([-106, -120, -106, -108]);
    const withSilhouette: ViewProjection = {
      ...asHidden,
      hidden: [...hidden, silhouette],
      hiddenSources: Uint32Array.from([...hidden, silhouette], (_, i) => i),
      hiddenCurves: Int32Array.from([...hidden, silhouette], (_, i) =>
        i < hidden.length ? i : -1
      )
    };
    const plate: DrawingSheet = {
      ...sheetOf([front]),
      scale: { numerator: 1, denominator: 2 }
    };
    const asVisible: ViewProjection = { visible: hidden, hidden: [], bounds };
    const timed = (projection: ViewProjection) => {
      let best = Infinity;
      let page: SheetPage | undefined;
      for (let run = 0; run < 9; run += 1) {
        const start = performance.now();
        page = composeSheetPage(plate, [{ view: front, projection }], {
          projectName: 'Plate',
          units: 'mm'
        });
        best = Math.min(best, performance.now() - start);
      }
      return { best, page: page! };
    };
    const visible = timed(asVisible);
    const drawn = timed(asHidden);
    expect(
      drawn.page.strokes.filter((stroke) => stroke.kind === 'hidden')
    ).toHaveLength(1200);
    expect(drawn.best).toBeLessThanOrEqual(1.5 * visible.best + 10);
    const beside = timed(withSilhouette);
    expect(
      beside.page.strokes.filter((stroke) => stroke.kind === 'hidden')
    ).toHaveLength(1201);
    expect(beside.best).toBeLessThanOrEqual(1.5 * visible.best + 10);
    // And with each rim twice, a bore's two ends one over the other on one
    // drawn circle, its second sampling half a chord on: each drawn once.
    const rims: readonly (readonly [number, number])[] = [
      [5, 106],
      [3.5, 90],
      [2, 64]
    ];
    const twice = hidden.map((_, index) => {
      const [radius, chords] = rims[index % 3]!;
      const step = Math.PI / chords;
      const [cx, cy] = [shapes[index * 7 + 1]!, shapes[index * 7 + 2]!];
      return Float64Array.from(
        arc(radius, step, step + 2 * Math.PI, chords).map(
          (value, k) => value + (k % 2 ? cy : cx)
        )
      );
    });
    const both = [...hidden, ...twice];
    const asPairs: ViewProjection = {
      visible: [],
      hidden: both,
      hiddenSources: Uint32Array.from(both, (_, index) => index),
      hiddenCurves: Int32Array.from(both, (_, index) => index % hidden.length),
      hiddenCurveShapes: Float64Array.from(shapes),
      bounds
    };
    // And 400 hidden 90 mm edges at distinct depths, 0.3 µm apart in the
    // view: classed and drawn, 400 lines, at the cost of drawing them.
    const edges = Array.from({ length: 400 }, (_, i) => [
      -45,
      i,
      3e-4 * i,
      45,
      i,
      3e-4 * i
    ]);
    const parallel = (): ViewProjection => {
      const classes = projectedCurveClasses(
        edges.map((points) => ({ points, curve: { type: 'LINE' } })),
        DRAWING_VIEW_FRAMES.front,
        90
      );
      return {
        visible: [],
        hidden: edges.map(([u0, , v0, u1, , v1]) =>
          Float64Array.from([u0!, v0!, u1!, v1!])
        ),
        hiddenSources: Uint32Array.from(edges, (_, i) => i),
        hiddenCurves: classes.classOf,
        hiddenCurveShapes: classes.shapes,
        hiddenCurveTolerance: 9e-5,
        bounds
      };
    };
    const flat = timed({
      visible: edges.map(([u0, , v0, u1, , v1]) =>
        Float64Array.from([u0!, v0!, u1!, v1!])
      ),
      hidden: [],
      bounds
    });
    let classedBest = Infinity;
    let classedPage: SheetPage | undefined;
    for (let run = 0; run < 9; run += 1) {
      const start = performance.now();
      classedPage = composeSheetPage(
        plate,
        [{ view: front, projection: parallel() }],
        { projectName: 'Plate', units: 'mm' }
      );
      classedBest = Math.min(classedBest, performance.now() - start);
    }
    expect(
      classedPage!.strokes.filter((stroke) => stroke.kind === 'hidden')
    ).toHaveLength(400);
    expect(classedBest).toBeLessThanOrEqual(1.5 * flat.best + 10);
    // And 2 × 10,000 one-millimetre edges, one band running at θ just over
    // 0 and one at θ just under π, apart in offset: nothing to join across
    // the wrap, found without trying every pair. Twice as many edges take
    // a little over twice as long (n log n), never four times (every
    // pair).
    const band = (count: number, y0: number, rise: number) =>
      Array.from({ length: count }, (_, i) =>
        Float64Array.from([
          0,
          y0 + (0.01 * i * 10000) / count,
          1,
          y0 + (0.01 * i * 10000) / count + rise
        ])
      );
    const wrapped = (count: number) => {
      const wrapLines = [...band(count, -110, 1e-7), ...band(count, 10, -1e-7)];
      return timed({
        visible: [],
        hidden: wrapLines,
        hiddenSources: Uint32Array.from(wrapLines, (_, i) => i),
        hiddenCurves: Int32Array.from(wrapLines, (_, i) => i),
        hiddenCurveShapes: Float64Array.from(
          wrapLines.flatMap(() => [HIDDEN_CURVE_LINE, 0, 0, 1, 0, 0, 0])
        ),
        hiddenCurveTolerance: 1e-3,
        bounds
      });
    };
    const half = wrapped(5000);
    const whole = wrapped(10000);
    expect(
      whole.page.strokes.filter((stroke) => stroke.kind === 'hidden')
    ).toHaveLength(20000);
    expect(whole.best).toBeLessThanOrEqual(3.2 * half.best + 10);
    const pairsVisible = timed({ visible: both, hidden: [], bounds });
    const pairs = timed(asPairs);
    expect(
      pairs.page.strokes.filter((stroke) => stroke.kind === 'hidden')
    ).toHaveLength(1200);
    expect(pairs.best).toBeLessThanOrEqual(1.5 * pairsVisible.best + 10);
  });

  it('draws two straight edges on one line once, over the length either covers (#2439)', () => {
    // Two hidden slot edges, 5 apart in depth, seen from the front: on the
    // paper both run along y = 0, one over 0–100 and one over 2–99. Drawn
    // twice, the second's dashes fill the first's gaps.
    const edges = [
      [0, 0, 0, 100, 0, 0],
      [2, 5, 0, 99, 5, 0]
    ];
    const { classOf, shapes } = projectedCurveClasses(
      edges.map((points) => ({ points, curve: { type: 'LINE' } })),
      DRAWING_VIEW_FRAMES.front,
      100
    );
    // Two lines in space; the sheet finds them one on the paper.
    expect([...classOf]).toEqual([0, 1]);
    const front = view(frontId, 'front');
    const page = (hidden: number[][], curves: Int32Array) =>
      composeSheetPage(
        sheetOf([front]),
        [
          {
            view: front,
            projection: {
              visible: [],
              hidden: hidden.map((line) => Float64Array.from(line)),
              hiddenSources: Uint32Array.from([1, 2]),
              hiddenCurves: curves,
              hiddenCurveShapes: shapes,
              bounds: { minU: 0, minV: -1, maxU: 100, maxV: 1 }
            }
          }
        ],
        { projectName: 'Slot', units: 'mm' }
      ).strokes.filter((stroke) => stroke.kind === 'hidden');
    const once = page(
      [
        [0, 0, 100, 0],
        [2, 0, 99, 0]
      ],
      Int32Array.from(classOf)
    );
    expect(once).toHaveLength(1);
    expect(
      Math.hypot(
        once[0]!.points[2]! - once[0]!.points[0]!,
        once[0]!.points[3]! - once[0]!.points[1]!
      )
    ).toBeCloseTo(100, 9);
    // One reaching past the other carries the line on, drawn once.
    const longer = page(
      [
        [0, 0, 60, 0],
        [40, 0, 100, 0]
      ],
      Int32Array.from(classOf)
    );
    expect(longer).toHaveLength(1);
    // One stroke, end to end, along the line.
    expect(longer[0]!.points).toHaveLength(4);
    // Parallel lines 50 µm apart on the paper are two.
    const apart = projectedCurveClasses(
      [
        [0, 0, 0, 100, 0, 0],
        [2, 5, 0.05, 99, 5, 0.05]
      ].map((points) => ({ points, curve: { type: 'LINE' } })),
      DRAWING_VIEW_FRAMES.front,
      100
    );
    expect([...apart.classOf]).toEqual([0, 1]);
  });

  it('keeps a named run of chords shorter than a join whole beside a silhouette (#2439)', () => {
    // A straight hidden run in 100 chords of 0.75 µm, on a named line, and
    // an unrelated silhouette 1 mm off whose padded bounds meet it.
    const run = Array.from({ length: 101 }, (_, k) => [k * 7.5e-4, 0]).flat();
    const silhouette = [0, 1, 1, 1];
    const runs = joinHiddenRuns([run, silhouette], [1, 2], undefined, {
      classOf: [0, -1],
      shapes: [HIDDEN_CURVE_LINE, 0, 0, 1, 0, 0, 0]
    });
    expect(runs).toHaveLength(2);
    const straight = runs.find((drawn) => drawn.points[1] === 0)!;
    expect(straight.points[0]).toBe(0);
    expect(straight.points.at(-2)).toBeCloseTo(0.075, 12);
  });

  it('draws collinear pieces once whatever bridges them (#2439)', () => {
    // [0, 10], [30, 40] and [0, 40] on one line, three edges: one run.
    const pieces = [
      [0, 0, 10, 0],
      [30, 0, 40, 0],
      [0, 0, 40, 0]
    ];
    const line = (count: number) => ({
      classOf: Array.from({ length: count }, (_, i) => i),
      shapes: Array.from({ length: count }, () => [
        HIDDEN_CURVE_LINE,
        0,
        0,
        1,
        0,
        0,
        0
      ]).flat()
    });
    for (const order of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0]
    ]) {
      const runs = joinHiddenRuns(
        order.map((i) => pieces[i]!),
        order.map((i) => i + 1),
        undefined,
        line(3)
      );
      expect(runs).toEqual([{ points: [0, 0, 40, 0], closed: false }]);
    }
  });

  it('closes a gap the drawn parts leave, chord by chord or in one (#2439)', () => {
    // [0, 10] and [10.0015, 20] drawn on one line; a stroke over [9, 11]
    // fills the 1.5 µm between them, in one chord or split at 10.00075.
    const one = {
      classOf: [0, 0, 0],
      shapes: [HIDDEN_CURVE_LINE, 0, 0, 1, 0, 0, 0]
    };
    for (const stroke of [
      [9, 0, 11, 0],
      [9, 0, 10.00075, 0, 11, 0]
    ]) {
      const runs = joinHiddenRuns(
        [[0, 0, 10, 0], [10.0015, 0, 20, 0], stroke],
        [1, 2, 3],
        undefined,
        one
      );
      expect(runs).toHaveLength(1);
      expect(runs[0]!.points.slice(0, 2)).toEqual([0, 0]);
      expect(runs[0]!.points.slice(-2)).toEqual([20, 0]);
      const xs = runs[0]!.points.filter((_, i) => i % 2 === 0);
      for (let i = 1; i < xs.length; i += 1)
        expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    }
  });

  /** `joinHiddenRuns` of straight pieces, each a named line of its own. */
  const straightRuns = (
    pieces: readonly (readonly number[])[],
    lineToleranceMm: number,
    order: readonly number[] = pieces.map((_, i) => i)
  ) =>
    joinHiddenRuns(
      order.map((i) => pieces[i]!),
      order.map((i) => i + 1),
      undefined,
      {
        classOf: [...order],
        shapes: pieces.flatMap(([x0, y0, x1, y1]) => [
          HIDDEN_CURVE_LINE,
          x0!,
          y0!,
          x1! - x0!,
          y1! - y0!,
          0,
          0
        ]),
        lineToleranceMm
      }
    );
  /** Every order of `count` things. */
  const permutations = (count: number): number[][] =>
    count === 0
      ? [[]]
      : permutations(count - 1).flatMap((rest) =>
          Array.from({ length: count }, (_, at) => [
            ...rest.slice(0, at),
            count - 1,
            ...rest.slice(at)
          ])
        );

  it('takes two straight pieces for one only by their own ends, not their lines at the origin (#2439)', () => {
    // 0.05 mm apart, nearly parallel: their lines meet near the paper's
    // origin, so their offsets there agree; at 0.1 µm they are two.
    const pieces = [
      [100, 50, 100.1, 50],
      [100, 50.05, 100.1, 50.05005]
    ];
    expect(straightRuns(pieces, 1e-4)).toHaveLength(2);
  });

  it('gives one answer for one set of straight pieces in every order (#2439)', () => {
    // Two pieces from (20, 50), to (21, 50) and to (120, 50): they tie on
    // angle, offset and start. With a third, every order of the three.
    const pieces = [
      [20, 50, 21, 50],
      [20, 50, 120, 50],
      [60, 50.0005, 130, 50.0005]
    ];
    const drawn = (order: number[]) =>
      straightRuns(pieces, 1e-3, order)
        .map((run) => JSON.stringify(run))
        .sort();
    const first = drawn([0, 1, 2]);
    for (const order of permutations(3)) expect(drawn(order)).toEqual(first);
    expect(first).toHaveLength(1);
  });

  it('moves across the wrap only the pieces that meet the line there (#2439)', () => {
    // At 2 µm: a piece along y = 50 (θ = 0), and two that run back the
    // other way (θ just under π), 1.8 µm and 3.6 µm above it. The first is
    // within 2 µm of y = 50 and joins it; the second is not, and stays.
    const pieces = [
      [20, 50, 31, 50],
      [30, 50.00178, 20, 50.0018],
      [30, 50.00359, 20, 50.0036]
    ];
    for (const order of permutations(3)) {
      const runs = straightRuns(pieces, 0.002, order);
      expect(runs).toHaveLength(2);
      const ys = runs.map((run) => run.points[1]!).sort((a, b) => a - b);
      expect(ys[0]).toBeCloseTo(50, 9);
      expect(ys[1]).toBeGreaterThan(50.0015);
      // The one left on its own is drawn whole, 10 long.
      const alone = runs.find((run) => run.points[1]! > 50.001)!;
      expect(
        Math.hypot(
          alone.points[2]! - alone.points[0]!,
          alone.points[3]! - alone.points[1]!
        )
      ).toBeCloseTo(10, 6);
    }
  });

  it('draws a group of straight pieces as one dash run along one line (#2439)', () => {
    // At 2 µm: (25, 50.0015)–(40, 50.0015), then (20, 50)–(30, 50). One
    // line, drawn once from 20 to 40.
    const runs = straightRuns(
      [
        [25, 50.0015, 40, 50.0015],
        [20, 50, 30, 50]
      ],
      0.002
    );
    expect(runs).toHaveLength(1);
    const [x0, y0, x1, y1] = runs[0]!.points;
    expect(Math.min(x0!, x1!)).toBeCloseTo(20, 9);
    expect(Math.max(x0!, x1!)).toBeCloseTo(40, 9);
    expect(y0).toBeCloseTo(y1!, 12);
  });

  it('draws each angle of two overlapping arcs once, in one dash run (#2439)', () => {
    // On a 40 mm paper radius, arcs sampled every 10°, over 0–60° and
    // 45–85°: the 55–65° chord of the second is half drawn already. It is
    // cut at 60°, on the circle, and the rest carries on from there.
    const degrees = Math.PI / 180;
    const first = arc(40, 0, 60 * degrees, 6);
    const second = [45, 55, 65, 75, 85].flatMap((d) => [
      40 * Math.cos(d * degrees),
      40 * Math.sin(d * degrees)
    ]);
    const runs = joinHiddenRuns(
      [first, second],
      [1, 2],
      undefined,
      onCircles([0, 0], [round(40)])
    );
    expect(runs).toHaveLength(1);
    const angles: number[] = [];
    for (let i = 0; i + 1 < runs[0]!.points.length; i += 2)
      angles.push(
        Math.atan2(runs[0]!.points[i + 1]!, runs[0]!.points[i]!) / degrees
      );
    // Each angle once, in order, from 0° to 85°, every point on the circle.
    expect(angles.every((a, i) => i === 0 || a > angles[i - 1]!)).toBe(true);
    expect(angles[0]).toBeCloseTo(0, 9);
    expect(angles.at(-1)).toBeCloseTo(85, 9);
    expect(angles.map((a) => Math.round(a))).toEqual([
      0, 10, 20, 30, 40, 50, 60, 65, 75, 85
    ]);
    for (let i = 0; i + 1 < runs[0]!.points.length; i += 2)
      expect(
        Math.hypot(runs[0]!.points[i]!, runs[0]!.points[i + 1]!)
      ).toBeCloseTo(40, 9);
  });

  it('takes two straight lines for one only where they are one', () => {
    // 20 µm apart: two lines, past what two samplings of one place differ
    // by, as a DXF reader will find them.
    expect(
      joinHiddenRuns(
        [
          [0, 0, 10, 0],
          [0, 0.02, 10, 0.02]
        ],
        [1, 2]
      )
    ).toHaveLength(2);
    // A shorter edge along a longer one is the longer one.
    expect(
      joinHiddenRuns(
        [
          [2, 0, 8, 0],
          [0, 0, 10, 0]
        ],
        [1, 2]
      )
    ).toEqual([{ points: [0, 0, 10, 0], closed: false }]);
    // Two that cross are two, however short the pieces at the crossing.
    const crossing = joinHiddenRuns(
      [
        [0, 0, 10, 0],
        [4.9, -0.1, 4.9995, -0.0005, 5.0005, 0.0005, 5.1, 0.1]
      ],
      [1, 2]
    );
    expect(crossing).toHaveLength(2);
    expect(crossing.map((run) => run.points.length)).toEqual([4, 8]);
  });

  it('does not take a line that carries on from another for a repeat of it', () => {
    // An arc, then the edge after it: tangent, and its first piece 4 µm
    // long, less than the arc's chords may sit from their curve. Past the
    // arc's end it is no repeat of the arc.
    const first = arc(8, 0, 1, 20);
    const [ex, ey] = [8 * Math.cos(1), 8 * Math.sin(1)];
    const [tx, ty] = [-Math.sin(1), Math.cos(1)];
    const next = [0, 4e-3, 2, 4].flatMap((t) => [ex + tx * t, ey + ty * t]);
    const runs = joinHiddenRuns([first, next], [1, 2]);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.points).toHaveLength(2 * (21 + 3));
    expect(runs[0]!.points.slice(-2)).toEqual(next.slice(-2));
  });
});

describe('a hidden radial port prints dashed on the kernel’s own geometry (#2073)', () => {
  /**
   * `fixtures/drawing/port-block.openzcad`: a 60 x 30 x 16 block with a Ø16
   * bore through it, a Ø8 port from the bore's axis out through one end, and
   * a Ø8 bore near the other. Seen from the far end the port is a hidden
   * Ø8 circle: its rim, the saddle it cuts in the bore (two edges the
   * kernel approximates, a few tenths of a micron off the port's cylinder)
   * and, between them, the port's wall, seen along its axis.
   */
  let bodies: Readonly<Record<string, BodyRepresentation | undefined>>;
  let bodyId: string;

  beforeAll(async () => {
    const file = JSON.parse(
      readFileSync(
        new URL('./fixtures/drawing/port-block.openzcad', import.meta.url),
        'utf8'
      )
    ) as { document: ProjectDocument };
    const document = normalizeDocument(file.document);
    bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    bodyId = document.bodyOrder.at(-1)!;
  });

  const center = { x: 316, y: 205 };

  /** An A3 first-angle sheet, 2:1 unless said, with one view of the block. */
  function pageOf(
    orientation: DrawingView['orientation'],
    numerator = 2,
    centerMm = center
  ) {
    const drawn = view(frontId, orientation, {
      bodyIds: [bodyId as DrawingView['bodyIds'][number]],
      centerMm
    });
    const sheet: DrawingSheet = {
      ...sheetOf([drawn]),
      scale: { numerator, denominator: 1 },
      projectionAngle: 'first'
    };
    const projection = projectView({
      orientation,
      hiddenLines: true,
      bodies: [projectionBodyInput(bodies[bodyId]!)!]
    });
    const page = composeSheetPage(sheet, [{ view: drawn, projection }], {
      projectName: 'Port block',
      units: 'mm'
    });
    return { projection, page };
  }

  function strokePoints(stroke: SheetPage['strokes'][number]) {
    const points: [number, number][] = [];
    for (let i = 0; i + 1 < stroke.points.length; i += 2)
      points.push([stroke.points[i]!, stroke.points[i + 1]!]);
    return points;
  }

  const strokeLength = (stroke: SheetPage['strokes'][number]) =>
    perimeter(strokePoints(stroke), stroke.closed === true);

  it('draws a wall seen along its axis as its end edges, with no outline of its own', () => {
    const { projection } = pageOf('left');
    const edges = projectionBodyInput(bodies[bodyId]!)!.edges.length;
    // Every hidden line on the port's circle is a piece of a B-rep edge:
    // the wall's leaning facets gave it 345 silhouette pieces of its own.
    const onPort = projection.hidden.flatMap((line, index) => {
      for (let i = 0; i + 1 < line.length; i += 2)
        if (Math.abs(Math.hypot(line[i]! + 15, line[i + 1]! - 8) - 4) > 0.01)
          return [];
      return [projection.hiddenSources![index]!];
    });
    expect(onPort.length).toBeGreaterThan(0);
    expect(onPort.length).toBeLessThanOrEqual(4);
    expect(onPort.every((source) => source < edges)).toBe(true);
    expect(projection.hidden.length).toBeLessThanOrEqual(10);
  });

  it('exports the port as one dashed loop in SVG, PDF and DXF', () => {
    const { page } = pageOf('left');
    const hidden = page.strokes.filter((stroke) => stroke.kind === 'hidden');
    // The port, and the silhouettes of the two bores: nothing shorter than
    // a dash, where there were 910 pieces of the port alone.
    expect(hidden.length).toBeLessThanOrEqual(6);
    expect(
      hidden.every((stroke) => strokeLength(stroke) > SHEET_HIDDEN_DASH_MM[0])
    ).toBe(true);
    // The port sits at the middle of the view: a Ø16 circle on the paper.
    const onPort = (points: [number, number][], cy: number) =>
      points.every(
        ([x, y]) => Math.abs(Math.hypot(x - center.x, y - cy) - 8) < 0.05
      );
    const port = hidden.filter((stroke) =>
      onPort(strokePoints(stroke), center.y)
    );
    expect(port).toHaveLength(1);
    expect(port[0]!.closed).toBe(true);
    // Once round: eleven dashes and their gaps.
    expect(strokeLength(port[0]!)).toBeCloseTo(2 * Math.PI * 8, 1);

    const svg = sheetPageToSvg(page, 'Port block');
    expect(svg).toMatch(/<g class="hidden"[^>]*stroke-dasharray="3 1.5"/);
    const svgHidden = svgGroup(svg, 'hidden');
    expect(svgHidden).toHaveLength(hidden.length);
    const a3 = drawingPaperMm({ size: 'A3', orientation: 'landscape' });
    const svgPort = svgHidden.filter((element) =>
      onPort(svgPoints(element), a3.height - center.y)
    );
    expect(svgPort).toHaveLength(1);
    expect(svgPort[0]).toMatch(/^<polygon /);
    expect(perimeter(svgPoints(svgPort[0]!), true)).toBeCloseTo(
      2 * Math.PI * 8,
      1
    );

    const paths = pdfHiddenPaths(pdfText(page, 'Port block'));
    expect(paths).toHaveLength(hidden.length);
    // One closed path under the dash: the port.
    expect(paths.filter((path) => / s$/.test(path))).toHaveLength(1);

    const entities = dxfEntities(sheetPageToDxf(page)).filter(
      (entity) => entity.groups.get(8)?.[0] === 'HIDDEN'
    );
    expect(
      entities.filter((entity) => ['POLYLINE', 'LINE'].includes(entity.type))
    ).toHaveLength(hidden.length);
    // One closed polyline, its line type running on from chord to chord.
    expect(
      entities.filter(
        (entity) =>
          entity.type === 'POLYLINE' && entity.groups.get(70)?.[0] === '129'
      )
    ).toHaveLength(1);
  });

  it.each([2, 10])(
    'prints the port as one dashed loop at %i:1, nothing shorter than a dash (#2439)',
    (numerator) => {
      // At 10:1 the port is a Ø80 circle on the paper: the rim's chords sit
      // 18 µm inside it and the saddle's elsewhere, so unless both are drawn
      // finer than that they are two loops, in 70 pieces that print solid.
      const middle = { x: 210, y: 148 };
      const { page } = pageOf('left', numerator, middle);
      const hidden = page.strokes.filter((stroke) => stroke.kind === 'hidden');
      expect(hidden.length).toBeLessThanOrEqual(6);
      expect(
        hidden.every((stroke) => strokeLength(stroke) > SHEET_HIDDEN_DASH_MM[0])
      ).toBe(true);
      const radius = 4 * numerator;
      const port = hidden.filter((stroke) =>
        strokePoints(stroke).every(
          ([x, y]) =>
            Math.abs(Math.hypot(x - middle.x, y - middle.y) - radius) <
            0.02 * numerator
        )
      );
      expect(port).toHaveLength(1);
      expect(port[0]!.closed).toBe(true);
      expect(strokeLength(port[0]!)).toBeCloseTo(2 * Math.PI * radius, 1);
      // Drawn as finely as the paper shows: no chord's middle sits more
      // than 10 µm inside the circle (and the kernel's own error, scaled).
      const points = strokePoints(port[0]!);
      for (let i = 0; i < points.length; i += 1) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        const mid = Math.hypot(
          (ax + bx) / 2 - middle.x,
          (ay + by) / 2 - middle.y
        );
        expect(radius - mid).toBeLessThan(0.01 + 1e-3 * numerator);
      }
    }
  );

  it('draws the port once at 10:1 from the curves the drawing tessellation names (#2439)', async () => {
    // What a sheet projects: the geometry worker's drawing tessellation,
    // its edges each with the kernel's own curve. The rim is a circle; the
    // saddle, a spline the kernel approximates, is drawn once over it.
    const document = normalizeDocument(
      (
        JSON.parse(
          readFileSync(
            new URL('./fixtures/drawing/port-block.openzcad', import.meta.url),
            'utf8'
          )
        ) as { document: ProjectDocument }
      ).document
    );
    const tessellated = await adapter.drawingTessellation(document, [
      bodyId as DrawingView['bodyIds'][number]
    ]);
    const input = tessellated[bodyId as keyof typeof tessellated]!;
    expect(input.edgeCurves).toHaveLength(input.edges.length);
    const circles = input.edgeCurves!.filter((curve) => curve?.circle);
    // The port's rim and the far bore's, Ø8; the main bore's two, Ø16.
    const radii = circles
      .map((curve) => curve!.circle!.radius)
      .sort((a, b) => a - b);
    expect(radii).toHaveLength(5);
    [4, 4, 4, 8, 8].forEach((radius, index) =>
      expect(radii[index]).toBeCloseTo(radius, 6)
    );
    const projection = projectView({
      orientation: 'left',
      hiddenLines: true,
      bodies: [input]
    });
    expect([...projection.hiddenCurves!].some((curve) => curve >= 0)).toBe(
      true
    );
    const middle = { x: 210, y: 148 };
    const drawn = view(frontId, 'left', {
      bodyIds: [bodyId as DrawingView['bodyIds'][number]],
      centerMm: middle
    });
    const sheet: DrawingSheet = {
      ...sheetOf([drawn]),
      scale: { numerator: 10, denominator: 1 },
      projectionAngle: 'first'
    };
    const hidden = composeSheetPage(sheet, [{ view: drawn, projection }], {
      projectName: 'Port block',
      units: 'mm'
    }).strokes.filter((stroke) => stroke.kind === 'hidden');
    const port = hidden.filter((stroke) =>
      strokePoints(stroke).every(
        ([x, y]) => Math.abs(Math.hypot(x - middle.x, y - middle.y) - 40) < 0.2
      )
    );
    expect(port).toHaveLength(1);
    expect(port[0]!.closed).toBe(true);
    expect(strokeLength(port[0]!)).toBeCloseTo(2 * Math.PI * 40, 0);
    expect(
      hidden.every((stroke) => strokeLength(stroke) > SHEET_HIDDEN_DASH_MM[0])
    ).toBe(true);
  });

  it('draws the saddle once where it doubles back, seen from the side', () => {
    // From the front the saddle runs out along its near half and back
    // along its far one, over the same curve: 8.4 mm above the port's axis
    // and 8.4 mm below it on the paper.
    const { page } = pageOf('front');
    const saddle = page.strokes.filter(
      (stroke) =>
        stroke.kind === 'hidden' &&
        strokePoints(stroke).every(
          ([x, y]) =>
            x - center.x > 13.8 &&
            x - center.x < 16.05 &&
            Math.abs(y - center.y) < 8.05
        )
    );
    expect(saddle.length).toBeGreaterThan(0);
    expect(saddle.length).toBeLessThanOrEqual(2);
    expect(
      saddle.every((stroke) => strokeLength(stroke) > SHEET_HIDDEN_DASH_MM[0])
    ).toBe(true);
    const drawn = saddle.reduce((sum, stroke) => sum + strokeLength(stroke), 0);
    expect(drawn).toBeGreaterThan(16.5);
    expect(drawn).toBeLessThan(17.2);
  });
});

describe('one curve in space is one curve on the paper (#2439)', () => {
  const circle = (
    radius: number,
    center = { x: 0, y: 0, z: 0 },
    axis = { x: 0, y: 0, z: 1 }
  ): EdgeCurve => ({ type: 'CIRCLE', circle: { center, axis, radius } });
  const line = (points: number[], type = 'LINE') => ({
    points,
    curve: { type }
  });

  it('names a circle by its centre, axis and radius, whatever its pieces', () => {
    const lines = [
      // The halves of a Ø50 rim, split at its seam, the second with its
      // axis the other way round.
      { points: [], curve: circle(25) },
      { points: [], curve: circle(25, undefined, { x: 0, y: 0, z: -1 }) },
      // A Ø50.15 rim about the same axis, and a Ø50 one 1 µm further on.
      { points: [], curve: circle(25.075) },
      { points: [], curve: circle(25, { x: 0, y: 0, z: 1e-3 }) },
      // A circle the kernel would not prove, a spline and an edge with no
      // curve: on none.
      { points: [], curve: { type: 'CIRCLE' } as EdgeCurve },
      { points: [0, 0, 0, 1, 1, 0], curve: { type: 'BSPLINE_CURVE' } },
      { points: [0, 0, 0, 1, 1, 0], curve: null }
    ];
    // Seen from the side, the rim 1 µm on is a line of its own.
    expect([
      ...projectedCurveClasses(lines, DRAWING_VIEW_FRAMES.front, 60).classOf
    ]).toEqual([0, 0, 1, 2, -1, -1, -1]);
    // Seen along the axis it projects onto the first: drawn as that one.
    // The Ø50.15 rim, 75 µm out, stays a circle of its own.
    const { classOf, shapes } = projectedCurveClasses(
      lines,
      DRAWING_VIEW_FRAMES.top,
      60
    );
    expect([...classOf]).toEqual([0, 0, 1, 0, -1, -1, -1]);
    // Seen along its axis, a circle of its own radius about its centre.
    const [kind, cu, cv, au, av, bu, bv] = shapes.slice(0, 7);
    expect(kind).toBe(HIDDEN_CURVE_CIRCLE);
    expect([cu, cv]).toEqual([0, 0]);
    expect(Math.hypot(au!, av!)).toBeCloseTo(25, 12);
    expect(Math.hypot(bu!, bv!)).toBeCloseTo(25, 12);
    expect(au! * bu! + av! * bv!).toBeCloseTo(0, 12);
  });

  it('draws two circles as one only where their projections coincide (#2439)', () => {
    const tilted = (
      axis: { x: number; y: number; z: number },
      center = { x: 0, y: 0, z: 0 }
    ) => {
      const length = Math.hypot(axis.x, axis.y, axis.z);
      return circle(10, center, {
        x: axis.x / length,
        y: axis.y / length,
        z: axis.z / length
      });
    };
    const classes = (curves: EdgeCurve[]) => [
      ...projectedCurveClasses(
        curves.map((curve) => ({ points: [], curve })),
        DRAWING_VIEW_FRAMES.top,
        60
      ).classOf
    ];
    // Coaxial rims 12 apart along their axis, seen along it: one curve.
    // Ø20.0 and Ø20.1 rims, or Ø50.00 and Ø50.15, so seen: two.
    expect(classes([circle(10), circle(10, { x: 0, y: 0, z: -12 })])).toEqual([
      0, 0
    ]);
    expect(
      classes([circle(10), circle(10.05, { x: 0, y: 0, z: -12 })])
    ).toEqual([0, 1]);
    expect(
      classes([circle(25), circle(25.075, { x: 0, y: 0, z: -12 })])
    ).toEqual([0, 1]);
    // Two rims tilted alike, one 12 under the other, project onto one
    // ellipse; tilted as far the other way round, the same centre and
    // semi-axes turned a quarter: two.
    expect(
      classes([
        tilted({ x: 1, y: 0, z: 2 }),
        tilted({ x: 1, y: 0, z: 2 }, { x: 0, y: 0, z: -12 })
      ])
    ).toEqual([0, 0]);
    expect(
      classes([tilted({ x: 1, y: 0, z: 2 }), tilted({ x: 0, y: 1, z: 2 })])
    ).toEqual([0, 1]);
    // A rim offset sideways by 1 µm is a circle of its own.
    expect(
      classes([circle(10), circle(10, { x: 1e-3, y: 0, z: -12 })])
    ).toEqual([0, 1]);
  });

  it('compares near-round ellipses the same in either order (#2439)', () => {
    // Concentric, semi-axes (10, 9.9981) and (9.9999, 9.9990), their major
    // axes square to each other, at a tolerance of 1 µm in 1 m of model.
    const shapes = [
      [HIDDEN_CURVE_CIRCLE, 0, 0, 10, 0, 0, 9.9981],
      [HIDDEN_CURVE_CIRCLE, 0, 0, 0, 9.9999, 9.999, 0]
    ];
    const one = sameProjectedCurves(shapes.flat(), 1e-3);
    const other = sameProjectedCurves([...shapes].reverse().flat(), 1e-3);
    expect(one).toEqual([0, 1]);
    expect(other).toEqual([0, 1]);
    // Two round ones within the tolerance are one, whichever way they lie.
    expect(
      sameProjectedCurves(
        [
          [HIDDEN_CURVE_CIRCLE, 0, 0, 10, 0, 0, 9.9995],
          [HIDDEN_CURVE_CIRCLE, 0, 0, 0, 9.9999, 9.9996, 0]
        ].flat(),
        1e-3
      )
    ).toEqual([0, 0]);
  });

  it('takes two straight edges for one only where their pieces coincide (#2439)', () => {
    // A 100 mm part 100 m along x, seen from the front (u = x, v = z, y
    // into the paper). An edge along v = 0, and one 5 behind it rising from
    // v = 0.05 at a slope that would meet v = 0 at the origin: 50 µm apart
    // over the whole of their span, so two.
    const lines = (edges: number[][]) => [
      ...projectedCurveClasses(
        edges.map((points) => ({ points, curve: { type: 'LINE' } })),
        DRAWING_VIEW_FRAMES.front,
        100
      ).classOf
    ];
    const far = [
      [1e5, 0, 0, 1e5 + 99, 0, 0],
      [1e5, 5, 0.05, 1e5 + 99, 5, 0.05 + 99 * 5e-7]
    ];
    expect(lines(far)).toEqual([0, 1]);
    // And on the page, where the view brings the part to the sheet: two.
    const { classOf, shapes } = projectedCurveClasses(
      far.map((points) => ({ points, curve: { type: 'LINE' } })),
      DRAWING_VIEW_FRAMES.front,
      100
    );
    const front = view(frontId, 'front');
    const hidden = composeSheetPage(
      sheetOf([front]),
      [
        {
          view: front,
          projection: {
            visible: [],
            hidden: far.map(([u0, , v0, u1, , v1]) =>
              Float64Array.from([u0!, v0!, u1!, v1!])
            ),
            hiddenSources: Uint32Array.from([1, 2]),
            hiddenCurves: classOf,
            hiddenCurveShapes: shapes,
            hiddenCurveTolerance: 1e-4,
            bounds: { minU: 1e5, minV: -1, maxU: 1e5 + 99, maxV: 1 }
          }
        }
      ],
      { projectName: 'Far', units: 'mm' }
    ).strokes.filter((stroke) => stroke.kind === 'hidden');
    expect(hidden).toHaveLength(2);
  });

  it('groups straight lines on the paper the same in every order (#2439)', () => {
    // At a 0.1 mm tolerance, lines from the origin to (10, 0), (10, 0.075)
    // and (10, 0.15): the middle one is the first, 75 µm off at its end;
    // the outer two, 0.15 apart, are never one.
    const fan = [
      [0, 0, 10, 0],
      [0, 0, 10, 0.075],
      [0, 0, 10, 0.15]
    ];
    const drawn = (order: number[]) =>
      joinHiddenRuns(
        order.map((i) => fan[i]!),
        order.map((i) => i + 1),
        undefined,
        {
          classOf: order,
          shapes: fan.flatMap(([, , x, y]) => [
            HIDDEN_CURVE_LINE,
            0,
            0,
            x!,
            y!,
            0,
            0
          ]),
          lineToleranceMm: 0.1
        }
      )
        .map((run) => JSON.stringify(run))
        .sort();
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0]
    ];
    const first = drawn(orders[0]!);
    for (const order of orders) expect(drawn(order)).toEqual(first);
    const ends = first.map((run) =>
      (JSON.parse(run) as { points: number[] }).points.slice(-2)
    );
    // The outer line, and the group of the other two, drawn by its longer
    // piece, within the tolerance of (10, 0).
    expect(first).toHaveLength(2);
    const outer = ends.find(([, y]) => Math.abs(y! - 0.15) < 1e-9)!;
    expect(outer[0]).toBeCloseTo(10, 9);
    const other = ends.find((end) => end !== outer)!;
    expect(Math.hypot(other[0]! - 10, other[1]!)).toBeLessThan(0.1);
  });

  it('never takes two crossing edges for one, however short (#2439)', () => {
    // A 0.15 mm horizontal edge and a 0.15 mm vertical one centred on one
    // point, at a 0.1 mm tolerance: two lines, in space and on the paper.
    const cross = [
      [-0.075, 0, 0, 0.075, 0, 0],
      [0, 0, -0.075, 0, 0, 0.075]
    ];
    const { classOf } = projectedCurveClasses(
      cross.map((points) => ({ points, curve: { type: 'LINE' } })),
      DRAWING_VIEW_FRAMES.front,
      1e5
    );
    expect(new Set(classOf).size).toBe(2);
    const runs = joinHiddenRuns(
      cross.map(([u0, , v0, u1, , v1]) => [u0!, v0!, u1!, v1!]),
      [1, 2],
      undefined,
      {
        classOf: [0, 1],
        shapes: [
          [HIDDEN_CURVE_LINE, 0, 0, 1, 0, 0, 0],
          [HIDDEN_CURVE_LINE, 0, 0, 0, 1, 0, 0]
        ].flat(),
        lineToleranceMm: 0.1
      }
    );
    expect(runs).toHaveLength(2);
  });

  it('takes two near-equal straight edges for one, whichever way they lie (#2439)', () => {
    const lines = (edges: number[][]) => [
      ...projectedCurveClasses(
        edges.map((points) => ({ points, curve: { type: 'LINE' } })),
        DRAWING_VIEW_FRAMES.front,
        100
      ).classOf
    ];
    // Two edges whose directions differ by 0.1 µm in 50, either side of a
    // diagonal, on the paper at a 0.1 µm tolerance: one line, however a
    // sign would be chosen for each, in either order.
    const diagonals = [
      [0, 0, 50, -49.999995],
      [0, 0, 50, -50.000005]
    ];
    for (const order of [diagonals, [...diagonals].reverse()]) {
      const runs = joinHiddenRuns(order, [1, 2], undefined, {
        classOf: [0, 1],
        shapes: [
          [HIDDEN_CURVE_LINE, 0, 0, 1, -1, 0, 0],
          [HIDDEN_CURVE_LINE, 0, 0, 1, -1, 0, 0]
        ].flat(),
        lineToleranceMm: 1e-4
      });
      expect(runs).toHaveLength(1);
    }
    // So in space, when they are one edge drawn twice.
    expect(
      lines([
        [0, 0, 0, 50, 0, -49.999995],
        [0, 0, 0, 50, 0, -50.000005]
      ])
    ).toEqual([0, 0]);
  });

  it('names a straight edge by the line it lies on', () => {
    const { classOf, shapes } = projectedCurveClasses(
      [
        line([0, 0, 0, 10, 0, 0]),
        // Further along the same line, the other way: the same line.
        line([20, 0, 0, 5, 0, 0]),
        // 1 µm beside it on the paper, and an edge called straight that is
        // not.
        line([0, 0, 1e-3, 10, 0, 1e-3]),
        line([0, 0, 0, 5, 1, 0, 10, 0, 0]),
        // 1 µm behind it: another line in space (the sheet finds the two
        // one on the paper).
        line([0, 1e-3, 0, 10, 1e-3, 0])
      ],
      DRAWING_VIEW_FRAMES.front,
      20
    );
    expect([...classOf]).toEqual([0, 0, 1, -1, 2]);
    expect(shapes[0]).toBe(HIDDEN_CURVE_LINE);
  });
});

describe('a blind bore seen from its closed side prints one dashed loop (#2439)', () => {
  /**
   * `fixtures/drawing/blind-bore.openzcad`: a 40 x 40 x 20 plate with a
   * Ø10 bore 12 deep up from its bottom face. Seen from the top, both rims
   * (at the bottom face and at the bore's floor) are hidden, and project
   * onto one Ø10 circle: two curves in space, one line on the paper.
   */
  let input: ReturnType<typeof projectionBodyInput>;
  let tessellated: ProjectionBodyInput;

  beforeAll(async () => {
    const file = JSON.parse(
      readFileSync(
        new URL('./fixtures/drawing/blind-bore.openzcad', import.meta.url),
        'utf8'
      )
    ) as { document: ProjectDocument };
    const document = normalizeDocument(file.document);
    const bodyId = document.bodyOrder.at(-1)!;
    const synced = await adapter.syncDocument(document);
    expect(synced.warnings).toEqual([]);
    input = projectionBodyInput(synced.bodyRepresentations[bodyId]!);
    const meshed = await adapter.drawingTessellation(document, [bodyId]);
    tessellated = meshed[bodyId]!;
  });

  it.each([1, 5])('from either input, at %i:1', (numerator) => {
    for (const body of [input!, tessellated]) {
      const projection = projectView({
        orientation: 'top',
        hiddenLines: true,
        bodies: [body]
      });
      // Both rims are hidden, each a line of its own edge on the circle.
      const onBore = projection.hidden.flatMap((line, index) => {
        for (let i = 0; i + 1 < line.length; i += 2)
          if (Math.abs(Math.hypot(line[i]! - 20, line[i + 1]! - 20) - 5) > 0.01)
            return [];
        return [index];
      });
      expect(
        new Set(onBore.map((index) => projection.hiddenSources![index]))
      ).toHaveProperty('size', 2);
      expect(
        new Set(onBore.map((index) => projection.hiddenCurves![index]))
      ).toHaveProperty('size', 1);
      const drawn = view(frontId, 'top', {
        bodyIds: ['b' as DrawingView['bodyIds'][number]],
        centerMm: { x: 210, y: 148 }
      });
      const sheet: DrawingSheet = {
        ...sheetOf([drawn]),
        scale: { numerator, denominator: 1 }
      };
      const hidden = composeSheetPage(sheet, [{ view: drawn, projection }], {
        projectName: 'Blind bore',
        units: 'mm'
      }).strokes.filter((stroke) => stroke.kind === 'hidden');
      // One closed run once round the circle: no second loop to put its
      // dashes in the first one's gaps.
      expect(hidden).toHaveLength(1);
      expect(hidden[0]!.closed).toBe(true);
      const points: [number, number][] = [];
      for (let i = 0; i + 1 < hidden[0]!.points.length; i += 2)
        points.push([hidden[0]!.points[i]!, hidden[0]!.points[i + 1]!]);
      expect(perimeter(points, true)).toBeCloseTo(
        2 * Math.PI * 5 * numerator,
        0
      );
    }
  });
});

describe('a face seen edge-on has no silhouette (#2073)', () => {
  /**
   * The wall of a Ø8 bore, 20 long, in 48 facets, along `axis`, or of the
   * cylinder `size` says. Its far end is `ragged` off the cylinder, in and
   * out from one vertex to the next, as an end the kernel approximates is.
   */
  function wall(
    axis: [number, number, number],
    ragged: number,
    size: { radius: number; long: number; n: number } = {
      radius: 4,
      long: 20,
      n: 48
    }
  ) {
    const { n } = size;
    const length = Math.hypot(...axis);
    const w = axis.map((value) => value / length) as [number, number, number];
    // Two unit vectors square to the axis.
    const pick: [number, number, number] =
      Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const cross = (a: number[], b: number[]) => [
      a[1]! * b[2]! - a[2]! * b[1]!,
      a[2]! * b[0]! - a[0]! * b[2]!,
      a[0]! * b[1]! - a[1]! * b[0]!
    ];
    const unit = (a: number[]) => a.map((value) => value / Math.hypot(...a));
    const p = unit(cross(w, pick));
    const q = cross(w, p);
    const vertices: number[] = [];
    for (const [along, off] of [
      [0, 0],
      [size.long, ragged]
    ] as const)
      for (let k = 0; k < n; k += 1) {
        const a = (2 * Math.PI * k) / n;
        const r = size.radius + (k % 2 === 0 ? off : -off);
        for (let c = 0; c < 3; c += 1)
          vertices.push(
            w[c]! * along + r * (Math.cos(a) * p[c]! + Math.sin(a) * q[c]!)
          );
      }
    const indices: number[] = [];
    for (let k = 0; k < n; k += 1) {
      const j = (k + 1) % n;
      indices.push(k, j, n + j, k, n + j, n + k);
    }
    return {
      vertices: Float64Array.from(vertices),
      indices: Uint32Array.from(indices),
      faces: [{ triangleStart: 0, triangleCount: 2 * n }],
      edges: []
    };
  }
  const top = DRAWING_VIEW_FRAMES.top;

  it('finds none on a wall seen along its axis, however its facets lean', () => {
    // Exactly along the axis no facet shows; with the far end 0.3 µm off
    // the cylinder each leans a little, one way and the other.
    expect(bodySilhouettes(wall([0, 0, 1], 0), top, 1e-9)).toEqual([]);
    expect(bodySilhouettes(wall([0, 0, 1], 3e-4), top, 1e-9)).toEqual([]);
  });

  it('still outlines a wall that shows, and a ragged one as before', () => {
    // Tilted two degrees the wall shows 0.7 mm of itself: two silhouettes
    // along it, ragged end or not.
    const tilt = Math.tan((2 * Math.PI) / 180);
    for (const ragged of [0, 3e-4]) {
      const lines = bodySilhouettes(wall([tilt, 0, 1], ragged), top, 1e-9);
      expect(lines).toHaveLength(2);
      for (const line of lines) expect(line.points).toHaveLength(6);
    }
    // A large, short cylinder seen from the side: R 100, 0.5 long, in 30
    // facets, so each facet may sit 1.1 mm off the surface, more than the
    // 0.5 mm the band shows. It still shows, face on, and keeps the two
    // outline strokes at its ends (#2439).
    const band = wall([1, 0, 0], 0, { radius: 100, long: 0.5, n: 30 });
    expect(Math.max(...triangleSag(band))).toBeCloseTo(1.095, 3);
    const outline = bodySilhouettes(band, top, 1e-9);
    expect(outline).toHaveLength(2);
    for (const line of outline) {
      const [x0, y0, , x1, y1] = line.points;
      expect(Math.abs(x1! - x0!)).toBeCloseTo(0.5, 6);
      expect(Math.abs(y1! - y0!)).toBeCloseTo(0, 6);
      expect(Math.abs(y0!)).toBeGreaterThan(99);
    }
    // Without faces there is nothing to judge a wall by: unchanged.
    const bare = { ...wall([0, 0, 1], 3e-4), faces: undefined };
    expect(bodySilhouettes(bare, top, 1e-9).length).toBeGreaterThan(0);
  });
});

describe('a section cut from the tessellation says so on the paper (#2110)', () => {
  function sectionPage(approximate: string | undefined): SheetPage {
    const front = view(frontId, 'front', { centerMm: { x: 120, y: 150 } });
    const section = view(sectionId, 'right', {
      centerMm: { x: 260, y: 150 },
      section: { sourceViewId: frontId, label: 'A', depth: 0 }
    });
    const bounds = { minU: -10, minV: -10, maxU: 10, maxV: 10 };
    const views: ComposedView[] = [
      {
        view: front,
        projection: { visible: [square(10)], hidden: [], bounds }
      },
      {
        view: section,
        projection: {
          visible: [square(10)],
          hidden: [],
          bounds,
          hatch: Float64Array.from([-10, -10, 10, -10, 10, 10]),
          ...(approximate ? { sectionApproximate: approximate } : {})
        }
      }
    ];
    return composeSheetPage(sheetOf([front, section]), views, {
      projectName: 'Spindle',
      units: 'mm'
    });
  }

  it('prints the approximation beside the caption in SVG, PDF and DXF', () => {
    const page = sectionPage(
      'The kernel could not cut the modelled thread exactly.'
    );
    const caption = page.texts.find(
      (text) => text.text === sectionCaption('A')
    )!;
    const note = page.texts.find(
      (text) => text.text === SECTION_APPROXIMATE_NOTE
    )!;
    expect(note).toBeDefined();
    // With its caption: centred under it, on the side away from the view.
    expect(note.x).toBe(caption.x);
    expect(note.y).toBeGreaterThan(caption.y);

    expect(svgTexts(sheetPageToSvg(page, 'Integrity'))).toEqual(
      expect.arrayContaining([sectionCaption('A'), SECTION_APPROXIMATE_NOTE])
    );
    expect(pdfText(page, 'Integrity')).toContain(
      `(${SECTION_APPROXIMATE_NOTE}) Tj`
    );
    expect(dxfTexts(sheetPageToDxf(page))).toEqual(
      expect.arrayContaining([sectionCaption('A'), SECTION_APPROXIMATE_NOTE])
    );
  });

  /**
   * An approximate section of a Front at `source`, centred at `center`,
   * with `layer` as the sheet's annotations.
   */
  function edgePage(
    orientation: DrawingView['orientation'],
    source: { x: number; y: number },
    center: { x: number; y: number },
    layer?: Parameters<typeof composeSheetPage>[3]
  ): SheetPage {
    const front = view(frontId, 'front', { centerMm: source });
    const section = view(sectionId, orientation, {
      centerMm: center,
      section: { sourceViewId: frontId, label: 'A', depth: 0 }
    });
    const bounds = { minU: -10, minV: -10, maxU: 10, maxV: 10 };
    return composeSheetPage(
      sheetOf([front, section]),
      [
        {
          view: front,
          projection: { visible: [square(10)], hidden: [], bounds }
        },
        {
          view: section,
          projection: {
            visible: [square(10)],
            hidden: [],
            bounds,
            sectionApproximate: 'The kernel could not cut it exactly.'
          }
        }
      ],
      { projectName: 'Spindle', units: 'mm' },
      layer
    );
  }
  const a3 = drawingPaperMm({ size: 'A3', orientation: 'landscape' });

  it('keeps the approximation on the page when its section sits at an edge', () => {
    for (const [name, page] of [
      // Under its source with its outline 8 mm above the bottom edge: the
      // caption's baseline is 1 mm up, and the note under it would be 3 mm
      // below the paper.
      ['bottom', edgePage('bottom', { x: 120, y: 150 }, { x: 120, y: 18 })],
      // Beside its source, its caption just under the top edge.
      ['top', edgePage('right', { x: 120, y: 279 }, { x: 260, y: 279 })],
      // Hard against the left and the right edge: the note is wider than
      // the view.
      ['left', edgePage('right', { x: 200, y: 150 }, { x: 12, y: 150 })],
      ['right', edgePage('right', { x: 200, y: 150 }, { x: 408, y: 150 })]
    ] as const) {
      const note = page.texts.find(
        (text) => text.text === SECTION_APPROXIMATE_NOTE
      );
      expect(note, name).toBeDefined();
      // Whole, as the writers set it: nothing of it past the paper.
      expect(sheetMarksOnPaper([], [note!], a3), name).toBe(true);
      expect(svgTexts(sheetPageToSvg(page, 'Integrity')), name).toContain(
        SECTION_APPROXIMATE_NOTE
      );
      expect(pdfText(page, 'Integrity'), name).toContain(
        `(${SECTION_APPROXIMATE_NOTE}) Tj`
      );
      expect(dxfTexts(sheetPageToDxf(page)), name).toContain(
        SECTION_APPROXIMATE_NOTE
      );
    }
  });

  type Box = { minX: number; minY: number; maxX: number; maxY: number };
  /** A text's box as the writers set it: its width, cap height tall. */
  const textBox = (text: SheetPage['texts'][number]): Box => {
    const width = textWidthMm(text.text, text.sizeMm, text.bold);
    const left =
      text.x -
      (text.align === 'middle' ? width / 2 : text.align === 'end' ? width : 0);
    return {
      minX: left,
      minY: text.y,
      maxX: left + width,
      maxY: text.y + text.sizeMm
    };
  };
  const overlap = (a: Box, b: Box) =>
    a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
  const noteOf = (page: SheetPage) =>
    page.texts.find((text) => text.text === SECTION_APPROXIMATE_NOTE);
  /** The 20 mm square view centred at `center`. */
  const viewBox = (center: { x: number; y: number }): Box => ({
    minX: center.x - 10,
    minY: center.y - 10,
    maxX: center.x + 10,
    maxY: center.y + 10
  });

  it('keeps the approximation off the border’s line at a section by an edge (#2439)', () => {
    // The border is drawn 10 mm in from each edge at a 0.5 mm pen: a note
    // across it would print over that line.
    const ink = (center: number) => ({
      low: center - 0.25,
      high: center + 0.25
    });
    const lines = [
      { axis: 'x', ...ink(10) },
      { axis: 'x', ...ink(a3.width - 10) },
      { axis: 'y', ...ink(10) },
      { axis: 'y', ...ink(a3.height - 10) }
    ] as const;
    for (const [name, page] of [
      ['bottom', edgePage('bottom', { x: 120, y: 150 }, { x: 120, y: 18 })],
      ['top', edgePage('right', { x: 120, y: 279 }, { x: 260, y: 279 })],
      ['left', edgePage('right', { x: 200, y: 150 }, { x: 12, y: 150 })],
      ['right', edgePage('right', { x: 200, y: 150 }, { x: 408, y: 150 })]
    ] as const) {
      const note = noteOf(page);
      expect(note, name).toBeDefined();
      const box = textBox(note!);
      for (const line of lines) {
        const [low, high] =
          line.axis === 'x' ? [box.minX, box.maxX] : [box.minY, box.maxY];
        expect(
          high <= line.low || low >= line.high,
          `${name} ${line.axis} ${line.low}`
        ).toBe(true);
      }
      // And it still has a place of its own: the export goes ahead.
      expect(sectionNoteRefusal(page), name).toBeNull();
    }
  });

  it('keeps the approximation clear of the view next to its section', () => {
    // The section's outline 2 mm above the bottom edge: no room under it or
    // in the gap to its caption, so the note goes over the view. Its source
    // starts 2 mm above it, where the note would have gone.
    const source = { x: 120, y: 34 };
    const center = { x: 120, y: 12 };
    const page = edgePage('bottom', source, center);
    const note = noteOf(page)!;
    expect(note).toBeDefined();
    expect(page.crowdedSectionNotes).toBeUndefined();
    expect(sheetMarksOnPaper([], [note], a3)).toBe(true);
    expect(overlap(textBox(note), viewBox(source))).toBe(false);
    expect(overlap(textBox(note), viewBox(center))).toBe(false);
  });

  it('keeps the approximation clear of a sheet note, a dimension and the title block', () => {
    const source = { x: 120, y: 60 };
    const center = { x: 120, y: 12 };
    // Where the note goes with nothing in its way.
    const alone = noteOf(edgePage('bottom', source, center))!;
    const remark = {
      x: alone.x - 20,
      y: alone.y + 0.5,
      sizeMm: 3,
      text: 'DEBURR ALL EDGES'
    };
    const noted = edgePage('bottom', source, center, {
      strokes: [],
      texts: [remark]
    });
    expect(noteOf(noted)).toBeDefined();
    expect(overlap(textBox(noteOf(noted)!), textBox(remark))).toBe(false);
    expect(noted.texts).toContainEqual(remark);
    // A dimension line through it.
    const line = {
      kind: 'dimension' as const,
      points: [alone.x - 30, alone.y + 1, alone.x + 30, alone.y + 1.5]
    };
    const dimensioned = noteOf(
      edgePage('bottom', source, center, { strokes: [line], texts: [] })
    )!;
    const box = textBox(dimensioned);
    expect(box.minY >= alone.y + 1.5 || box.maxY <= alone.y + 1).toBe(true);
    // Over the title block, the note is put clear of it.
    const block = titleBlockBox(sheetOf([]));
    const inBlock = { x: block.x + 60, y: block.y + 3 };
    const blocked = edgePage(
      'bottom',
      { x: inBlock.x, y: inBlock.y + 60 },
      inBlock
    );
    expect(noteOf(blocked)).toBeDefined();
    expect(
      overlap(textBox(noteOf(blocked)!), {
        minX: block.x,
        minY: block.y,
        maxX: block.x + block.width,
        maxY: block.y + block.height
      })
    ).toBe(false);
  });

  it('places the approximation beside a neighbouring view it would otherwise cross (#2439)', () => {
    // Landscape A4: a 30 x 20 mm approximate section at (35, 95) and its
    // source, 25 x 110 mm, at x 125-150, y 45-155. The note is 119 mm
    // long: kept to the frame by the section, every line of it crosses the
    // source. Past the source's right side it fits, from x 151.
    const source = view(frontId, 'front', { centerMm: { x: 137.5, y: 100 } });
    const section = view(sectionId, 'left', {
      centerMm: { x: 35, y: 95 },
      section: { sourceViewId: frontId, label: 'A', depth: 0 }
    });
    const sheet: DrawingSheet = {
      ...sheetOf([source, section]),
      paper: { size: 'A4', orientation: 'landscape' }
    };
    const page = composeSheetPage(
      sheet,
      [
        {
          view: source,
          projection: {
            visible: [],
            hidden: [],
            bounds: { minU: -12.5, minV: -55, maxU: 12.5, maxV: 55 }
          }
        },
        {
          view: section,
          projection: {
            visible: [],
            hidden: [],
            bounds: { minU: -15, minV: -10, maxU: 15, maxV: 10 },
            sectionApproximate: 'The kernel could not cut it exactly.'
          }
        }
      ],
      { projectName: 'Spindle', units: 'mm' }
    );
    expect(page.crowdedSectionNotes).toBeUndefined();
    expect(sectionNoteRefusal(page)).toBeNull();
    const box = textBox(noteOf(page)!);
    expect(overlap(box, { minX: 125, minY: 45, maxX: 150, maxY: 155 })).toBe(
      false
    );
    expect(box.minX).toBeGreaterThanOrEqual(150);
    // On the paper and inside the border's line.
    const a4 = drawingPaperMm({ size: 'A4', orientation: 'landscape' });
    expect(box.maxX).toBeLessThan(a4.width - 10);
    expect(
      overlap(
        box,
        (() => {
          const block = titleBlockBox(sheet);
          return {
            minX: block.x,
            minY: block.y,
            maxX: block.x + block.width,
            maxY: block.y + block.height
          };
        })()
      )
    ).toBe(false);
  });

  it('refuses the export, naming the section, when its approximation has nowhere to go', () => {
    // A picture over the whole sheet: wherever the note went, it would
    // print over it.
    const page = edgePage(
      'right',
      { x: 120, y: 150 },
      { x: 260, y: 150 },
      {
        strokes: [],
        texts: [],
        images: [
          {
            x: 5,
            y: 5,
            width: a3.width - 10,
            height: a3.height - 10,
            checksumSha256: 'a'.repeat(64),
            contentType: 'image/png'
          }
        ]
      }
    );
    expect(page.crowdedSectionNotes).toEqual([
      { viewId: sectionId, label: 'A' }
    ]);
    expect(sectionNoteRefusal(page)).toBe(
      'The note that Section A-A is approximate has no clear place by the section: views, annotations or the title block take every one. Move the section, or what is beside it, to export.'
    );
    // The sheet on screen still says so, by the caption.
    expect(noteOf(page)).toBeDefined();
    // A page whose notes are all placed refuses nothing.
    expect(
      sectionNoteRefusal(
        edgePage('right', { x: 120, y: 150 }, { x: 260, y: 150 })
      )
    ).toBeNull();
  });

  it('leaves an exact section as it was', () => {
    const page = sectionPage(undefined);
    expect(page.texts.some((text) => text.text === sectionCaption('A'))).toBe(
      true
    );
    const svg = sheetPageToSvg(page, 'Integrity');
    expect(svg).not.toContain('APPROXIMATE');
    expect(pdfText(page, 'Integrity')).not.toContain('APPROXIMATE');
    expect(sheetPageToDxf(page)).not.toContain('APPROXIMATE');
  });
});

describe('a dimension that leaves the paper is diagnosed, not dropped (#2166)', () => {
  async function dimensionedBox(centerY: number) {
    const document = addPrimitiveFeature(
      createProjectDocument('Bracket', toUserId('test')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 54, height: 10, depth: 6 }
      }
    );
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const bodyId = document.bodyOrder[0]!;
    const body: BodyRepresentation = bodies[bodyId]!;
    const { min, max } = body.bbox;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    const top = body.topology!.edges.find((edge: EdgeTopology) => {
      const p = edge.points;
      return (
        near(p[1]!, min.y) &&
        near(p[p.length - 2]!, min.y) &&
        near(p[2]!, max.z) &&
        near(p[p.length - 1]!, max.z)
      );
    })!;
    const annotations: DrawingAnnotation[] = [
      {
        annotationId: 'dann_w' as DrawingAnnotationId,
        kind: 'linear',
        viewId: frontId,
        direction: 'horizontal',
        from: { edge: { bodyId, hash: top.hash }, anchor: 'first' },
        to: { edge: { bodyId, hash: top.hash }, anchor: 'second' },
        placementMm: { x: 0, y: 14 }
      }
    ];
    const sheet: DrawingSheet = {
      ...sheetOf([
        view(frontId, 'front', {
          bodyIds: [bodyId],
          centerMm: { x: 150, y: centerY },
          hiddenLines: false
        })
      ]),
      paper: { size: 'A4', orientation: 'landscape' },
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
    const layer = composeSheetAnnotations(
      sheet,
      views,
      resolveSheetAnnotations(sheet, bodies, 'mm'),
      'mm'
    );
    const page = composeSheetPage(
      sheet,
      views,
      { projectName: document.name, units: 'mm' },
      layer
    );
    const box = viewPageBox(
      sheet.views[0]!,
      views[0]!.projection.bounds!,
      sheet,
      'mm'
    );
    return { sheet, layer, page, box };
  }

  it('prints a dimension whole when it is on the paper', async () => {
    const { layer, page } = await dimensionedBox(120);
    expect(layer.offPaper).toEqual([]);
    expect(svgTexts(sheetPageToSvg(page, 'Integrity'))).toContain('54');
    expect(dxfTexts(sheetPageToDxf(page))).toContain('54');
  });

  it('flags a dimension past the edge of a view that is still on the paper', async () => {
    // The view's top at 205 mm of the A4's 210: the dimension 14 mm above
    // it is past the edge.
    const { sheet, layer, page, box } = await dimensionedBox(200);
    expect(box.y + box.height).toBeLessThan(210);
    expect(viewPlacementIssue(box, sheet)).not.toBe('off-page');
    expect(viewPlacementIssue(box, sheet)).not.toBe('partly-off-page');
    expect(layer.offPaper).toEqual(['dann_w']);
    // What the composer would print: the value is gone. The workspace
    // refuses this export by the flag above rather than write it.
    expect(svgTexts(sheetPageToSvg(page, 'Integrity'))).not.toContain('54');
  });

  /**
   * The e2e drawing-angles sheet in small: a 30 × 20 × 10 block whose top
   * right edge is rounded R5, at 1:1 on A4, its front view's quarter arc
   * dimensioned with the Arc angle tool, placed 15 mm from the arc's centre
   * 60° round from its first end. The dimension's arc spans the whole
   * quarter, so it reaches 15 mm above the centre, and its extension line
   * 2 mm more, wherever along the arc it is placed.
   */
  async function arcAngleSheet(centerY: number) {
    let document = addPrimitiveFeature(
      createProjectDocument('Rounded block', toUserId('test')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 20, depth: 10 }
      }
    );
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    const plainId = document.bodyOrder[0]!;
    const plain = (await adapter.syncDocument(document)).bodyRepresentations[
      plainId
    ]!;
    const corner = plain.topology!.edges.find((edge: EdgeTopology) => {
      const p = edge.points;
      return [p.slice(0, 3), p.slice(p.length - 3)].every(
        (q) => near(q[0]!, plain.bbox.max.x) && near(q[2]!, plain.bbox.max.z)
      );
    })!;
    document = filletEdges(document, {
      name: 'Round',
      targetBodyId: plainId,
      edgeHashes: [corner.hash],
      size: 5
    }).document;
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const bodyId =
      document.bodyOrder.find((entry) => entry !== plainId) ?? plainId;
    const body = bodies[bodyId]!;
    // The fillet's arc on the block's front face, seen face-on.
    const arc = body.topology!.edges.find(
      (edge: EdgeTopology) =>
        edge.curve?.circle &&
        Math.abs(Math.abs(edge.curve.circle.axis.y) - 1) < 1e-9 &&
        near(edge.curve.circle.center.y, body.bbox.min.y)
    )!;
    // The block's front view is 30 × 10 about its centre: the arc's centre
    // is 10 right of it.
    const reach = 15;
    const annotations: DrawingAnnotation[] = [
      {
        annotationId: 'dann_arc' as DrawingAnnotationId,
        kind: 'arc-angle',
        viewId: frontId,
        edge: {
          bodyId,
          hash: arc.hash,
          ...(arc.reference ? { reference: arc.reference } : {})
        },
        placementMm: {
          x: 10 + reach * Math.cos(Math.PI / 3),
          y: reach * Math.sin(Math.PI / 3)
        }
      }
    ];
    const sheet: DrawingSheet = {
      ...sheetOf([
        view(frontId, 'front', {
          bodyIds: [bodyId],
          centerMm: { x: 150, y: centerY },
          hiddenLines: false
        })
      ]),
      paper: { size: 'A4', orientation: 'landscape' },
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
    const resolutions = resolveSheetAnnotations(sheet, bodies, 'mm');
    expect(resolutions.get('dann_arc' as DrawingAnnotationId)?.ok).toBe(true);
    const layer = composeSheetAnnotations(sheet, views, resolutions, 'mm');
    return { layer, paper: drawingPaperMm(sheet.paper) };
  }

  it('prints an arc angle whole when its arc is on the paper', async () => {
    const { layer, paper } = await arcAngleSheet(150);
    expect(layer.offPaper).toEqual([]);
    expect(layer.texts.map((text) => text.text)).toContain('90°');
    const top = Math.max(
      ...layer.strokes.flatMap((stroke) =>
        stroke.points.filter((_, index) => index % 2 === 1)
      )
    );
    // The arc's top and its extension line, 15 and 17 above the centre.
    expect(top).toBeCloseTo(150 + 17, 6);
    expect(top).toBeLessThan(paper.height);
  });

  it('flags an arc angle whose arc runs past the edge though its value is on the paper', async () => {
    // The centre 196 mm up the A4's 210: the value, at 45° round the arc,
    // and the placement are on the paper; the arc's end and its extension
    // line reach 211 and 213 mm.
    const { layer, paper } = await arcAngleSheet(196);
    expect(sheetMarksOnPaper([], layer.texts, paper)).toBe(true);
    expect(layer.offPaper).toEqual(['dann_arc']);
  });
});

describe('the off-paper check and the page agree on the paper’s edge (#2166)', () => {
  const paper = drawingPaperMm({ size: 'A3', orientation: 'landscape' });
  const note = (x: number) => ({
    x,
    y: 50,
    sizeMm: 3,
    text: 'EDGE NOTE'
  });
  const head = (x: number) => ({
    kind: 'dimension' as const,
    points: [x, 60, x + 3, 61, x + 3, 59],
    closed: true,
    filled: true
  });
  const line = (x: number) => ({
    kind: 'dimension' as const,
    points: [x, 70, 40, 70]
  });
  const pageOf = (x: number) =>
    composeSheetPage(
      sheetOf([]),
      [],
      { projectName: 'Edge', units: 'mm' },
      { strokes: [head(x), line(x)], texts: [note(x)] }
    );
  const drawnMarks = (page: SheetPage) => ({
    note: page.texts.find((text) => text.text === 'EDGE NOTE'),
    head: page.strokes.find(
      (stroke) => stroke.filled && stroke.points[1] === 60
    ),
    line: page.strokes.find((stroke) => stroke.points[1] === 70)
  });

  it('prints whole every mark the check passes', () => {
    // 5 µm past the left edge: inside the check's tolerance.
    for (const x of [0, -0.005, -0.0099]) {
      expect(sheetMarksOnPaper([head(x), line(x)], [note(x)], paper)).toBe(
        true
      );
      const drawn = drawnMarks(pageOf(x));
      expect(drawn.note, String(x)).toBeDefined();
      expect(drawn.head, String(x)).toBeDefined();
      expect(drawn.line?.points, String(x)).toHaveLength(4);
      // And nothing of them leaves the page.
      expect(drawn.note!.x).toBeGreaterThanOrEqual(0);
      expect(Math.min(...drawn.head!.points)).toBeGreaterThanOrEqual(0);
      expect(Math.min(...drawn.line!.points)).toBeGreaterThanOrEqual(0);
    }
  });

  it('prints whole every picture the check passes, and none it refuses', () => {
    const picture = (box: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => ({
      ...box,
      checksumSha256: 'b'.repeat(64),
      contentType: 'image/png' as const
    });
    const drawnPicture = (box: Parameters<typeof picture>[0]) =>
      composeSheetPage(
        sheetOf([]),
        [],
        { projectName: 'Edge', units: 'mm' },
        { strokes: [], texts: [], images: [picture(box)] }
      ).images?.[0];
    for (const [name, box] of [
      // A strip wholly in the hair under the bottom edge: 7 to 3 µm below.
      ['under', { x: 20, y: -0.007, width: 30, height: 0.004 }],
      ['left of', { x: -0.007, y: 20, width: 0.004, height: 30 }],
      // A picture laid flush whose arithmetic lands it 5 µm past an edge.
      ['over', { x: 20, y: paper.height - 30 + 0.005, width: 40, height: 30 }],
      [
        'right of',
        { x: paper.width - 40 + 0.005, y: 20, width: 40, height: 30 }
      ],
      ['on', { x: 20, y: 20, width: 40, height: 30 }]
    ] as const) {
      expect(sheetBoxOnPaper(box, paper), name).toBe(true);
      const drawn = drawnPicture(box)!;
      // Drawn, at its size, and none of it past the paper.
      expect(drawn, name).toBeDefined();
      expect(drawn.width, name).toBe(box.width);
      expect(drawn.height, name).toBe(box.height);
      expect(drawn.x, name).toBeGreaterThanOrEqual(0);
      expect(drawn.y, name).toBeGreaterThanOrEqual(0);
      expect(drawn.x + drawn.width, name).toBeLessThanOrEqual(paper.width);
      expect(drawn.y + drawn.height, name).toBeLessThanOrEqual(paper.height);
    }
    // Past the tolerance the check refuses it, wherever the page stands.
    for (const box of [
      { x: 20, y: -0.03, width: 30, height: 0.01 },
      { x: 20, y: -5, width: 30, height: 30 },
      { x: paper.width - 10, y: 20, width: 40, height: 30 }
    ])
      expect(sheetBoxOnPaper(box, paper)).toBe(false);
    // One wholly off the paper is not drawn; one partly on it still shows.
    expect(
      drawnPicture({ x: 20, y: -40, width: 30, height: 30 })
    ).toBeUndefined();
    expect(drawnPicture({ x: 20, y: -5, width: 30, height: 30 })).toEqual(
      picture({ x: 20, y: -5, width: 30, height: 30 })
    );
  });

  it('refuses every mark the page would cut or drop', () => {
    for (const x of [-0.02, -1]) {
      expect(sheetMarksOnPaper([], [note(x)], paper)).toBe(false);
      expect(sheetMarksOnPaper([head(x)], [], paper)).toBe(false);
      expect(sheetMarksOnPaper([line(x)], [], paper)).toBe(false);
      const drawn = drawnMarks(pageOf(x));
      expect(drawn.note).toBeUndefined();
      expect(drawn.head).toBeUndefined();
      expect(drawn.line!.points[0]).toBe(0);
    }
  });
});

describe('a sheet of a model that failed to rebuild names the failure (#2382)', () => {
  const plate = 'body_plate' as never;
  const other = 'body_other' as never;
  const failed = new Map([[plate, { featureName: 'Cut 3' }]]);
  const name = (id: string) => (id === plate ? 'Plate' : 'Bracket');

  it('finds the failed bodies a sheet draws, once each, and only those', () => {
    expect(sheetFailedBodies([other, plate, plate], failed, name)).toEqual([
      { bodyId: plate, bodyName: 'Plate', featureName: 'Cut 3' }
    ]);
    expect(sheetFailedBodies([other], failed, name)).toEqual([]);
    expect(sheetFailedBodies([plate], undefined, name)).toEqual([]);
  });

  it('names the feature and holds the export, or the Update', () => {
    const found = sheetFailedBodies([plate], failed, name);
    expect(sheetSourceFailureMessage(found, false)).toBe(
      '“Cut 3” failed to rebuild, so Plate is not the design and this sheet would not show it. Fix or suppress the failed feature in History, then export.'
    );
    expect(sheetSourceFailureMessage(found, true)).toContain(
      'then Update the sheet to export it.'
    );
    expect(sheetSourceFailureMessage([], true)).toBeNull();
  });

  it('names the configuration a pinned view’s feature failed in', () => {
    const [found] = sheetFailedBodies([plate], failed, name);
    expect(
      sheetSourceFailureMessage([{ ...found!, rowName: 'Narrow' }], false)
    ).toBe(
      '“Cut 3” failed to rebuild in the configuration “Narrow”, so Plate is not the design there and this sheet would not show it. Fix or suppress the failed feature, or change that configuration’s values, then export.'
    );
    // The same plate, failed in the active build and in two pinned rows.
    expect(
      sheetSourceFailureMessage(
        [
          found!,
          { ...found!, rowName: 'Narrow' },
          { ...found!, featureName: 'Bore 3', rowName: 'Third' }
        ],
        true
      )
    ).toBe(
      'Features failed to rebuild (“Cut 3”, “Cut 3” in the configuration “Narrow”, “Bore 3” in the configuration “Third”), so Plate is not the design there and this sheet would not show it. Fix or suppress the failed feature, or change those configurations’ values, then Update the sheet to export it.'
    );
  });
});
