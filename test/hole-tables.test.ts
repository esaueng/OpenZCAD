import { beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  addSplitFeature,
  assertDocumentContentSchema,
  booleanBodies,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  getLatestSketchId,
  holeBody,
  holeOfBoreFace,
  importStepBody,
  listFeaturesInOrder,
  mirrorBody,
  patternBody,
  transformBody,
  type HoleInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  drawingAnnotationError,
  toUserId,
  type BodyId,
  type DerivedState,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingView,
  type DrawingViewId,
  type FeatureId,
  type HoleCallout,
  type ProjectDocument
} from '@openzcad/shared';
import {
  drawingNumberFormat,
  holeCalloutLookup,
  layoutAnnotation,
  type HoleCalloutLookup,
  resolveDrawingAnnotation,
  type AnnotationBodies
} from '../apps/web/src/lib/drawing/annotations';
import { holePositionAxes } from '../apps/web/src/lib/holePositionAxes';
import {
  applyAnnotationPick,
  draftAnnotation,
  draftNotice,
  draftRefusal,
  startAnnotationTool
} from '../apps/web/src/lib/drawing/annotationPicking';

/**
 * M01 hole tables on drawing sheets: one view's bores, each a row with a
 * tag (a letter per size, a number per bore), its X and Y from the lower-
 * left corner of the view's bodies, and its size as the hole's callout
 * writes it. On a 60 × 40 × 10 plate with a Ø8 through hole and an M6 tap
 * drill repeated by an M02 pattern.
 */

const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;
const lastFeature = (document: ProjectDocument): FeatureId =>
  listFeaturesInOrder(document).at(-1)!.featureId;

const TOP = 'dvw_top' as DrawingViewId;
const FRONT = 'dvw_front' as DrawingViewId;

function view(viewId: DrawingViewId, bodyId: BodyId): DrawingView {
  return {
    viewId,
    orientation: viewId === TOP ? 'top' : 'front',
    bodyIds: [bodyId],
    centerMm: { x: 150, y: 150 },
    hiddenLines: false
  };
}

function table(viewId: DrawingViewId): DrawingAnnotation {
  return {
    annotationId: 'dann_holes' as DrawingAnnotationId,
    kind: 'hole-table',
    viewId,
    placementMm: { x: -40, y: -40 }
  };
}

/** A table's sizes column, or why it is broken. */
const sizes = (resolved: ReturnType<typeof resolveDrawingAnnotation>) =>
  resolved.ok && resolved.resolved.kind === 'hole-table'
    ? resolved.resolved.rows.map((row) => row[3])
    : resolved;

describe('M01 hole tables: the stored annotation', () => {
  it('is a view and a place, nothing measured of its own', () => {
    const views = new Set<string>([TOP]);
    expect(drawingAnnotationError(table(TOP), views, 'Table')).toBeNull();
    expect(
      drawingAnnotationError(
        { ...table(TOP), viewId: undefined },
        views,
        'Table'
      )
    ).toMatch(/lists no view's holes/);
    expect(
      drawingAnnotationError({ ...table(TOP), decimals: 2 }, views, 'Table')
    ).toMatch(/states no measured value/);
  });

  it('is refused on a document that declares an older schema', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(117);
    const document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 10 }
      }
    );
    const sheet = {
      sheetId: 'dsht_holes',
      name: 'Holes',
      paper: { size: 'A3', orientation: 'landscape' },
      scale: { numerator: 1, denominator: 1 },
      projectionAngle: 'third',
      titleBlock: {},
      source: { fingerprint: 'v1:test' },
      views: [view(TOP, last(document))],
      annotations: [table(TOP)]
    };
    const old = {
      ...document,
      schemaVersion: 116,
      drawings: { sheets: [sheet] }
    } as unknown as ProjectDocument;
    expect(() => assertDocumentContentSchema(old)).toThrow(
      /Hole tables require project schema v117/
    );
  });

  it('takes its view with one click and its place with the next', () => {
    const top = view(TOP, 'body_plate' as BodyId);
    let tool = startAnnotationTool('hole-table');
    const missed = applyAnnotationPick(tool, null, [10, 10], null, {});
    expect(missed.ok).toBe(false);
    const picked = applyAnnotationPick(tool, null, [150, 150], top, {});
    expect(picked.ok && picked.tool.viewId).toBe(TOP);
    tool = picked.ok ? picked.tool : tool;
    const placed = applyAnnotationPick(tool, null, [110, 90], null, {});
    expect(placed.ok).toBe(true);
    expect(
      draftAnnotation(
        placed.ok ? placed.tool : tool,
        'dann_new' as DrawingAnnotationId,
        { x: -40, y: -60 }
      )
    ).toEqual({
      annotationId: 'dann_new',
      kind: 'hole-table',
      viewId: TOP,
      placementMm: { x: -40, y: -60 }
    });
  });
});

describe('M01 hole tables: read from the model', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  /** The plate with a hole at world (x, y). */
  async function drill(
    document: ProjectDocument,
    x: number,
    y: number,
    extra: Partial<HoleInput>
  ): Promise<ProjectDocument> {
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
    return holeBody(document, {
      name: 'Hole',
      targetBodyId: last(document),
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      diameter: 8,
      depthMode: 'through',
      // From the face's centroid, which an earlier hole has moved; the
      // face's u runs along −y.
      position: {
        u: (face.geometry!.centroid ?? face.geometry!.center).y - y,
        v: x - (face.geometry!.centroid ?? face.geometry!.center).x
      },
      positionAnchor: 'centroid',
      ...extra
    }).document;
  }

  async function plate() {
    let document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 10 }
      }
    );
    const min = (await adapter.syncDocument(document)).bodyRepresentations[
      last(document)
    ]!.bbox.min;
    document = await drill(document, min.x + 15, min.y + 20, {});
    document = await drill(document, min.x + 40, min.y + 10, {
      diameter: 5,
      standard: { system: 'iso', size: 'M6', kind: 'tap-drill' }
    });
    document = patternBody(document, {
      name: 'Row',
      targetBodyId: last(document),
      patternKind: 'linear',
      count: 2,
      axis: 'x',
      spacing: 10,
      sourceFeatureIds: [lastFeature(document)]
    }).document;
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    return { document, derived };
  }

  it('lists every bore of the top view, smallest size first', async () => {
    const { document, derived } = await plate();
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, last(document)),
      derived.bodyRepresentations,
      'mm',
      holeCalloutLookup(document)
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
    expect(resolved.resolved.header).toEqual(['TAG', 'X', 'Y', 'SIZE']);
    expect(resolved.resolved.rows).toEqual([
      ['A1', '40', '10', 'Ø5 THRU, M6×1 TAP DRILL'],
      ['A2', '50', '10', 'Ø5 THRU, M6×1 TAP DRILL'],
      ['B1', '15', '20', 'Ø8 THRU']
    ]);
    // Each tag stands beside its bore in the view, up and right of its rim.
    const laid = layoutAnnotation(
      resolved.resolved,
      (u, v) => [u, v],
      1,
      [100, 100]
    );
    const tag = laid.texts.find((text) => text.text === 'B1' && text.x < 90);
    const min = derived.bodyRepresentations[last(document)]!.bbox.min;
    expect(tag?.x).toBeCloseTo(min.x + 15 + 4 * Math.SQRT1_2 + 0.8, 9);
    expect(tag?.y).toBeCloseTo(min.y + 20 + 4 * Math.SQRT1_2 + 0.8, 9);
  }, 180_000);

  it('is broken on a view that sees no bore down its axis', async () => {
    const { document, derived } = await plate();
    const resolved = resolveDrawingAnnotation(
      table(FRONT),
      view(FRONT, last(document)),
      derived.bodyRepresentations,
      'mm',
      holeCalloutLookup(document)
    );
    expect(resolved).toMatchObject({ ok: false, reason: 'no-holes' });
  }, 180_000);

  /** A plate with a Ø8 through hole and a Ø6 blind one, both from the top. */
  async function blindAndThrough() {
    let document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 10 }
      }
    );
    const min = (await adapter.syncDocument(document)).bodyRepresentations[
      last(document)
    ]!.bbox.min;
    document = await drill(document, min.x + 15, min.y + 20, {});
    document = await drill(document, min.x + 40, min.y + 20, {
      diameter: 6,
      depthMode: 'blind',
      depth: 4
    });
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    return { document, derived };
  }

  it('lists only the bores its view shows (review)', async () => {
    const { document, derived } = await blindAndThrough();
    const holes = holeCalloutLookup(document);
    const bottom = (hiddenLines: boolean): DrawingView => ({
      ...view(TOP, last(document)),
      orientation: 'bottom',
      hiddenLines
    });
    // From above both openings show.
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          view(TOP, last(document)),
          derived.bodyRepresentations,
          'mm',
          holes
        )
      )
    ).toEqual(['Ø6 × 4 DEEP', 'Ø8 THRU']);
    // From below the blind hole's floor is under the plate: drawn only as
    // a hidden line, and listed only where hidden lines are drawn.
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          bottom(false),
          derived.bodyRepresentations,
          'mm',
          holes
        )
      )
    ).toEqual(['Ø8 THRU']);
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          bottom(true),
          derived.bodyRepresentations,
          'mm',
          holes
        )
      )
    ).toEqual(['Ø6 × 4 DEEP', 'Ø8 THRU']);
  }, 180_000);

  it('lists only the bores inside a detail’s circle (review)', async () => {
    const { document, derived } = await blindAndThrough();
    const holes = holeCalloutLookup(document);
    const whole = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, last(document)),
      derived.bodyRepresentations,
      'mm',
      holes
    );
    if (!whole.ok || whole.resolved.kind !== 'hole-table')
      throw new Error('The top view lists its holes.');
    const eight = whole.resolved.tags.find((tag) => tag.r === 4)!;
    const detail: DrawingView = {
      ...view(TOP, last(document)),
      detail: {
        sourceViewId: TOP,
        label: 'A',
        center: { u: eight.u, v: eight.v },
        radius: 6,
        scale: { numerator: 2, denominator: 1 }
      }
    };
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          detail,
          derived.bodyRepresentations,
          'mm',
          holes
        )
      )
    ).toEqual(['Ø8 THRU']);
  }, 180_000);

  it('is broken by holes a whole-body pattern copied (review)', async () => {
    let document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 10 }
      }
    );
    const min = (await adapter.syncDocument(document)).bodyRepresentations[
      last(document)
    ]!.bbox.min;
    document = await drill(document, min.x + 15, min.y + 20, {});
    document = patternBody(document, {
      name: 'Plates',
      targetBodyId: last(document),
      patternKind: 'linear',
      count: 2,
      axis: 'x',
      spacing: 80
    }).document;
    const derived = await adapter.syncDocument(document);
    const named = derived.bodyRepresentations[
      last(document)
    ]!.topology!.faces.some((face) =>
      /^pattern\.face\.instance\.[^.]+\.hole\.face\.bore$/.test(
        face.reference?.lineageName ?? ''
      )
    );
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, last(document)),
      derived.bodyRepresentations,
      'mm',
      holeCalloutLookup(document)
    );
    // Where the copy's bore keeps its name, the table says it cannot list
    // it; it never lists the original alone.
    expect(resolved).toMatchObject(
      named ? { ok: false, reason: 'hole-unnamed' } : { ok: true }
    );
    if (!named && resolved.ok && resolved.resolved.kind === 'hole-table')
      expect(resolved.resolved.rows).toHaveLength(2);
  }, 180_000);

  it('is placed by the tool, which reads the holes it lists (review)', async () => {
    const { document, derived } = await plate();
    const annotation = table(TOP);
    const top = view(TOP, last(document));
    expect(
      draftRefusal(
        annotation,
        top,
        derived.bodyRepresentations,
        'mm',
        undefined,
        undefined,
        holeCalloutLookup(document)
      )
    ).toBeNull();
  }, 180_000);
});

describe('M01 hole tables: rows and sizes (review)', () => {
  /** A body of bare bores down Z: a cylinder face each, no mesh to hide them. */
  function bores(
    entries: { hole: string; x: number; z0: number; z1: number }[]
  ): AnnotationBodies {
    return {
      body_b: {
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: 10 } },
        mesh: {
          kind: 'mesh',
          vertices: new Float32Array(),
          indices: new Uint32Array()
        },
        topology: {
          faces: entries.map((entry, index) => ({
            hash: index + 1,
            reference: {
              producingFeatureId: entry.hole,
              lineageName: 'hole.face.bore'
            },
            geometry: {
              surfaceType: 'Cylinder',
              axisStart: { x: entry.x, y: 20, z: entry.z0 },
              axisEnd: { x: entry.x, y: 20, z: entry.z1 }
            }
          })),
          edges: []
        }
      }
    } as unknown as AnnotationBodies;
  }
  const callout = (diameter: number): HoleCallout => ({
    count: 1,
    diameter,
    depth: null,
    style: 'simple'
  });
  const topView = view(TOP, 'body_b' as BodyId);

  it('keeps two holes on one axis as two rows', () => {
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      topView,
      bores([
        { hole: 'feat_wide', x: 20, z0: 5, z1: 10 },
        { hole: 'feat_narrow', x: 20, z0: 0, z1: 5 }
      ]),
      'mm',
      (id) => (id === 'feat_wide' ? callout(12) : callout(6))
    );
    expect(sizes(resolved)).toEqual(['Ø6 THRU', 'Ø12 THRU']);
  });

  it('keeps one hole’s bore split at its seam, or along it, one row (#2824)', () => {
    // Its ends first, then the piece that joins them, and a seam's twin.
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      topView,
      bores([
        { hole: 'feat_thru', x: 20, z0: 0, z1: 4 },
        { hole: 'feat_thru', x: 20, z0: 8, z1: 10 },
        { hole: 'feat_thru', x: 20, z0: 4, z1: 8 },
        { hole: 'feat_thru', x: 20, z0: 4, z1: 0 }
      ]),
      'mm',
      () => callout(6)
    );
    expect(sizes(resolved)).toEqual(['Ø6 THRU']);
    // With no mesh to say what lies between pieces apart, a row each:
    // never one left out unsaid (#2824 re-check).
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          topView,
          bores([
            { hole: 'feat_thru', x: 20, z0: 6, z1: 10 },
            { hole: 'feat_thru', x: 20, z0: 0, z1: 4 }
          ]),
          'mm',
          () => callout(6)
        )
      )
    ).toEqual(['Ø6 THRU', 'Ø6 THRU']);
  });

  it('tells sizes apart by the model, not by the printed digits', () => {
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      topView,
      bores([
        { hole: 'feat_a', x: 10, z0: 0, z1: 10 },
        { hole: 'feat_b', x: 30, z0: 0, z1: 10 }
      ]),
      'mm',
      (id) => (id === 'feat_a' ? callout(5.01) : callout(5.04)),
      drawingNumberFormat({ decimals: 1 }, 'mm')
    );
    expect(
      resolved.ok && resolved.resolved.kind === 'hole-table'
        ? resolved.resolved.rows.map((row) => row[0])
        : resolved
    ).toEqual(['A1', 'B1']);
  });
});

describe('M01 hole tables: what the view shows (re-check)', () => {
  interface Bore {
    hole: string;
    x: number;
    y?: number;
    z0: number;
    z1: number;
    lineageName?: string;
  }
  /** A body of bores down Z, and flat squares of cover over them. */
  function body(
    bores: Bore[],
    covers: { x0: number; x1: number; y0: number; y1: number; z: number }[] = []
  ) {
    const vertices: number[] = [];
    const indices: number[] = [];
    for (const { x0, x1, y0, y1, z } of covers) {
      const at = vertices.length / 3;
      vertices.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
      indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    const xs = bores.map((bore) => bore.x);
    return {
      bbox: {
        min: { x: Math.min(...xs) - 10, y: 0, z: 0 },
        max: { x: Math.max(...xs) + 10, y: 40, z: 10 }
      },
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(vertices),
        indices: new Uint32Array(indices)
      },
      topology: {
        faces: bores.map((bore, index) => ({
          hash: index + 1,
          reference: {
            producingFeatureId: bore.hole,
            lineageName: bore.lineageName ?? 'hole.face.bore'
          },
          geometry: {
            surfaceType: 'Cylinder',
            radius: 4,
            axisStart: { x: bore.x, y: bore.y ?? 20, z: bore.z0 },
            axisEnd: { x: bore.x, y: bore.y ?? 20, z: bore.z1 }
          }
        })),
        edges: []
      }
    };
  }
  const eight = (extra: Partial<HoleCallout> = {}): HoleCallout => ({
    count: 1,
    diameter: 8,
    depth: null,
    style: 'simple',
    ...extra
  });
  const resolve = (
    bodies: Record<string, unknown>,
    holes: (id: string) => HoleCallout | null,
    hiddenLines = false
  ) =>
    resolveDrawingAnnotation(
      table(TOP),
      {
        ...view(TOP, Object.keys(bodies)[0] as BodyId),
        bodyIds: Object.keys(bodies) as BodyId[],
        hiddenLines
      },
      bodies as unknown as AnnotationBodies,
      'mm',
      holes
    );

  it('keeps one-size holes of two bodies on one axis as two rows', () => {
    const resolved = resolve(
      {
        body_upper: body([{ hole: 'feat_upper', x: 20, z0: 5, z1: 10 }]),
        body_lower: body([{ hole: 'feat_lower', x: 20, z0: 0, z1: 5 }])
      },
      () => eight(),
      true
    );
    expect(sizes(resolved)).toEqual(['Ø8 THRU', 'Ø8 THRU']);
  });

  it('keeps one hole’s bores with its body between them as two rows (#2824 review)', () => {
    // One hole's named bores on one axis (a feature pattern's copies a
    // whole-body pattern stacked): with a face of the body between them
    // they are two bores; with only air between, one bore across a gap.
    // A square of the body's elsewhere, so that it has a mesh to read.
    const aside = { x0: 0, x1: 2, y0: 0, y1: 2, z: 5 };
    const stacked = (
      covers: Parameters<typeof body>[1],
      upper = { z0: 6, z1: 10 }
    ) =>
      resolve(
        {
          body_stack: body(
            [
              { hole: 'feat_hole', x: 20, ...upper },
              { hole: 'feat_hole', x: 20, z0: 0, z1: 4 }
            ],
            [aside, ...(covers ?? [])]
          )
        },
        () => eight({ depth: 4 }),
        true
      );
    const two = ['Ø8 × 4 DEEP', 'Ø8 × 4 DEEP'];
    expect(sizes(stacked([{ x0: 10, x1: 30, y0: 10, y1: 30, z: 5 }]))).toEqual(
      two
    );
    // A strip across its axis, or anywhere across it short of its wall,
    // is still the body between them: read from every face, not sampled
    // (re-check).
    for (const [x0, x1] of [
      [18.9, 19.1],
      [23.1, 23.3],
      [16.7, 16.8]
    ] as const)
      expect(sizes(stacked([{ x0, x1, y0: 0, y1: 40, z: 5 }]))).toEqual(two);
    expect(
      sizes(stacked([{ x0: 19.5, x1: 20.5, y0: 0, y1: 40, z: 5 }]))
    ).toEqual(two);
    expect(
      sizes(stacked([{ x0: 22.5, x1: 23.5, y0: 0, y1: 40, z: 5 }]))
    ).toEqual(two);
    expect(sizes(stacked([]))).toEqual(['Ø8 × 4 DEEP']);
    // A piece far shorter than the probe's step back is read from inside
    // itself, not from the cover just before it (re-check).
    expect(
      sizes(
        stacked([{ x0: 10, x1: 30, y0: 10, y1: 30, z: 6.0025 }], {
          z0: 6,
          z1: 6.001
        })
      )
    ).toEqual(['Ø8 × 4 DEEP']);
  });

  /**
   * One hole's Ø8 bore pieces about (20, 20) down Z, each a wall of
   * triangles from `from` to `to` round the axis, between heights that may
   * slope with x; faces of the body across it, each a height over x and y
   * in 0.5 mm squares, or flat quads; which pieces the topology says meet
   * at an edge; and one hash for every piece, as two patches may share.
   */
  function walled(
    pieces: {
      from: number;
      to: number;
      bottom: (x: number) => number;
      top: (x: number) => number;
      /** Heights between, where its columns' triangles also end. */
      rings?: number[];
    }[],
    surfaces: ((x: number, y: number) => number)[],
    meeting: [number, number][] = [],
    quads: (readonly [number, number, number])[][] = [],
    hash?: number
  ) {
    const vertices: number[] = [];
    const indices: number[] = [];
    const faces = pieces.map(({ from, to, bottom, top, rings = [] }, index) => {
      const triangleStart = indices.length / 3;
      const steps = Math.round(((to - from) / (2 * Math.PI)) * 32);
      let low = Infinity;
      let high = -Infinity;
      for (let k = 0; k < steps; k += 1) {
        const at = vertices.length / 3;
        const levels = rings.length + 2;
        for (const t of [k, k + 1]) {
          const angle = from + ((to - from) * t) / steps;
          const x = 20 + 4 * Math.cos(angle);
          const y = 20 + 4 * Math.sin(angle);
          for (const z of [bottom(x), ...rings, top(x)]) vertices.push(x, y, z);
          low = Math.min(low, bottom(x));
          high = Math.max(high, top(x));
        }
        for (let level = 0; level + 1 < levels; level += 1) {
          const [a, b] = [at + level, at + level + 1];
          const [c, d] = [a + levels, b + levels];
          indices.push(a, c, d, a, d, b);
        }
      }
      return {
        hash: hash ?? index + 1,
        triangleStart,
        triangleCount: indices.length / 3 - triangleStart,
        reference: {
          producingFeatureId: 'feat_hole',
          lineageName: 'hole.face.bore'
        },
        geometry: {
          surfaceType: 'Cylinder',
          radius: 4,
          axisStart: { x: 20, y: 20, z: low },
          axisEnd: { x: 20, y: 20, z: high }
        }
      };
    });
    for (const height of surfaces)
      for (let i = 0; i < 20; i += 1)
        for (let j = 0; j < 20; j += 1) {
          const at = vertices.length / 3;
          for (const [x, y] of [
            [15 + i / 2, 15 + j / 2],
            [15.5 + i / 2, 15 + j / 2],
            [15.5 + i / 2, 15.5 + j / 2],
            [15 + i / 2, 15.5 + j / 2]
          ] as const)
            vertices.push(x, y, height(x, y));
          indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
        }
    for (const quad of quads) {
      const at = vertices.length / 3;
      for (const corner of quad) vertices.push(...corner);
      indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    const body = {
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: 10 } },
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(vertices),
        indices: new Uint32Array(indices)
      },
      topology: {
        faces,
        edges: meeting.map(([a, b], index) => ({
          hash: 100 + index,
          adjacentFaceHashes: [hash ?? a + 1, hash ?? b + 1]
        }))
      }
    };
    return sizes(resolve({ body_walled: body }, () => eight(), true));
  }
  const round = { from: 0, to: 2 * Math.PI };
  const flat = (z: number) => () => z;
  const sloped = (z: number, slope: number) => (x: number) =>
    z + slope * (x - 20);

  it('keeps one hole’s bores a sloped web parts as two rows (#2824 review)', () => {
    // A 1 mm web at 45° across the bore: the bores' sloped ends pass each
    // other along the axis, so their spans overlap with the web between.
    const two = ['Ø8 THRU', 'Ø8 THRU'];
    const parted = (z: number, slope: number, thick: number) =>
      walled(
        [
          { ...round, bottom: flat(0), top: sloped(z, slope) },
          { ...round, bottom: sloped(z + thick, slope), top: flat(10) }
        ],
        [sloped(z, slope), sloped(z + thick, slope)]
      );
    expect(parted(4.5, 1, 1)).toEqual(two);
    // Whatever the faces' hashes say: an edge naming both walls (the
    // lower's floor sharing the upper wall's hash, re-check), or one hash
    // for both.
    const webbed = (meeting: [number, number][], hash?: number) =>
      walled(
        [
          { ...round, bottom: flat(0), top: sloped(4.5, 1) },
          { ...round, bottom: sloped(5.5, 1), top: flat(10) }
        ],
        [sloped(4.5, 1), sloped(5.5, 1)],
        meeting,
        [],
        hash
      );
    expect(webbed([[0, 1]])).toEqual(two);
    expect(webbed([[0, 1]], 7)).toEqual(two);
    // A web tapered to nothing at one point of the rim, where the walls
    // touch but share no edge (re-check).
    const tapered = (x: number) => 4.5 + (x - 20) + (24 - x) / 8;
    expect(
      walled(
        [
          { ...round, bottom: flat(0), top: sloped(4.5, 1) },
          { ...round, bottom: tapered, top: flat(10) }
        ],
        [sloped(4.5, 1), tapered]
      )
    ).toEqual(two);
    // A curved web tapered to nothing at two opposite points of the rim,
    // where the walls touch at points but share no edge (re-check): with
    // the bores' spans overlapping, or meeting end to end.
    const lens = (lower: (x: number) => number) => (x: number) =>
      lower(x) + 1 - ((x - 20) / 4) ** 2;
    for (const lower of [sloped(5, 0.125), flat(5)])
      expect(
        walled(
          [
            { ...round, bottom: flat(0), top: lower },
            { ...round, bottom: lens(lower), top: flat(10) }
          ],
          [lower, lens(lower)]
        )
      ).toEqual(two);
    // A shallow web whose faces pass the bores' overlap (re-check).
    expect(parted(5, 0.13, 1)).toEqual(two);
    // A curved web, no one facet of which has a wall wholly each side
    // (re-check).
    const bowl = (z: number) => (x: number) => z + 0.15 * (x - 20) ** 2;
    expect(
      walled(
        [
          { ...round, bottom: flat(0), top: bowl(5) },
          { ...round, bottom: bowl(6), top: flat(10) }
        ],
        [bowl(5), bowl(6)]
      )
    ).toEqual(two);
    // Only air between them (a sloped slot): one bore across it.
    expect(
      walled(
        [
          { ...round, bottom: flat(0), top: sloped(4.5, 1) },
          { ...round, bottom: sloped(5.5, 1), top: flat(10) }
        ],
        []
      )
    ).toEqual(['Ø8 THRU']);
  });

  it('keeps one hole’s bore split at its seam over a sloped or stepped floor one row (#2824 re-check)', () => {
    // Two halves of one blind bore meeting at their seams, down to a floor
    // at 45° that crosses both halves' span: read from the mesh, with no
    // edges to say they meet, or one hash for both halves.
    const floor = sloped(4.3, 1);
    const halves = [
      { from: 0, to: Math.PI, bottom: floor, top: flat(10) },
      { from: Math.PI, to: 2 * Math.PI, bottom: floor, top: flat(10) }
    ];
    expect(walled(halves, [floor])).toEqual(['Ø8 THRU']);
    expect(walled(halves, [floor], [], [], 7)).toEqual(['Ø8 THRU']);
    // Down to a floor stepped at the seam: 3 under one half, 6 under the
    // other, a riser between.
    expect(
      walled(
        [
          { from: 0, to: Math.PI, bottom: flat(3), top: flat(10), rings: [6] },
          { from: Math.PI, to: 2 * Math.PI, bottom: flat(6), top: flat(10) }
        ],
        [],
        [],
        [
          [
            [15, 20, 3],
            [25, 20, 3],
            [25, 25, 3],
            [15, 25, 3]
          ],
          [
            [15, 15, 6],
            [25, 15, 6],
            [25, 20, 6],
            [15, 20, 6]
          ],
          [
            [15, 20, 3],
            [25, 20, 3],
            [25, 20, 6],
            [15, 20, 6]
          ]
        ]
      )
    ).toEqual(['Ø8 THRU']);
    // Open at one side, its halves sharing one seam 0.006 mm long, the
    // stepped floor and riser below and beside it (re-check).
    expect(
      walled(
        [
          {
            from: 0,
            to: Math.PI,
            bottom: flat(3),
            top: flat(6.006),
            rings: [6]
          },
          {
            from: Math.PI,
            to: 1.9 * Math.PI,
            bottom: flat(6),
            top: flat(10),
            rings: [6.006]
          }
        ],
        [],
        [],
        [
          [
            [15, 20, 3],
            [25, 20, 3],
            [25, 25, 3],
            [15, 25, 3]
          ],
          [
            [15, 15, 6],
            [25, 15, 6],
            [25, 20, 6],
            [15, 20, 6]
          ],
          [
            [15, 20, 3],
            [25, 20, 3],
            [25, 20, 6],
            [15, 20, 6]
          ]
        ]
      )
    ).toEqual(['Ø8 THRU']);
  });

  it('reads a perforated plate’s bores across a slot without reading every face per bore (#2824 review)', () => {
    // 20 × 20 through bores, each split by a slot, on a body of over
    // 100,000 triangles: once per bore over every triangle took tens of
    // seconds.
    const bores: Bore[] = [];
    for (let i = 0; i < 20; i += 1)
      for (let j = 0; j < 20; j += 1) {
        const x = 20 + i * 20;
        const y = 20 + j * 20;
        bores.push({ hole: 'feat_hole', x, y, z0: 6, z1: 10 });
        bores.push({ hole: 'feat_hole', x, y, z0: 0, z1: 4 });
      }
    const piece = body(bores);
    const vertices: number[] = [];
    const indices: number[] = [];
    // The slot's floor and roof, in 2 mm squares, clear of every bore.
    const nearest = (n: number) =>
      20 + 20 * Math.max(0, Math.min(19, Math.round((n - 20) / 20)));
    for (const z of [4, 6])
      for (let i = 0; i < 200; i += 1)
        for (let j = 0; j < 200; j += 1) {
          const x0 = 10 + i * 2;
          const y0 = 10 + j * 2;
          if (
            Math.hypot(x0 + 1 - nearest(x0 + 1), y0 + 1 - nearest(y0 + 1)) < 6
          )
            continue;
          const at = vertices.length / 3;
          vertices.push(x0, y0, z, x0 + 2, y0, z, x0 + 2, y0 + 2, z);
          vertices.push(x0, y0 + 2, z);
          indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
        }
    piece.mesh.vertices = new Float32Array(vertices);
    piece.mesh.indices = new Uint32Array(indices);
    expect(indices.length / 3).toBeGreaterThan(100_000);
    const started = performance.now();
    const listed = sizes(resolve({ body_plate: piece }, () => eight(), true));
    const took = performance.now() - started;
    expect(Array.isArray(listed) ? listed.length : listed).toBe(400);
    expect(took).toBeLessThan(10_000);
  }, 60_000);

  it('hides a bore a thin cover just over it hides, far from the origin', () => {
    const covered = body(
      [{ hole: 'feat_far', x: 10_000, z0: 0, z1: 10 }],
      [{ x0: 9_990, x1: 10_010, y0: 10, y1: 30, z: 10.3 }]
    );
    expect(resolve({ body_far: covered }, () => eight())).toMatchObject({
      ok: false,
      reason: 'no-holes'
    });
  });

  it('lists a bore a strip across its middle leaves showing', () => {
    const striped = body(
      [{ hole: 'feat_hole', x: 20, z0: 0, z1: 10 }],
      [{ x0: 19.5, x1: 20.5, y0: 0, y1: 40, z: 12 }]
    );
    expect(sizes(resolve({ body_strip: striped }, () => eight()))).toEqual([
      'Ø8 THRU'
    ]);
  });

  it('names the hole of a feature pattern copy its body was copied with', () => {
    const copied = body([
      { hole: 'feat_hole', x: 10, z0: 0, z1: 10 },
      {
        hole: 'feat_whole',
        x: 90,
        z0: 0,
        z1: 10,
        lineageName:
          'pattern.face.instance.2.pattern.face.instance.2.source.feat_hole.hole.face.bore'
      }
    ]);
    expect(
      sizes(
        resolve({ body_copied: copied }, (id) =>
          id === 'feat_hole' ? eight() : null
        )
      )
    ).toEqual(['Ø8 THRU', 'Ø8 THRU']);
  });

  it('gives one letter to one standard size however its keys are ordered', () => {
    const resolved = resolve(
      {
        body_std: body([
          { hole: 'feat_a', x: 10, z0: 0, z1: 10 },
          { hole: 'feat_b', x: 30, z0: 0, z1: 10 }
        ])
      },
      (id) =>
        id === 'feat_a'
          ? eight({
              standard: {
                system: 'iso',
                size: 'M8',
                kind: 'clearance',
                fit: 'normal'
              }
            })
          : eight({
              standard: {
                fit: 'normal',
                kind: 'clearance',
                size: 'M8',
                system: 'iso'
              }
            })
    );
    expect(
      resolved.ok && resolved.resolved.kind === 'hole-table'
        ? resolved.resolved.rows.map((row) => row[0])
        : resolved
    ).toEqual(['A1', 'A2']);
  });
});

describe('M01 hole tables: every bore the view sees (#2092, #2170, #2081)', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  /** The face of the last body facing out at its top, or its bottom. */
  async function endFace(
    document: ProjectDocument,
    side: 'top' | 'bottom' = 'top'
  ) {
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const sign = side === 'top' ? 1 : -1;
    return body.topology!.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        sign * (candidate.geometry.normal?.z ?? 0) > 0.999 &&
        Math.abs(
          (candidate.geometry.centroid ?? candidate.geometry.center).z -
            (side === 'top' ? body.bbox.max.z : body.bbox.min.z)
        ) < 1e-6
    )!;
  }

  /** A hole into the top (or the bottom) at world (x, y). */
  async function drill(
    document: ProjectDocument,
    x: number,
    y: number,
    input: Partial<HoleInput>,
    side: 'top' | 'bottom' = 'top'
  ): Promise<ProjectDocument> {
    const face = await endFace(document, side);
    // From the outer boundary's centroid, which no hole moves, along the
    // face's own U and V.
    const centre = face.geometry!.outerCentroid!;
    const axes = holePositionAxes(face.geometry!.normal!)!;
    const off = { x: x - centre.x, y: y - centre.y, z: 0 };
    const along = (axis: { x: number; y: number; z: number }) =>
      off.x * axis.x + off.y * axis.y;
    return holeBody(document, {
      name: 'Hole',
      targetBodyId: last(document),
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      diameter: 8,
      depthMode: 'through',
      position: { u: along(axes.u), v: along(axes.v) },
      positionAnchor: 'outer-centroid',
      ...input
    }).document;
  }

  /** `document` exported to STEP and imported into a project of its own. */
  async function roundTrip(document: ProjectDocument) {
    const built = await adapter.syncDocument(document);
    expect(built.warnings).toEqual([]);
    const stepText = await adapter.exportStep({ ...document, derived: built }, [
      last(document)
    ]);
    const imported = importStepBody(
      createProjectDocument('Imported', toUserId('user_m01')),
      {
        name: 'Imported',
        artifactId: 'artifact_imported',
        sourceName: 'imported.step',
        stepText
      }
    ).document;
    const derived = await adapter.syncDocument(imported);
    expect(derived.warnings).toEqual([]);
    return { document: imported, derived };
  }

  /** A 60 × 40 plate `depth` thick, its corner at the origin. */
  function plateOf(depth: number) {
    return addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth }
      }
    );
  }

  /** The callouts of `document` as built into `derived`. */
  const calloutsOf = (document: ProjectDocument, derived: DerivedState) =>
    holeCalloutLookup({ ...document, derived });

  const resolveTop = (
    document: ProjectDocument,
    bodies: AnnotationBodies,
    holes = holeCalloutLookup(document)
  ) =>
    resolveDrawingAnnotation(
      table(TOP),
      view(TOP, last(document)),
      bodies,
      'mm',
      holes
    );

  it('lists cut-extruded and patterned bores beside a native hole (#2092)', async () => {
    let document = addPrimitiveFeature(
      createProjectDocument('Flange', toUserId('user_m01')),
      {
        name: 'Flange',
        primitiveKind: 'cylinder',
        dimensions: { radius: 30, height: 8 }
      }
    );
    const flange = last(document);
    const bbox = (await adapter.syncDocument(document)).bodyRepresentations[
      flange
    ]!.bbox;
    const centre = {
      x: (bbox.min.x + bbox.max.x) / 2,
      y: (bbox.min.y + bbox.max.y) / 2
    };
    document = addSketchFeature(document, {
      name: 'Bore',
      plane: 'XY',
      offset: bbox.max.z,
      object: {
        objectKind: 'circle',
        radius: 3.7,
        centerX: centre.x + 20,
        centerY: centre.y
      }
    }).document;
    const sketchId = getLatestSketchId(document)!;
    document = extrudeSketch(document, {
      name: 'Bores',
      sketchId,
      distance: -(bbox.max.z - bbox.min.z),
      operation: 'cut',
      targetBodyId: flange,
      profiles: [
        {
          all: true as const,
          sourceEntityIds: findSketch(document, sketchId)!.objectIds
        }
      ]
    }).document;
    document = patternBody(document, {
      name: 'Bolt circle',
      targetBodyId: last(document),
      patternKind: 'circular',
      count: 6,
      axis: 'z',
      angleDeg: 360,
      sourceFeatureIds: [lastFeature(document)]
    }).document;
    document = await drill(document, centre.x, centre.y, { diameter: 5 });
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const resolved = resolveTop(document, derived.bodyRepresentations);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
    // The native hole keeps its callout; the six bores are read from their
    // geometry, and the flange's own outside (a boss) is no hole.
    expect(resolved.resolved.rows.map((row) => [row[0], row[3]])).toEqual([
      ['A1', 'Ø5 THRU'],
      ...[1, 2, 3, 4, 5, 6].map((n) => [`B${n}`, 'Ø7.4 THRU'])
    ]);
    expect(resolved.resolved.rows[0]!.slice(1, 3)).toEqual(['30', '30']);
    expect(resolved.resolved.rows.map((row) => row.slice(1, 3))).toContainEqual(
      ['50', '30']
    );
    expect(resolved.resolved.tags).toHaveLength(7);
    expect(resolved.resolved.unread).toBeUndefined();
    // Read with no callouts at all (as Auto-dimension reads the sheet), the
    // native hole is measured too, never broken for its missing name.
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          view(TOP, last(document)),
          derived.bodyRepresentations,
          'mm'
        )
      )
    ).toEqual(['Ø5 THRU', ...Array<string>(6).fill('Ø7.4 THRU')]);
    const top = view(TOP, last(document));
    expect(
      draftNotice(
        table(TOP),
        top,
        derived.bodyRepresentations,
        'mm',
        holeCalloutLookup(document)
      )
    ).toBeNull();
  }, 180_000);

  /** A 54 × 36 × 8 plate: a Ø4 hole and two 1/4-20 tapped holes, cosmetic. */
  async function tappedPlate() {
    let document = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 54, height: 36, depth: 8 }
      }
    );
    const min = (await adapter.syncDocument(document)).bodyRepresentations[
      last(document)
    ]!.bbox.min;
    document = await drill(document, min.x + 31, min.y + 27, { diameter: 4 });
    const tapped: Partial<HoleInput> = {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { cosmetic: true }
    };
    document = await drill(document, min.x + 15, min.y + 22, tapped);
    const modeled = lastFeature(document);
    document = await drill(document, min.x + 38, min.y + 13, tapped);
    return { document, modeled };
  }

  /** `document` with hole `featureId`'s thread cut, not cosmetic. */
  function modeledThread(
    document: ProjectDocument,
    featureId: FeatureId
  ): ProjectDocument {
    const next = structuredClone(document);
    for (const node of Object.values(next.nodes))
      if (
        node.kind === 'feature' &&
        node.featureId === featureId &&
        node.data.featureKind === 'hole' &&
        node.data.tapped
      )
        node.data = { ...node.data, tapped: {} };
    return next;
  }

  it('keeps a native tapped hole whose thread is modeled (#2170)', async () => {
    const { document: cosmetic, modeled } = await tappedPlate();
    const rows = [
      ['A1', '31', '27', 'Ø4 THRU'],
      ['B1', '15', '22', '1/4-20 UNC THRU'],
      ['B2', '38', '13', '1/4-20 UNC THRU']
    ];
    const before = await adapter.syncDocument(cosmetic);
    expect(before.warnings).toEqual([]);
    const listed = resolveTop(cosmetic, before.bodyRepresentations);
    expect(listed.ok && listed.resolved.kind === 'hole-table').toBe(true);
    if (!listed.ok || listed.resolved.kind !== 'hole-table') return;
    expect(listed.resolved.rows).toEqual(rows);

    // Thread form Modeled on the hole at X15 Y22 only: its bore is now the
    // thread's crests and roots, none of which names the hole.
    const document = modeledThread(cosmetic, modeled);
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    const bore = body.topology!.faces.filter(
      (face) =>
        face.geometry?.surfaceType === 'cylinder' &&
        Math.hypot(
          face.geometry.axisStart!.x - (body.bbox.min.x + 15),
          face.geometry.axisStart!.y - (body.bbox.min.y + 22)
        ) < 1e-6
    );
    // Crest and root: two radii, the hole's name on neither.
    expect(new Set(bore.map((face) => face.geometry!.radius)).size).toBe(2);
    expect(bore.some((face) => face.reference)).toBe(false);
    // The same table, updated, and a fresh one: one row each, as before.
    const updated = resolveTop(document, derived.bodyRepresentations);
    expect(updated.ok && updated.resolved.kind === 'hole-table').toBe(true);
    if (!updated.ok || updated.resolved.kind !== 'hole-table') return;
    expect(updated.resolved.rows).toEqual(rows);
    expect(updated.resolved.tags.map((tag) => tag.text)).toEqual([
      'A1',
      'B1',
      'B2'
    ]);
    expect(updated.resolved.unread).toBeUndefined();
    expect(
      draftRefusal(
        table(TOP),
        view(TOP, last(document)),
        derived.bodyRepresentations,
        'mm',
        undefined,
        undefined,
        holeCalloutLookup(document)
      )
    ).toBeNull();
  }, 180_000);

  it('calls out a fresh diameter on a modeled tap’s drill rim as its thread (#2291)', async () => {
    const { document: cosmetic, modeled } = await tappedPlate();
    const document = modeledThread(cosmetic, modeled);
    const derived = await adapter.syncDocument(document);
    const bodyId = last(document);
    const body = derived.bodyRepresentations[bodyId]!;
    const top = view(TOP, bodyId);
    /** The top rim of `radius` about the axis at plate (x, y). */
    const rim = (x: number, y: number, radius: number) =>
      body.topology!.edges.find(
        (edge) =>
          edge.curve?.circle &&
          Math.abs(edge.curve.circle.radius - radius) < 1e-6 &&
          Math.abs(edge.curve.circle.center.z - body.bbox.max.z) < 1e-6 &&
          Math.hypot(
            edge.curve.circle.center.x - (body.bbox.min.x + x),
            edge.curve.circle.center.y - (body.bbox.min.y + y)
          ) < 1e-6
      );
    const label = (
      edge: ReturnType<typeof rim>,
      holes: HoleCalloutLookup = calloutsOf(document, derived)
    ) => {
      expect(edge).toBeDefined();
      const resolved = resolveDrawingAnnotation(
        {
          annotationId: 'dann_d' as DrawingAnnotationId,
          kind: 'diameter',
          viewId: TOP,
          // A fresh pick: the modeled rim carries only its hash.
          edge: {
            bodyId,
            hash: edge!.hash,
            ...(edge!.reference ? { reference: edge!.reference } : {})
          },
          placementMm: { x: 10, y: 10 }
        },
        top,
        derived.bodyRepresentations,
        'mm',
        holes
      );
      return resolved.ok ? resolved.resolved.label : resolved;
    };
    const drill = 5.1054 / 2;
    // The modeled tap's drill rim, which names no hole, reads its thread as
    // the cosmetic tap's rim does.
    const modeledRim = rim(15, 22, drill);
    expect(
      body.topology!.faces.some(
        (face) =>
          modeledRim!.adjacentFaceHashes?.includes(face.hash) &&
          face.reference &&
          holeOfBoreFace(face.reference)
      )
    ).toBe(false);
    expect(label(modeledRim)).toBe('1/4-20 UNC THRU');
    expect(label(rim(38, 13, drill))).toBe('1/4-20 UNC THRU');
    // The thread's major diameter is no tap drill: measured, as before.
    expect(label(rim(15, 22, 6.35 / 2))).toBe('Ø6.35');
    // The plain Ø4 hole is still its diameter.
    expect(label(rim(31, 27, 2))).toBe('Ø4');
    // Only a hole placed on the rim's axis lends it a thread: with the
    // modeled tap's bore read elsewhere, the rim is its diameter alone.
    const holes = calloutsOf(document, derived);
    const elsewhere: HoleCalloutLookup = Object.assign(
      (featureId: FeatureId) => holes(featureId),
      {
        holeIds: () => holes.holeIds!(),
        holePlacement: (featureId: FeatureId, body: BodyId) => {
          const placement = holes.holePlacement!(featureId, body);
          return {
            ...placement,
            bores: placement.bores.map((bore) => ({
              ...bore,
              axis: bore.axis && {
                ...bore.axis,
                point: { ...bore.axis.point, x: bore.axis.point.x + 1 }
              }
            }))
          };
        }
      }
    );
    expect(label(modeledRim, elsewhere)).toBe('Ø5.11');
  }, 180_000);

  /** A fresh diameter's label on `edge` of body `bodyId`, in `viewed`. */
  function rimLabel(
    document: ProjectDocument,
    bodies: AnnotationBodies,
    viewed: DrawingView,
    bodyId: BodyId,
    edge: { hash: number } | undefined
  ) {
    expect(edge).toBeDefined();
    const resolved = resolveDrawingAnnotation(
      {
        annotationId: 'dann_d' as DrawingAnnotationId,
        kind: 'diameter',
        viewId: viewed.viewId,
        edge: { bodyId, hash: edge!.hash },
        placementMm: { x: 10, y: 10 }
      },
      viewed,
      bodies,
      'mm',
      // Read from the document's own build, which `document` carries.
      holeCalloutLookup(document)
    );
    return resolved.ok ? resolved.resolved.label : resolved;
  }

  it('lends a modeled tap’s thread to no coaxial bore past material (#2291 review)', async () => {
    // A 1/4-20 tap modeled through a 12 plate, a second plate joined under
    // it, and a plain bore of the tap drill's size 6 into the bottom: one
    // axis, one diameter, 6 of material between them.
    let document = plateOf(12);
    document = await drill(document, 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: {}
    });
    const plate = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Under',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 12 }
    });
    document = transformBody(document, {
      name: 'Lower',
      targetBodyId: last(document),
      translation: { x: 0, y: 0, z: -12 }
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    document = await drill(
      document,
      15,
      22,
      { diameter: 5.1054, depthMode: 'blind', depth: 6 },
      'bottom'
    );
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const body = derived.bodyRepresentations[bodyId]!;
    const rimAt = (z: number) =>
      body.topology!.edges.find(
        (edge) =>
          edge.curve?.circle &&
          Math.abs(edge.curve.circle.radius - 5.1054 / 2) < 1e-6 &&
          Math.abs(edge.curve.circle.center.z - z) < 1e-6 &&
          Math.hypot(
            edge.curve.circle.center.x - 15,
            edge.curve.circle.center.y - 22
          ) < 1e-6
      );
    const top = view(TOP, bodyId);
    const bottom: DrawingView = { ...top, orientation: 'bottom' };
    // The tap's own rim reads its thread; the plain bore's its diameter.
    expect(
      rimLabel(document, derived.bodyRepresentations, top, bodyId, rimAt(12))
    ).toBe('1/4-20 UNC THRU');
    expect(
      rimLabel(
        document,
        derived.bodyRepresentations,
        bottom,
        bodyId,
        rimAt(-12)
      )
    ).toBe('Ø5.11');
    // Nor where the plain bore's faces name no hole (a cut, an import):
    // its cylinder meets none of the thread's roots.
    const unnamed: AnnotationBodies = {
      ...derived.bodyRepresentations,
      [bodyId]: {
        ...body,
        topology: {
          ...body.topology!,
          faces: body.topology!.faces.map((face) =>
            face.reference && holeOfBoreFace(face.reference)
              ? { ...face, reference: undefined }
              : face
          )
        }
      }
    };
    expect(rimLabel(document, unnamed, bottom, bodyId, rimAt(-12))).toBe(
      'Ø5.11'
    );
    expect(rimLabel(document, unnamed, top, bodyId, rimAt(12))).toBe(
      '1/4-20 UNC THRU'
    );
  }, 180_000);

  /** The circular edge of `radius` centred at (x, y, z) in `body`. */
  const rimOf = (
    body: AnnotationBodies[string],
    x: number,
    y: number,
    z: number,
    radius: number
  ) =>
    body!.topology!.edges.find(
      (edge) =>
        edge.curve?.circle &&
        Math.abs(edge.curve.circle.radius - radius) < 1e-6 &&
        Math.hypot(
          edge.curve.circle.center.x - x,
          edge.curve.circle.center.y - y,
          edge.curve.circle.center.z - z
        ) < 1e-6
    );

  /** `bodies` with body `bodyId`'s bores naming no hole (a cut, an import). */
  const unnamedBores = (
    bodies: AnnotationBodies,
    bodyId: BodyId
  ): AnnotationBodies => {
    const body = bodies[bodyId]!;
    return {
      ...bodies,
      [bodyId]: {
        ...body,
        topology: {
          ...body.topology!,
          faces: body.topology!.faces.map((face) =>
            face.reference && holeOfBoreFace(face.reference)
              ? { ...face, reference: undefined }
              : face
          )
        }
      }
    };
  };

  it('calls out both drill rims of a modeled tap stopped short of its bore (#2291 re-check)', async () => {
    // A 1/4-20 thread modeled 5 into a Ø5.1054 bore through a 12 plate: the
    // drill beyond the thread is the same tapped hole's.
    let document = plateOf(12);
    document = await drill(document, 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length: 5 }
    });
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const bodies = derived.bodyRepresentations;
    const top = view(TOP, bodyId);
    const bottom: DrawingView = { ...top, orientation: 'bottom' };
    const drillRadius = 5.1054 / 2;
    const callout = '1/4-20 UNC × 5 DEEP, Ø5.11 THRU';
    for (const read of [
      bodies,
      unnamedBores(bodies, bodyId)
    ] as AnnotationBodies[]) {
      expect(
        rimLabel(
          document,
          read,
          top,
          bodyId,
          rimOf(read[bodyId], 15, 22, 12, drillRadius)
        )
      ).toBe(callout);
      expect(
        rimLabel(
          document,
          read,
          bottom,
          bodyId,
          rimOf(read[bodyId], 15, 22, 0, drillRadius)
        )
      ).toBe(callout);
    }
  }, 180_000);

  it('lends a modeled tap’s thread to no bore inside a coaxial boss of its major diameter (#2291 re-check)', async () => {
    // A 1/4-20 tap modeled through a 12 plate, a plate joined under it and a
    // Ø6.35 boss under that, a bore of the tap drill's size 3 into the boss:
    // the boss's outside is the thread's major diameter on its axis, but no
    // bore.
    let document = plateOf(12);
    document = await drill(document, 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: {}
    });
    const plate = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Under',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 12 }
    });
    document = transformBody(document, {
      name: 'Lower',
      targetBodyId: last(document),
      translation: { x: 0, y: 0, z: -12 }
    }).document;
    const under = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Boss',
      primitiveKind: 'cylinder',
      dimensions: { radius: 6.35 / 2, height: 6 }
    });
    const boss = last(document);
    const bbox = (await adapter.syncDocument(document)).bodyRepresentations[
      boss
    ]!.bbox;
    document = transformBody(document, {
      name: 'Place boss',
      targetBodyId: boss,
      translation: {
        x: 15 - (bbox.min.x + bbox.max.x) / 2,
        y: 22 - (bbox.min.y + bbox.max.y) / 2,
        z: -12 - bbox.max.z
      }
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, under, boss]
    }).document;
    document = await drill(
      document,
      15,
      22,
      { diameter: 5.1054, depthMode: 'blind', depth: 3 },
      'bottom'
    );
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const bodies = derived.bodyRepresentations;
    const top = view(TOP, bodyId);
    const bottom: DrawingView = { ...top, orientation: 'bottom' };
    const drillRadius = 5.1054 / 2;
    // The boss is there: its outside, the thread's major diameter.
    expect(rimOf(bodies[bodyId], 15, 22, -18, 6.35 / 2)).toBeDefined();
    for (const read of [
      bodies,
      unnamedBores(bodies, bodyId)
    ] as AnnotationBodies[]) {
      expect(
        rimLabel(
          document,
          read,
          bottom,
          bodyId,
          rimOf(read[bodyId], 15, 22, -18, drillRadius)
        )
      ).toBe('Ø5.11');
      expect(
        rimLabel(
          document,
          read,
          top,
          bodyId,
          rimOf(read[bodyId], 15, 22, 12, drillRadius)
        )
      ).toBe('1/4-20 UNC THRU');
    }
  }, 180_000);

  /**
   * A 12 plate with a 1/4-20 tap modeled through it (`length`: stopped
   * short), and a 12 plate joined under it, both corners at the origin.
   */
  async function tapOverPlate(tapped: { length?: number } = {}) {
    let document = plateOf(12);
    document = await drill(document, 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped
    });
    const plate = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Under',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 12 }
    });
    document = transformBody(document, {
      name: 'Lower',
      targetBodyId: last(document),
      translation: { x: 0, y: 0, z: -12 }
    }).document;
    return booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
  }

  it('lends a modeled tap’s thread to no counterbored pilot whose recess is its major diameter (#2291 re-check)', async () => {
    // Under the tap, 12 of material, then from the bottom a Ø6.35 recess 3
    // deep and a Ø5.1054 pilot 3 past it: the recess is the thread's major
    // diameter on its axis and meets the pilot at the shoulder, no root.
    let document = await tapOverPlate();
    document = await drill(
      document,
      15,
      22,
      {
        style: 'counterbore',
        diameter: 5.1054,
        depthMode: 'blind',
        depth: 6,
        counterboreDiameter: 6.35,
        counterboreDepth: 3
      },
      'bottom'
    );
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const bodies = derived.bodyRepresentations;
    const bottom: DrawingView = {
      ...view(TOP, bodyId),
      orientation: 'bottom'
    };
    const drillRadius = 5.1054 / 2;
    expect(rimOf(bodies[bodyId], 15, 22, -12, 6.35 / 2)).toBeDefined();
    for (const read of [
      bodies,
      unnamedBores(bodies, bodyId)
    ] as AnnotationBodies[])
      expect(
        rimLabel(
          document,
          read,
          bottom,
          bodyId,
          rimOf(read[bodyId], 15, 22, -9, drillRadius)
        )
      ).toBe('Ø5.11');
  }, 180_000);

  it('chains no bore across a thin floor to a modeled tap far from the origin (#2291 re-check)', async () => {
    // A tap modeled 5 into the top of a 12 plate, its plain drill out the
    // bottom onto the plate joined under it, a Ø5.1054 pocket 11.95 up into
    // that from below, 0.05 short of the drill: all moved 100 000 along X.
    let document = await tapOverPlate({ length: 5 });
    document = await drill(
      document,
      15,
      22,
      { diameter: 5.1054, depthMode: 'blind', depth: 11.95 },
      'bottom'
    );
    const far = 100_000;
    document = transformBody(document, {
      name: 'Far',
      targetBodyId: last(document),
      translation: { x: far, y: 0, z: 0 }
    }).document;
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const bodies = derived.bodyRepresentations;
    const top = view(TOP, bodyId);
    const bottom: DrawingView = { ...top, orientation: 'bottom' };
    const drillRadius = 5.1054 / 2;
    for (const read of [
      bodies,
      unnamedBores(bodies, bodyId)
    ] as AnnotationBodies[]) {
      // The tap still reads its thread at its own rim.
      expect(
        rimLabel(
          document,
          read,
          top,
          bodyId,
          rimOf(read[bodyId], far + 15, 22, 12, drillRadius)
        )
      ).toBe('1/4-20 UNC × 5 DEEP, Ø5.11 THRU');
      expect(
        rimLabel(
          document,
          read,
          bottom,
          bodyId,
          rimOf(read[bodyId], far + 15, 22, -12, drillRadius)
        )
      ).toBe('Ø5.11');
    }
  }, 180_000);

  it('lends a scaled modeled tap’s thread to no edge its scale makes the drill’s size (#2291 review)', async () => {
    // Scaled down by drill / major, the modeled tap's major diameter is the
    // stored tap drill's: still the thread's root, not a tap drill.
    const { document: cosmetic, modeled } = await tappedPlate();
    let document = modeledThread(cosmetic, modeled);
    document = transformBody(document, {
      name: 'Shrink',
      targetBodyId: last(document),
      translation: { x: 0, y: 0, z: 0 },
      scale: 5.1054 / 6.35
    }).document;
    const derived = await adapter.syncDocument(document);
    document = { ...document, derived };
    const bodyId = last(document);
    const body = derived.bodyRepresentations[bodyId]!;
    const rims = body.topology!.edges.filter(
      (edge) =>
        edge.curve?.circle &&
        Math.abs(edge.curve.circle.radius - 5.1054 / 2) < 1e-6 &&
        Math.abs(edge.curve.circle.center.z - body.bbox.max.z) < 1e-6
    );
    expect(rims.length).toBeGreaterThan(0);
    for (const rim of rims)
      expect(
        rimLabel(
          document,
          derived.bodyRepresentations,
          view(TOP, bodyId),
          bodyId,
          rim
        )
      ).toBe('Ø5.11');
  }, 180_000);

  it('reads an imported STEP’s holes from their geometry (#2081)', async () => {
    let source = addPrimitiveFeature(
      createProjectDocument('Housing', toUserId('user_m01')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 10 }
      }
    );
    const min = (await adapter.syncDocument(source)).bodyRepresentations[
      last(source)
    ]!.bbox.min;
    source = await drill(source, min.x + 10, min.y + 10, { diameter: 6.6 });
    source = await drill(source, min.x + 50, min.y + 10, { diameter: 6.6 });
    source = await drill(source, min.x + 10, min.y + 30, {
      diameter: 4.8,
      depthMode: 'blind',
      depth: 4
    });
    source = await drill(source, min.x + 35, min.y + 25, {
      style: 'counterbore',
      diameter: 8,
      counterboreDiameter: 14,
      counterboreDepth: 3
    });
    const built = await adapter.syncDocument(source);
    expect(built.warnings).toEqual([]);
    const stepText = await adapter.exportStep({ ...source, derived: built }, [
      last(source)
    ]);
    const imported = importStepBody(
      createProjectDocument('Imported housing', toUserId('user_m01')),
      {
        name: 'Imported housing',
        artifactId: 'artifact_housing',
        sourceName: 'housing.step',
        stepText
      }
    ).document;
    const derived = await adapter.syncDocument(imported);
    expect(derived.warnings).toEqual([]);
    const resolved = resolveTop(imported, derived.bodyRepresentations);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
    expect(resolved.resolved.rows).toEqual([
      ['A1', '10', '30', 'Ø4.8 × 4 DEEP'],
      ['B1', '10', '10', 'Ø6.6 THRU'],
      ['B2', '50', '10', 'Ø6.6 THRU'],
      ['C1', '35', '25', 'Ø8 THRU, CBORE Ø14 × 3 DEEP']
    ]);
    // With no callouts to read at all, it still lists them.
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          view(TOP, last(imported)),
          derived.bodyRepresentations,
          'mm'
        )
      )
    ).toHaveLength(4);
    // A view across the holes still sees none down its axis.
    expect(
      resolveDrawingAnnotation(
        table(FRONT),
        view(FRONT, last(imported)),
        derived.bodyRepresentations,
        'mm',
        holeCalloutLookup(imported)
      )
    ).toMatchObject({ ok: false, reason: 'no-holes' });
  }, 180_000);
  it('lists two blind bores that meet nowhere as the one the view looks into (round 2)', async () => {
    // A 12 plate, Ø6 coaxial bores 3 deep from the top and 4 from the
    // bottom, 5 of solid between them.
    let source = plateOf(12);
    source = await drill(source, 20, 20, {
      diameter: 6,
      depthMode: 'blind',
      depth: 3
    });
    source = await drill(
      source,
      20,
      20,
      { diameter: 6, depthMode: 'blind', depth: 4 },
      'bottom'
    );
    const { document, derived } = await roundTrip(source);
    expect(resolveTop(document, derived.bodyRepresentations)).toMatchObject({
      ok: true,
      resolved: { rows: [['A1', '20', '20', 'Ø6 × 3 DEEP']] }
    });
    // From below, the other one.
    const bottom: DrawingView = {
      ...view(TOP, last(document)),
      orientation: 'bottom'
    };
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          bottom,
          derived.bodyRepresentations,
          'mm'
        )
      )
    ).toEqual(['Ø6 × 4 DEEP']);
  }, 180_000);

  it('reads a through bore through by its own body, not a plate behind it (round 2)', async () => {
    const { document, derived } = await roundTrip(
      await drill(plateOf(12), 20, 20, { diameter: 6 })
    );
    const plate = last(document);
    // A separate plate 1 below it, in the same view.
    let backed = addPrimitiveFeature(document, {
      name: 'Backing',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 2 }
    });
    backed = transformBody(backed, {
      name: 'Lower',
      targetBodyId: last(backed),
      translation: { x: 0, y: 0, z: -3 }
    }).document;
    const both = await adapter.syncDocument(backed);
    expect(both.warnings).toEqual([]);
    const top: DrawingView = {
      ...view(TOP, plate),
      bodyIds: [plate, last(backed)]
    };
    const read = (bodies: AnnotationBodies) =>
      sizes(resolveDrawingAnnotation(table(TOP), top, bodies, 'mm'));
    expect(read(derived.bodyRepresentations)).toEqual(['Ø6 THRU']);
    expect(read(both.bodyRepresentations)).toEqual(['Ø6 THRU']);
  }, 180_000);

  it('tells modeled threads of one size apart by their own hole (round 2)', async () => {
    // Two 1/4-20 taps through a 12 plate, threaded 5 and 8 deep.
    let document = plateOf(12);
    const tap = (length: number): Partial<HoleInput> => ({
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length }
    });
    document = await drill(document, 15, 22, tap(5));
    document = await drill(document, 38, 13, tap(8));
    const derived = await adapter.syncDocument(document);
    const body = derived.bodyRepresentations[last(document)]!;
    // Neither bore names its hole.
    expect(
      body.topology!.faces.some((face) =>
        /hole\.face\.bore$/.test(face.reference?.lineageName ?? '')
      )
    ).toBe(false);
    const resolved = resolveTop(
      document,
      derived.bodyRepresentations,
      calloutsOf(document, derived)
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
    expect(resolved.resolved.rows.map((row) => row.slice(1)).sort()).toEqual([
      ['15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU'],
      ['38', '13', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU']
    ]);
    expect(resolved.resolved.unread).toBeUndefined();
    // Where it cannot tell whose axis is whose, it lists neither as a bare
    // drill: both are unread.
    const blind = holeCalloutLookup(document);
    expect(
      blind.holePlacement?.(lastFeature(document), last(document))
    ).toEqual({ owned: true, bores: [{ axis: null, mirrored: false }] });
    expect(
      resolveTop(document, derived.bodyRepresentations, blind)
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
  }, 180_000);

  it('reads a stepped blind hole’s depth from its entry, and draws it whole (round 2)', async () => {
    let source = plateOf(12);
    source = await drill(source, 15, 20, {
      style: 'counterbore',
      diameter: 6,
      depthMode: 'blind',
      depth: 9,
      counterboreDiameter: 10,
      counterboreDepth: 3
    });
    source = await drill(source, 45, 20, {
      style: 'countersink',
      diameter: 6,
      depthMode: 'blind',
      depth: 7,
      countersinkDiameter: 12,
      countersinkAngleDeg: 90
    });
    const built = await adapter.syncDocument(source);
    // The model's own table: depth from the entry face.
    expect(sizes(resolveTop(source, built.bodyRepresentations))).toEqual([
      'Ø6 × 7 DEEP',
      'Ø6 × 9 DEEP'
    ]);
    const { document, derived } = await roundTrip(source);
    const resolved = resolveTop(document, derived.bodyRepresentations);
    expect(sizes(resolved)).toEqual([
      'Ø6 × 9 DEEP, CBORE Ø10 × 3 DEEP',
      'Ø6 × 7 DEEP, CSK Ø12 × 90°'
    ]);
    // Drawn on the sheet as it reads: no size cut short.
    if (!resolved.ok) return;
    const laid = layoutAnnotation(
      resolved.resolved,
      (u, v) => [u, v],
      1,
      [100, 100]
    );
    const drawn = laid.texts.map((text) => text.text);
    expect(drawn).toContain('Ø6 × 9 DEEP, CBORE Ø10 × 3 DEEP');
    expect(drawn).toContain('Ø6 × 7 DEEP, CSK Ø12 × 90°');
    expect(drawn.some((text) => text.endsWith('...'))).toBe(false);
  }, 180_000);

  it('reads an imported countersink’s included angle from its cone (#3162)', async () => {
    // Remus's cone halfAngle is from the radial plane: on main an 82°
    // countersink read 98°, a 120° one 60°.
    let source = plateOf(12);
    source = await drill(source, 15, 20, {
      style: 'countersink',
      diameter: 6,
      depthMode: 'blind',
      depth: 7,
      countersinkDiameter: 12,
      countersinkAngleDeg: 82
    });
    source = await drill(source, 45, 20, {
      style: 'countersink',
      diameter: 6,
      depthMode: 'blind',
      depth: 7,
      countersinkDiameter: 12,
      countersinkAngleDeg: 120
    });
    const { document, derived } = await roundTrip(source);
    expect(sizes(resolveTop(document, derived.bodyRepresentations))).toEqual([
      'Ø6 × 7 DEEP, CSK Ø12 × 82°',
      'Ø6 × 7 DEEP, CSK Ø12 × 120°'
    ]);
  }, 180_000);
  it('reads a through bore under an overhang of its own body as through (round 3)', async () => {
    // A bracket: a 12 lower flange, a 1 air gap, a 4 upper flange, joined
    // at one end; a Ø6 bore through the lower flange alone, from below.
    let source = addPrimitiveFeature(
      createProjectDocument('Bracket', toUserId('user_m01')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 40, depth: 17 }
      }
    );
    const block = last(source);
    source = addPrimitiveFeature(source, {
      name: 'Gap',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 42, depth: 1 }
    });
    const gap = last(source);
    source = transformBody(source, {
      name: 'Place gap',
      targetBodyId: gap,
      translation: { x: 5, y: -1, z: 12 }
    }).document;
    source = booleanBodies(source, {
      name: 'Bracket',
      operation: 'subtract',
      targetBodyIds: [block, gap]
    }).document;
    source = await drill(
      source,
      30,
      20,
      { diameter: 6, depthMode: 'blind', depth: 12.5 },
      'bottom'
    );
    const { document, derived } = await roundTrip(source);
    const seen: DrawingView = {
      ...view(TOP, last(document)),
      hiddenLines: true
    };
    expect(
      sizes(
        resolveDrawingAnnotation(
          table(TOP),
          seen,
          derived.bodyRepresentations,
          'mm'
        )
      )
    ).toEqual(['Ø6 THRU']);
  }, 180_000);

  it('takes a moved tap’s callout from its own body’s hole (round 3)', async () => {
    const tap = (length: number): Partial<HoleInput> => ({
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length }
    });
    // The lower 12 plate, tapped 5 deep at (15, 20).
    let document = plateOf(12);
    document = await drill(document, 15, 20, tap(5));
    const lower = last(document);
    // The upper one, 13 up, tapped 8 deep at (30, 20).
    document = addPrimitiveFeature(document, {
      name: 'Upper',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 12 }
    });
    document = transformBody(document, {
      name: 'Raise',
      targetBodyId: last(document),
      translation: { x: 0, y: 0, z: 13 }
    }).document;
    document = await drill(document, 30, 20, tap(8));
    const upper = last(document);
    // The lower plate moved 15 along X: its tap now under the upper's.
    document = transformBody(document, {
      name: 'Slide',
      targetBodyId: lower,
      translation: { x: 15, y: 0, z: 0 }
    }).document;
    // Modeled threads raise print advice only.
    const derived = await adapter.syncDocument(document);
    expect(
      derived.warnings.every((warning) =>
        /Printed upright|crest flat/.test(warning)
      )
    ).toBe(true);
    const seen: DrawingView = {
      ...view(TOP, upper),
      bodyIds: [upper, lower],
      hiddenLines: true
    };
    const holes = calloutsOf(document, derived);
    const listed = sizes(
      resolveDrawingAnnotation(
        table(TOP),
        seen,
        derived.bodyRepresentations,
        'mm',
        holes
      )
    );
    expect(Array.isArray(listed) ? [...listed].sort() : listed).toEqual([
      '1/4-20 UNC × 5 DEEP, Ø5.11 THRU',
      '1/4-20 UNC × 8 DEEP, Ø5.11 THRU'
    ]);
    // A bore no hole of its own body explains takes no other body's
    // callout: the lower plate's, read with the upper plate's hole only.
    const upperOnly: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => holes(id),
      {
        holeIds: () => (holes.holeIds?.() ?? []).slice(-1),
        holePlacement: holes.holePlacement
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        { ...seen, bodyIds: [lower] },
        derived.bodyRepresentations,
        'mm',
        upperOnly
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
  }, 180_000);
  /** `document` with a primitive added, its box's lower centre at `at`. */
  async function placedPrimitive(
    document: ProjectDocument,
    primitive: Parameters<typeof addPrimitiveFeature>[1],
    at: { x: number; y: number; z: number }
  ): Promise<ProjectDocument> {
    let next = addPrimitiveFeature(document, primitive);
    const bodyId = last(next);
    const box = (await adapter.syncDocument(next)).bodyRepresentations[bodyId]!
      .bbox;
    next = transformBody(next, {
      name: `Place ${primitive.name}`,
      targetBodyId: bodyId,
      translation: {
        x: at.x - (box.min.x + box.max.x) / 2,
        y: at.y - (box.min.y + box.max.y) / 2,
        z: at.z - box.min.z
      }
    }).document;
    return next;
  }

  /** A 60 × 40 × 12 plate with `tools`, joined into one, cut from it. */
  async function cutPlate(
    tools: {
      primitive: Parameters<typeof addPrimitiveFeature>[1];
      at: { x: number; y: number; z: number };
    }[]
  ): Promise<ProjectDocument> {
    let document = plateOf(12);
    const plate = last(document);
    const cut: BodyId[] = [];
    for (const tool of tools) {
      document = await placedPrimitive(document, tool.primitive, tool.at);
      cut.push(last(document));
    }
    let tool = cut[0]!;
    if (cut.length > 1) {
      document = booleanBodies(document, {
        name: 'Tool',
        operation: 'union',
        targetBodyIds: cut
      }).document;
      tool = last(document);
    }
    return booleanBodies(document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [plate, tool]
    }).document;
  }

  it('reads a drill point that breaks through as through, one inside as blind (round 4)', async () => {
    const bore = (from: number) => ({
      primitive: {
        name: 'Bore',
        primitiveKind: 'cylinder' as const,
        dimensions: { radius: 3, height: 13 - from }
      },
      at: { x: 20, y: 20, z: from }
    });
    // A Ø6 bore tapering over its last 0.6 to an open Ø4 exit.
    const broken = await roundTrip(
      await cutPlate([
        bore(0.6),
        {
          primitive: {
            name: 'Taper',
            primitiveKind: 'cone',
            dimensions: { bottomRadius: 1.5, topRadius: 3, height: 0.9 }
          },
          at: { x: 20, y: 20, z: -0.3 }
        }
      ])
    );
    expect(
      sizes(resolveTop(broken.document, broken.derived.bodyRepresentations))
    ).toEqual(['Ø6 THRU']);
    // A Ø6 bore 8 deep whose drill point ends inside the plate.
    const pointed = await roundTrip(
      await cutPlate([
        bore(4),
        {
          primitive: {
            name: 'Point',
            primitiveKind: 'cone',
            dimensions: { bottomRadius: 0, topRadius: 3, height: 1.8 }
          },
          at: { x: 20, y: 20, z: 2.2 }
        }
      ])
    );
    expect(
      sizes(resolveTop(pointed.document, pointed.derived.bodyRepresentations))
    ).toEqual(['Ø6 × 8 DEEP']);
  }, 180_000);

  it('reads a drill point that breaks through narrowly as through (#2496)', async () => {
    // A Ø6 bore tapering over its last 0.6 to an open exit Ø0.2 wide: the
    // cone's apex lies 0.0207 below the plate, so the point is cut off at
    // the bottom face, not closed.
    const apexBelow = 0.1 / (2.9 / 0.6);
    const narrow = await roundTrip(
      await cutPlate([
        {
          primitive: {
            name: 'Bore',
            primitiveKind: 'cylinder',
            dimensions: { radius: 3, height: 12.4 }
          },
          at: { x: 20, y: 20, z: 0.6 }
        },
        {
          primitive: {
            name: 'Point',
            primitiveKind: 'cone',
            dimensions: {
              bottomRadius: 0,
              topRadius: 3,
              height: 0.6 + apexBelow
            }
          },
          at: { x: 20, y: 20, z: -apexBelow }
        }
      ])
    );
    const body = narrow.derived.bodyRepresentations[last(narrow.document)]!;
    // The exact solid: an open rim Ø0.2 on the bottom face.
    const exit = body.topology!.edges.find(
      (edge) =>
        edge.curve?.circle !== undefined &&
        Math.abs(edge.curve.circle.center.z) < 1e-6
    );
    expect(exit?.curve?.circle?.radius).toBeCloseTo(0.1, 3);
    expect(
      sizes(resolveTop(narrow.document, narrow.derived.bodyRepresentations))
    ).toEqual(['Ø6 THRU']);

    // The same solid, its exit recorded as the curve a point breaking
    // through a sloped face leaves (an ellipse, which Remus cannot yet cut
    // exactly): still an open rim, read from where its points lie.
    const id = last(narrow.document);
    const sloped = {
      ...narrow.derived.bodyRepresentations,
      [id]: {
        ...body,
        topology: {
          ...body.topology!,
          edges: body.topology!.edges.map((edge) =>
            edge === exit ? { ...edge, curve: { type: 'ELLIPSE' } } : edge
          )
        }
      }
    } as AnnotationBodies;
    expect(sizes(resolveTop(narrow.document, sloped))).toEqual(['Ø6 THRU']);

    // The same solid, its taper recorded as two patches of the one cone
    // split round its middle, as some STEP writers record it (review): the
    // patch the bore meets runs on into the other, not to its apex.
    const cone = body.topology!.faces.find(
      (face) => face.geometry?.surfaceType.toLowerCase() === 'cone'
    )!;
    const centre = exit!.curve!.circle!.center;
    const middle = { ...centre, z: 0.3 };
    const midRadius = ((0.3 + apexBelow) * 3) / (0.6 + apexBelow);
    const half = Math.floor(cone.triangleCount / 2);
    const lowerHash = 7;
    const split = {
      ...narrow.derived.bodyRepresentations,
      [id]: {
        ...body,
        topology: {
          ...body.topology!,
          faces: [
            ...body.topology!.faces.map((face) =>
              face === cone ? { ...face, triangleCount: half } : face
            ),
            {
              ...cone,
              hash: lowerHash,
              triangleStart: cone.triangleStart + half,
              triangleCount: cone.triangleCount - half
            }
          ],
          edges: [
            ...body.topology!.edges.map((edge) =>
              edge === exit
                ? {
                    ...edge,
                    adjacentFaceHashes: edge.adjacentFaceHashes!.map((hash) =>
                      hash === cone.hash ? lowerHash : hash
                    )
                  }
                : edge
            ),
            {
              topologyId: 'middle',
              hash: 8,
              adjacentFaceHashes: [cone.hash, lowerHash],
              curve: {
                type: 'CIRCLE',
                circle: {
                  center: middle,
                  axis: { x: 0, y: 0, z: 1 },
                  radius: midRadius
                }
              },
              points: [
                middle.x + midRadius,
                middle.y,
                middle.z,
                middle.x - midRadius,
                middle.y,
                middle.z
              ]
            }
          ]
        }
      }
    } as AnnotationBodies;
    expect(sizes(resolveTop(narrow.document, split))).toEqual(['Ø6 THRU']);
  }, 180_000);

  it('reads a drill point with a degenerate edge at its apex as blind (#2496)', async () => {
    // A Ø6 bore 8 deep whose drill point ends inside the plate.
    const pointed = await roundTrip(
      await cutPlate([
        {
          primitive: {
            name: 'Bore',
            primitiveKind: 'cylinder',
            dimensions: { radius: 3, height: 9 }
          },
          at: { x: 20, y: 20, z: 4 }
        },
        {
          primitive: {
            name: 'Point',
            primitiveKind: 'cone',
            dimensions: { bottomRadius: 0, topRadius: 3, height: 1.8 }
          },
          at: { x: 20, y: 20, z: 2.2 }
        }
      ])
    );
    const id = last(pointed.document);
    const body = pointed.derived.bodyRepresentations[id]!;
    const cone = body.topology!.faces.find(
      (face) => face.geometry?.surfaceType.toLowerCase() === 'cone'
    )!;
    expect(
      sizes(resolveTop(pointed.document, pointed.derived.bodyRepresentations))
    ).toEqual(['Ø6 × 8 DEEP']);
    // The same solid as a STEP file that closes a cone with a degenerate
    // edge at its apex records it: a point, not a rim.
    const apex = cone.geometry!.apex!;
    const degenerate = {
      ...pointed.derived.bodyRepresentations,
      [id]: {
        ...body,
        topology: {
          ...body.topology!,
          edges: [
            ...body.topology!.edges,
            {
              topologyId: 'apex',
              hash: 1,
              adjacentFaceHashes: [cone.hash, cone.hash],
              curve: {
                type: 'CIRCLE',
                circle: { center: apex, axis: { x: 0, y: 0, z: 1 }, radius: 0 }
              },
              points: [apex.x, apex.y, apex.z, apex.x, apex.y, apex.z]
            }
          ]
        }
      }
    } as AnnotationBodies;
    expect(sizes(resolveTop(pointed.document, degenerate))).toEqual([
      'Ø6 × 8 DEEP'
    ]);

    // The same point cut off 1/1000 short of its apex by a second, flatter
    // cone that closes it 2e-6 further on (re-check): the second runs to its
    // own apex past that tiny rim, so the point is still closed. Read against
    // the bore's tolerance (3e-6 for Ø6) instead of the rim's, it was not.
    const tipRadius = 1e-3;
    const tipAt = apex.z + tipRadius / Math.tan(cone.geometry!.halfAngle!);
    const tipHash = 9;
    const tipped = {
      ...pointed.derived.bodyRepresentations,
      [id]: {
        ...body,
        topology: {
          ...body.topology!,
          faces: [
            ...body.topology!.faces,
            {
              ...cone,
              hash: tipHash,
              triangleCount: 0,
              geometry: {
                ...cone.geometry!,
                apex: { ...apex, z: tipAt - 2e-6 },
                halfAngle: Math.atan(tipRadius / 2e-6)
              }
            }
          ],
          edges: [
            ...body.topology!.edges,
            {
              topologyId: 'tip',
              hash: 10,
              adjacentFaceHashes: [cone.hash, tipHash],
              curve: {
                type: 'CIRCLE',
                circle: {
                  center: { ...apex, z: tipAt },
                  axis: { x: 0, y: 0, z: 1 },
                  radius: tipRadius
                }
              },
              points: [
                apex.x + tipRadius,
                apex.y,
                tipAt,
                apex.x - tipRadius,
                apex.y,
                tipAt
              ]
            }
          ]
        }
      }
    } as AnnotationBodies;
    expect(sizes(resolveTop(pointed.document, tipped))).toEqual([
      'Ø6 × 8 DEEP'
    ]);
  }, 180_000);

  it('keeps a modeled tap’s callout in a mirrored or copied plate (round 4)', async () => {
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length: 5 }
    });
    const plate = last(document);
    document = transformBody(document, {
      name: 'Copy',
      targetBodyId: plate,
      translation: { x: 0, y: 60, z: 0 },
      copy: true
    }).document;
    const copied = last(document);
    document = mirrorBody(document, {
      name: 'Mirror',
      targetBodyId: plate,
      plane: {
        origin: { x: 70, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    }).document;
    const mirrored = last(document);
    const derived = await adapter.syncDocument(document);
    const holes = calloutsOf(document, derived);
    const read = (bodyId: BodyId) =>
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, bodyId),
        derived.bodyRepresentations,
        'mm',
        holes
      );
    expect(read(plate)).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU']]
      }
    });
    expect(read(copied)).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU']]
      }
    });
    // Mirrored, the same tap 15 in from the mirrored plate's far side; a
    // mirror's thread turns the other way.
    expect(read(mirrored)).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '45', '22', '1/4-20 UNC LH × 5 DEEP, Ø5.11 THRU']]
      }
    });
  }, 180_000);
  it('keeps a modeled tap’s callout down a chain of nested copies (#2496)', async () => {
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length: 5 }
    });
    // Each Move with Copy copies the newest plate.
    for (let copy = 1; copy <= 6; copy += 1)
      document = transformBody(document, {
        name: `Copy ${copy}`,
        targetBodyId: last(document),
        translation: { x: 0, y: 60, z: 0 },
        copy: true
      }).document;
    const derived = await adapter.syncDocument(document);
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, last(document)),
      derived.bodyRepresentations,
      'mm',
      calloutsOf(document, derived)
    );
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU']]
      }
    });
    expect(
      resolved.ok && resolved.resolved.kind === 'hole-table'
        ? (resolved.resolved.unread ?? 0)
        : resolved
    ).toBe(0);
    // A walk stopped at its budget knows not every place the hole is: a
    // bore it may be reads unread, never matched to what was found (review).
    const holes = calloutsOf(document, derived);
    const stopped: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => holes(id),
      {
        holeIds: holes.holeIds,
        holePlacement: (id: FeatureId, bodyId: BodyId) => ({
          ...holes.holePlacement!(id, bodyId),
          incomplete: true as const
        })
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, last(document)),
        derived.bodyRepresentations,
        'mm',
        stopped
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
  }, 180_000);

  it('says a walk past its budget of copies is incomplete (#2496 review)', async () => {
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length: 5 }
    });
    const plate = last(document);
    const derived = await adapter.syncDocument(document);
    const hole = lastFeature(document);
    // Past the budget of 256: the walk says it stopped.
    for (let copy = 1; copy <= 270; copy += 1)
      document = transformBody(document, {
        name: `Copy ${copy}`,
        targetBodyId: plate,
        translation: { x: 0, y: 60 * copy, z: 0 },
        copy: true
      }).document;
    // Read from the plate as built, which places the hole; the copies need
    // no build to be followed.
    const holes = holeCalloutLookup({ ...document, derived });
    expect(holes.holePlacement!(hole, plate)).toEqual({
      owned: false,
      bores: [],
      incomplete: true
    });
    expect(holes.holePlacement!(hole, last(document)).incomplete).toBe(true);
    // Without the last 70 copies, within it: every body placed, and said so.
    const withinBudget = holeCalloutLookup({
      ...document,
      derived,
      featureOrder: document.featureOrder.slice(0, -70),
      nodes: Object.fromEntries(
        Object.entries(document.nodes).filter(
          ([, node]) =>
            node.kind !== 'feature' ||
            document.featureOrder.slice(0, -70).includes(node.featureId)
        )
      )
    });
    expect(withinBudget.holePlacement!(hole, plate)).toMatchObject({
      owned: true,
      bores: [{ mirrored: false }]
    });
    expect(withinBudget.holePlacement!(hole, plate).incomplete).toBeUndefined();
  }, 180_000);

  it('keeps each bore’s thread hand where a plate and its mirror are joined (round 5)', async () => {
    // Two 1/4-20 taps through a 12 plate, threaded 5 deep at x 15 and 8
    // deep at x 40; the plate mirrored in x = 55, so the two overlap from
    // x 50 to 60, and joined to its mirror, every bore clear of the join.
    const tap = (length: number): Partial<HoleInput> => ({
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length }
    });
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = await drill(document, 40, 22, tap(8));
    const plate = last(document);
    document = mirrorBody(document, {
      name: 'Mirror',
      targetBodyId: plate,
      plane: {
        origin: { x: 55, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    const joined = last(document);
    const derived = await adapter.syncDocument(document);
    expect(derived.bodyRepresentations[joined]?.consumed).toBe(false);
    const holes = calloutsOf(document, derived);
    // The table holds them by axis: each bore its own hole, its own hand.
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, joined),
      derived.bodyRepresentations,
      'mm',
      holes
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
    expect(
      resolved.resolved.rows
        .map((row) => [row[1], row[3]])
        .sort((a, b) => Number(a[0]) - Number(b[0]))
    ).toEqual([
      ['15', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU'],
      ['40', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU'],
      ['70', '1/4-20 UNC LH × 8 DEEP, Ø5.11 THRU'],
      ['95', '1/4-20 UNC LH × 5 DEEP, Ø5.11 THRU']
    ]);
    expect(resolved.resolved.unread).toBeUndefined();
    // With no axis to hold them by, right and left hands are two callouts:
    // every bore is unread, none guessed.
    const unplaced: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => holes(id),
      {
        holeIds: holes.holeIds,
        holePlacement: (id: FeatureId, bodyId: BodyId) => {
          const placement = holes.holePlacement!(id, bodyId);
          return {
            ...placement,
            bores: placement.bores.map((bore) => ({ ...bore, axis: null }))
          };
        }
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, joined),
        derived.bodyRepresentations,
        'mm',
        unplaced
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
  }, 180_000);

  it('tells a tap from its mirror on one axis by the face each enters (#2496)', async () => {
    // An 8 deep 1/4-20 tap threaded 5 into the top of a 12 plate; the plate
    // mirrored in its bottom face and joined to its mirror: one axis, a
    // right-hand tap in from the top and a left-hand one in from the bottom.
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      depthMode: 'blind',
      depth: 8,
      tapped: { length: 5 }
    });
    const plate = last(document);
    document = mirrorBody(document, {
      name: 'Mirror',
      targetBodyId: plate,
      plane: {
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    const joined = last(document);
    const derived = await adapter.syncDocument(document);
    expect(derived.bodyRepresentations[joined]?.consumed).toBe(false);
    const holes = calloutsOf(document, derived);
    const read = (orientation: 'top' | 'bottom') =>
      resolveDrawingAnnotation(
        table(TOP),
        { ...view(TOP, joined), orientation },
        derived.bodyRepresentations,
        'mm',
        holes
      );
    expect(sizes(read('top'))).toEqual(['1/4-20 UNC × 5 DEEP, Ø5.11 × 8 DEEP']);
    expect(sizes(read('bottom'))).toEqual([
      '1/4-20 UNC LH × 5 DEEP, Ø5.11 × 8 DEEP'
    ]);

    // A callout whose depth the solid no longer has (a later cut deepened
    // the bore; Remus refuses to build that coaxial cut exactly, so the
    // callout says 9 here instead): its entry and hand still match, but it
    // is not taken for the 8 deep bore (review).
    const stale: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => {
        const callout = holes(id);
        return callout ? { ...callout, depth: 9 } : callout;
      },
      { holeIds: holes.holeIds, holePlacement: holes.holePlacement }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, joined),
        derived.bodyRepresentations,
        'mm',
        stale
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
    // A left-hand tap since filled that entered where the right-hand one
    // does, its depth the solid's, while the right-hand one's callout no
    // longer is (re-check): neither is taken alone, so the hands conflict
    // and the bore is unread, not called left-hand.
    const filled = 'feat_filled_left_tap' as FeatureId;
    const real = holes.holeIds!()[0]!;
    const shared: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => {
        const callout = holes(id === filled ? real : id);
        return callout && id !== filled ? { ...callout, depth: 10 } : callout;
      },
      {
        holeIds: () => [...holes.holeIds!(), filled],
        holePlacement: (id: FeatureId, bodyId: BodyId) => {
          const placement = holes.holePlacement!(
            id === filled ? real : id,
            bodyId
          );
          return id === filled
            ? {
                ...placement,
                bores: placement.bores
                  .filter((bore) => !bore.mirrored)
                  .map((bore) => ({ ...bore, mirrored: true }))
              }
            : placement;
        }
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, joined),
        derived.bodyRepresentations,
        'mm',
        shared
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
  }, 180_000);

  it('lists both bores of one tap a turned copy stacks on its axis (#2824)', async () => {
    // An 8 deep 1/4-20 tap threaded 5 into the top of a 12 plate at
    // (15, 22); the plate copied turned half a turn about X round
    // (0, 22, 0) and joined to it: one axis, two right-hand taps of one
    // hole, one in from the top and one from the bottom, 8 of material
    // between them.
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      depthMode: 'blind',
      depth: 8,
      tapped: { length: 5 }
    });
    const plate = last(document);
    document = transformBody(document, {
      name: 'Turned copy',
      targetBodyId: plate,
      translation: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 180, y: 0, z: 0 },
      pivot: { x: 0, y: 22, z: 0 },
      copy: true
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    const joined = last(document);
    const derived = await adapter.syncDocument(document);
    expect(derived.bodyRepresentations[joined]?.consumed).toBe(false);
    const holes = calloutsOf(document, derived);
    const read = (hiddenLines: boolean) =>
      resolveDrawingAnnotation(
        table(TOP),
        { ...view(TOP, joined), hiddenLines },
        derived.bodyRepresentations,
        'mm',
        holes
      );
    // With hidden lines both bores show: each its own row, at one place.
    const seen = read(true);
    expect(seen.ok).toBe(true);
    if (!seen.ok || seen.resolved.kind !== 'hole-table') return;
    expect(seen.resolved.rows).toEqual([
      ['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 × 8 DEEP'],
      ['A2', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 × 8 DEEP']
    ]);
    expect(seen.resolved.unread).toBeUndefined();
    // Without them only the top one's opening shows.
    expect(sizes(read(false))).toEqual(['1/4-20 UNC × 5 DEEP, Ø5.11 × 8 DEEP']);
  }, 180_000);

  it('keeps one modeled tap through a joined plate one row (#2824)', async () => {
    // The plate and its turned copy joined first, then one 1/4-20 tap
    // threaded through all 24 of it: one bore, one row, seen either way.
    let document = plateOf(12);
    const plate = last(document);
    document = transformBody(document, {
      name: 'Turned copy',
      targetBodyId: plate,
      translation: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 180, y: 0, z: 0 },
      pivot: { x: 0, y: 22, z: 0 },
      copy: true
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    document = await drill(document, 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: {}
    });
    const joined = last(document);
    const derived = await adapter.syncDocument(document);
    const holes = calloutsOf(document, derived);
    for (const hiddenLines of [false, true]) {
      const resolved = resolveDrawingAnnotation(
        table(TOP),
        { ...view(TOP, joined), hiddenLines },
        derived.bodyRepresentations,
        'mm',
        holes
      );
      expect(resolved.ok).toBe(true);
      if (!resolved.ok || resolved.resolved.kind !== 'hole-table') return;
      expect(resolved.resolved.rows).toEqual([
        ['A1', '15', '22', '1/4-20 UNC THRU']
      ]);
      expect(resolved.resolved.unread).toBeUndefined();
    }
  }, 180_000);

  it('tells equal taps of a plate joined to its mirror apart by hand alone (#2496)', async () => {
    // One 1/4-20 tap threaded 5 deep at x 15 through a 12 plate, the plate
    // mirrored in x = 55 and joined to its mirror: two bores of one hole,
    // one size and one depth, told apart only by the hand of their thread.
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { length: 5 }
    });
    const plate = last(document);
    document = mirrorBody(document, {
      name: 'Mirror',
      targetBodyId: plate,
      plane: {
        origin: { x: 55, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    }).document;
    document = booleanBodies(document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [plate, last(document)]
    }).document;
    const joined = last(document);
    const derived = await adapter.syncDocument(document);
    expect(derived.bodyRepresentations[joined]?.consumed).toBe(false);
    const holes = calloutsOf(document, derived);
    expect(
      holes.holePlacement!(holes.holeIds!()[0]!, joined)
        .bores.map((bore) => bore.mirrored)
        .sort()
    ).toEqual([false, true]);
    const resolved = resolveDrawingAnnotation(
      table(TOP),
      view(TOP, joined),
      derived.bodyRepresentations,
      'mm',
      holes
    );
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [
          ['A1', '95', '22', '1/4-20 UNC LH × 5 DEEP, Ø5.11 THRU'],
          ['B1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU']
        ]
      }
    });
    // With no axis to hold them by, the hands are all that is left to tell
    // them apart, and they differ: both bores unread, neither guessed.
    const unplaced: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => holes(id),
      {
        holeIds: holes.holeIds,
        holePlacement: (id: FeatureId, bodyId: BodyId) => {
          const placement = holes.holePlacement!(id, bodyId);
          return {
            ...placement,
            bores: placement.bores.map((bore) => ({ ...bore, axis: null }))
          };
        }
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, joined),
        derived.bodyRepresentations,
        'mm',
        unplaced
      )
    ).toMatchObject({ ok: false, reason: 'holes-unread' });
    // And were both placements right-handed, the fallback would list them:
    // the assertion above is what tells the hands apart.
    const oneHand: HoleCalloutLookup = Object.assign(
      (id: FeatureId) => holes(id),
      {
        holeIds: holes.holeIds,
        holePlacement: (id: FeatureId, bodyId: BodyId) => {
          const placement = holes.holePlacement!(id, bodyId);
          return {
            ...placement,
            bores: placement.bores.map((bore) => ({
              ...bore,
              axis: null,
              mirrored: false
            }))
          };
        }
      }
    );
    expect(
      resolveDrawingAnnotation(
        table(TOP),
        view(TOP, joined),
        derived.bodyRepresentations,
        'mm',
        oneHand
      )
    ).toMatchObject({ ok: true });
  }, 180_000);

  /** A 1/4-20 tap threaded `length` deep, as the #2496 part 4 cases drill. */
  const tap = (length: number) => ({
    standard: {
      system: 'ansi' as const,
      size: '1/4',
      kind: 'tap-drill' as const
    },
    tapped: { length }
  });

  /**
   * `document`'s plate split at `axis` = `at`, the half on `side` of it
   * moved by (dx, dy), and the halves joined again.
   */
  function splitMoveJoin(
    document: ProjectDocument,
    axis: 'x' | 'y',
    at: number,
    side: '+' | '-',
    dx: number,
    dy: number
  ) {
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: last(document),
      plane: {
        origin: { x: axis === 'x' ? at : 0, y: axis === 'y' ? at : 0, z: 0 },
        normal: { x: axis === 'x' ? 1 : 0, y: axis === 'y' ? 1 : 0, z: 0 }
      }
    });
    const moved = side === '+' ? split.bodyId : split.secondBodyId;
    const next = transformBody(split.document, {
      name: 'Move',
      targetBodyId: moved,
      translation: { x: dx, y: dy, z: 0 }
    }).document;
    return booleanBodies(next, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [split.secondBodyId, split.bodyId]
    }).document;
  }

  /**
   * The top view's hole table of `document`'s body `bodyId` (its last),
   * built; the build's warnings past a modeled thread's print advisories
   * must match `warned`, none by default.
   */
  async function tableOf(
    document: ProjectDocument,
    bodyId = last(document),
    warned: RegExp[] = []
  ) {
    const derived = await adapter.syncDocument(document);
    const warnings = derived.warnings.filter(
      (w) => !/Printed upright|crest flat/.test(w)
    );
    expect(warnings).toHaveLength(warned.length);
    warned.forEach((pattern, index) =>
      expect(warnings[index]).toMatch(pattern)
    );
    const holes = calloutsOf(document, derived);
    return {
      holes,
      resolved: resolveDrawingAnnotation(
        table(TOP),
        view(TOP, bodyId),
        derived.bodyRepresentations,
        'mm',
        holes
      )
    };
  }

  /** Where hole `holeId`'s bores stand in `bodyId`, in X and Y, or null. */
  const axesOf = (
    holes: HoleCalloutLookup,
    holeId: FeatureId,
    bodyId: BodyId
  ) =>
    holes.holePlacement!(holeId, bodyId).bores.map((bore) =>
      bore.axis ? [bore.axis.point.x, bore.axis.point.y] : null
    );

  /** `document`'s last body split by the plane `axis` = `at`. */
  const splitAt = (document: ProjectDocument, axis: 'x' | 'y', at: number) =>
    addSplitFeature(document, {
      name: 'Split',
      targetBodyId: last(document),
      plane: {
        origin: { x: axis === 'x' ? at : 0, y: axis === 'y' ? at : 0, z: 0 },
        normal: { x: axis === 'x' ? 1 : 0, y: axis === 'y' ? 1 : 0, z: 0 }
      }
    });

  it('places a hole only in the split piece that holds it (#2496 part 4)', async () => {
    // A 1/4-20 tap threaded 5 deep at (15, 22) in a 12 plate, the plate
    // split at x = 50, the untapped strip beyond it moved by (−10, −5) and
    // joined back, then an 8 deep tap at (5, 17): where the strip's copy of
    // the first tap's axis would stand were the Split to hand it the hole.
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = splitMoveJoin(document, 'x', 50, '+', -10, -5);
    document = await drill(document, 5, 17, tap(8));
    const { holes, resolved } = await tableOf(document);
    // Every bore read: main counted the 8 deep tap unread (`unread: 1`).
    expect(resolved.ok && 'unread' in resolved.resolved).toBe(false);
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [
          // From the body's corner, which the moved strip took 5 lower.
          ['A1', '15', '27', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU'],
          ['B1', '5', '22', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU']
        ]
      }
    });
    // Main also placed the hole where the other half's copy of its axis
    // stood, and read the bore there unread. That half still owns it, with
    // no axis (review).
    const first = holes.holeIds!()[0]!;
    expect(axesOf(holes, first, last(document))).toEqual([[15, 22], null]);
  }, 180_000);

  it('follows a hole into the split piece that is moved (#2496 part 4)', async () => {
    // The tapped piece is the one moved: the plate split at y = 10, the
    // half beyond it, which holds the 5 deep tap at (15, 22), moved by
    // (10, −5) and joined back, then an 8 deep tap at (15, 22), where the
    // unmoved strip's copy of the axis would stand.
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = splitMoveJoin(document, 'y', 10, '+', 10, -5);
    document = await drill(document, 15, 22, tap(8));
    const { holes, resolved } = await tableOf(document);
    // Every bore read: main counted the 8 deep tap unread (`unread: 1`).
    expect(resolved.ok && 'unread' in resolved.resolved).toBe(false);
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [
          ['A1', '25', '17', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU'],
          ['B1', '15', '22', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU']
        ]
      }
    });
    // Main also placed the hole where the other half's copy of its axis
    // stood, and read the bore there unread. That half still owns it, with
    // no axis (review).
    const first = holes.holeIds!()[0]!;
    expect(axesOf(holes, first, last(document))).toEqual([null, [25, 17]]);
  }, 180_000);

  it('keeps both pieces of a hole a Split cuts through (#2496 part 4)', async () => {
    // The plate split at x = 16, through the cosmetic 1/4-20 tap at
    // (15, 22) (a modeled thread is refused: the kernel does not split
    // across its helical edges): both halves hold some of its bore, so
    // neither is dropped, and the placements are main's.
    let document = await drill(plateOf(12), 15, 22, {
      standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
      tapped: { cosmetic: true }
    });
    document = splitMoveJoin(document, 'x', 16, '+', -10, -5);
    document = await drill(document, 5, 17, tap(8));
    const { holes, resolved } = await tableOf(document);
    // Every bore read, as on main.
    expect(resolved.ok && 'unread' in resolved.resolved).toBe(false);
    const first = holes.holeIds!()[0]!;
    expect(
      axesOf(holes, first, last(document))
        .map((at) => at!)
        .sort()
    ).toEqual([
      [15, 22],
      [5, 17]
    ]);
    // As on main, which keeps both: the first tap's bore is filled where
    // the moved half covers it, and the 8 deep tap is the one row.
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '5', '22', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU']]
      }
    });
  }, 180_000);

  it('keeps owning the split half that holds only a pattern copy of a hole (#2496 part 4 review)', async () => {
    // A tap threaded its whole length at (15, 22) patterned to (45, 22)
    // (a pattern of a shorter thread is refused: its band cannot be proven
    // clear), the plate split at x = 30. The half beyond the plane holds
    // only the pattern's copy, which no placement follows: the hole still
    // owns that half, with no axis, so the table reads the copy by its
    // hole's callout where no placement stands on it, as on main (the
    // Move test below reads one so). This kernel refuses the Split here
    // ("the split did not conserve the model"), so only the placements the
    // table would read are checked.
    let document = await drill(plateOf(12), 15, 22, {
      ...tap(5),
      tapped: {}
    });
    document = patternBody(document, {
      name: 'Row',
      targetBodyId: last(document),
      patternKind: 'linear',
      count: 2,
      axis: 'x',
      spacing: 30,
      sourceFeatureIds: [lastFeature(document)]
    }).document;
    const derived = await adapter.syncDocument(document);
    const split = splitAt(document, 'x', 30);
    const holes = calloutsOf(split.document, derived);
    const first = holes.holeIds!()[0]!;
    expect(holes.holePlacement!(first, split.bodyId).owned).toBe(true);
    expect(axesOf(holes, first, split.bodyId)).toEqual([null]);
    expect(axesOf(holes, first, split.secondBodyId)).toEqual([[15, 22]]);
  }, 180_000);

  it('reads a hole in its split half past a Move the build refuses (#2496 part 4 review)', async () => {
    // A 5 deep tap at (15, 22), then a Move by a scale of −1 and 60 along
    // x, which the build refuses, leaving the plate where it was, then a
    // split at x = 30. The walk still carries the axis to x = 45, so no
    // Split past that Move judges a piece (re-check): the half below the
    // plane keeps owning the hole, and the tap is read by its callout, as
    // on main.
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = transformBody(document, {
      name: 'Flip',
      targetBodyId: last(document),
      translation: { x: 60, y: 0, z: 0 },
      scale: -1
    }).document;
    const split = splitAt(document, 'x', 30);
    const { holes, resolved } = await tableOf(
      split.document,
      split.secondBodyId,
      [/scale/i]
    );
    expect(resolved.ok && 'unread' in resolved.resolved).toBe(false);
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU']]
      }
    });
    // Placed as on main: no Split judges a piece past the refused Move.
    const first = holes.holeIds!()[0]!;
    expect(axesOf(holes, first, split.secondBodyId)).toEqual([[45, -22]]);
  }, 180_000);

  it('judges no split past a Move the build refuses (#2496 part 4 re-check)', async () => {
    // Taps 5 deep at (15, 22) and 8 deep at (5, 10), then the refused
    // Move above, a split at x = 30, and the half below the plane moved
    // back by the same refused Move. The two Moves' matrices cancel, so the
    // walk places both taps where they stand, as main does; at the Split it
    // would put them at x = 45 and 55, which says nothing of where the
    // plate was, so the Split judges no piece, and both taps are read by
    // their axes, as on main.
    const flip = (document: ProjectDocument, targetBodyId: BodyId) =>
      transformBody(document, {
        name: 'Flip',
        targetBodyId,
        translation: { x: 60, y: 0, z: 0 },
        scale: -1
      }).document;
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = await drill(document, 5, 10, tap(8));
    document = flip(document, last(document));
    const split = splitAt(document, 'x', 30);
    document = flip(split.document, split.secondBodyId);
    const { holes, resolved } = await tableOf(document, split.secondBodyId, [
      /scale/i,
      /scale/i
    ]);
    expect(resolved.ok && 'unread' in resolved.resolved).toBe(false);
    expect(resolved).toMatchObject({
      ok: true,
      resolved: {
        rows: [
          ['A1', '15', '22', '1/4-20 UNC × 5 DEEP, Ø5.11 THRU'],
          ['B1', '5', '10', '1/4-20 UNC × 8 DEEP, Ø5.11 THRU']
        ]
      }
    });
    const [first, second] = holes.holeIds!();
    expect(axesOf(holes, first!, split.secondBodyId)).toEqual([[15, 22]]);
    expect(axesOf(holes, second!, split.secondBodyId)).toEqual([[5, 10]]);
  }, 180_000);

  it('judges a split piece only by its first tool (#2496 part 4 review)', async () => {
    // Taps 5 deep at (15, 22) and 8 deep at (15, 32), the plate split by
    // x = 50 and then y = 22, stored as three pieces: the strip cut in two
    // and the tapped piece left whole, labelled below y = 22. The build
    // labels a piece a later tool cannot cut by its centre of mass, as here
    // (below 22, though the 8 deep tap stands above it); the label is no
    // proof of where a bore in it stands, so neither tap leaves it. (This
    // kernel refuses the whole Split here instead, "could not cut the body
    // here", so only the placements the table would read are checked.)
    let document = await drill(plateOf(12), 15, 22, tap(5));
    document = await drill(document, 15, 32, tap(8));
    const derived = await adapter.syncDocument(document);
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: last(document),
      plane: { origin: { x: 50, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } },
      tools: [{ origin: { x: 0, y: 22, z: 0 }, normal: { x: 0, y: 1, z: 0 } }],
      pieceSides: ['++', '+-', '--']
    });
    const tapped = last(split.document);
    const holes = calloutsOf(split.document, derived);
    const [first, second] = holes.holeIds!();
    expect(axesOf(holes, first!, tapped)).toEqual([[15, 22]]);
    expect(axesOf(holes, second!, tapped)).toEqual([[15, 32]]);
    // The first tool still judges: both taps are out of the strip.
    expect(axesOf(holes, second!, split.bodyId)).toEqual([null]);
  }, 180_000);
});

describe('M01 hole tables: bores read from their geometry (#2092)', () => {
  /**
   * A cylinder down Z at (x, 20) from z 0 to 10, through `turn` of a turn
   * from angle 0, its triangles facing into its axis (a bore) or out (a
   * boss).
   */
  function cylinder(
    x: number,
    radius: number,
    sense: 'bore' | 'boss',
    turn = 1,
    mesh: { vertices: number[]; indices: number[] }
  ) {
    const triangleStart = mesh.indices.length / 3;
    const steps = Math.max(4, Math.round(48 * turn));
    const base = mesh.vertices.length / 3;
    for (let i = 0; i <= steps; i += 1) {
      const t = (2 * Math.PI * turn * i) / steps;
      const px = x + radius * Math.cos(t);
      const py = 20 + radius * Math.sin(t);
      mesh.vertices.push(px, py, 0, px, py, 10);
    }
    for (let i = 0; i < steps; i += 1) {
      const a0 = base + 2 * i;
      const a1 = a0 + 1;
      const b0 = a0 + 2;
      const b1 = a0 + 3;
      if (sense === 'bore') mesh.indices.push(a0, a1, b0, b0, a1, b1);
      else mesh.indices.push(a0, b0, a1, b0, b1, a1);
    }
    return {
      hash: triangleStart + 1,
      triangleStart,
      triangleCount: 2 * steps,
      geometry: {
        surfaceType: 'cylinder',
        radius,
        axisStart: { x, y: 20, z: 0 },
        axisEnd: { x, y: 20, z: 10 }
      }
    };
  }
  function body(
    pieces: {
      x: number;
      radius: number;
      sense: 'bore' | 'boss';
      turn?: number;
    }[]
  ): AnnotationBodies {
    const mesh = { vertices: [] as number[], indices: [] as number[] };
    const faces = pieces.map((piece) =>
      cylinder(piece.x, piece.radius, piece.sense, piece.turn, mesh)
    );
    return {
      body_g: {
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 80, y: 40, z: 10 } },
        mesh: {
          kind: 'mesh',
          vertices: new Float32Array(mesh.vertices),
          indices: new Uint32Array(mesh.indices)
        },
        topology: { faces, edges: [] }
      }
    } as unknown as AnnotationBodies;
  }
  const topView = view(TOP, 'body_g' as BodyId);
  const resolve = (bodies: AnnotationBodies) =>
    resolveDrawingAnnotation(table(TOP), topView, bodies, 'mm');

  it('lists bores, not bosses or blends', () => {
    expect(
      sizes(
        resolve(
          body([
            { x: 10, radius: 3, sense: 'bore' },
            { x: 30, radius: 5, sense: 'boss' },
            { x: 50, radius: 2, sense: 'bore', turn: 0.25 }
          ])
        )
      )
    ).toEqual(['Ø6 THRU']);
    expect(resolve(body([{ x: 30, radius: 5, sense: 'boss' }]))).toMatchObject({
      ok: false,
      reason: 'no-holes'
    });
  });

  it('says how many bores it cannot read, never leaving them out unsaid', () => {
    const partial = body([
      { x: 10, radius: 3, sense: 'bore' },
      { x: 50, radius: 3, sense: 'bore', turn: 2 / 3 }
    ]);
    const resolved = resolve(partial);
    expect(sizes(resolved)).toEqual(['Ø6 THRU']);
    expect(
      resolved.ok && resolved.resolved.kind === 'hole-table'
        ? resolved.resolved.unread
        : resolved
    ).toBe(1);
    expect(draftNotice(table(TOP), topView, partial, 'mm')).toMatch(
      /leaves out 1 hole this view sees/
    );
    // With none it can read, it says why: no other view would help.
    const unreadable = resolve(
      body([{ x: 50, radius: 3, sense: 'bore', turn: 2 / 3 }])
    );
    expect(unreadable).toMatchObject({ ok: false, reason: 'holes-unread' });
    expect(unreadable.ok ? '' : unreadable.message).toMatch(
      /Another view will not help/
    );
  });
});
