import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  normalizeDocument
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  DRAWING_VIEW_FRAMES,
  drawingCustomFrameFromAngles,
  drawingCustomFrameFromCamera,
  drawingCustomViewAngles,
  drawingSetError,
  drawingViewFrame,
  drawingViewHasOwnFrame,
  drawingViewOrientationLabel,
  isIsometricDrawingView,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingCustomFrame,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type EdgeTopology,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  composeSheetPage,
  nextViewOrientation,
  viewPageBox
} from '../apps/web/src/lib/drawing/sheetPage';
import {
  composeSheetAnnotations,
  resolveSheetAnnotations
} from '../apps/web/src/lib/drawing/annotations';
import {
  drawingViewSignature,
  pickableEdges
} from '../apps/web/src/lib/drawing/annotationPicking';
import { auxiliaryEdgeRefusal } from '../apps/web/src/lib/drawing/auxiliaryTool';
import {
  customViewAt,
  detailSourceAt
} from '../apps/web/src/lib/drawing/detailTool';
import { sectionSourceAt } from '../apps/web/src/lib/drawing/sectionTool';
import { sheetPagesToPdf } from '../apps/web/src/lib/drawing/sheetExport';
import {
  customFrameFromCameraPose,
  parseCustomViewAngles
} from '../apps/web/src/lib/drawing/customView';
import { readDrawingPdf } from './helpers/drawing-pdf';

/**
 * D01 custom view angles (schema v171): a drawing view looking along any
 * stored direction, made from the 3D camera or typed angles. It projects
 * like any other view, its dimensions read true size only where they lie
 * parallel to it (the D02 per-reference rules), and nothing is projected,
 * cut, detailed or seen square from it.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_custom' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;
const customId = 'dvw_custom' as DrawingViewId;
const DEG = Math.PI / 180;

function boxDocument(size: [number, number, number]): ProjectDocument {
  return addPrimitiveFeature(createProjectDocument('Box', toUserId('test')), {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: size[0], height: size[1], depth: size[2] }
  });
}

function front(bodyIds: BodyId[]): DrawingView {
  return {
    viewId: frontId,
    orientation: 'front',
    bodyIds,
    centerMm: { x: 100, y: 120 },
    hiddenLines: true
  };
}

function custom(
  bodyIds: BodyId[],
  customFrame: DrawingCustomFrame,
  extra: Partial<DrawingView> = {}
): DrawingView {
  return {
    viewId: customId,
    orientation: 'iso',
    bodyIds,
    centerMm: { x: 280, y: 200 },
    hiddenLines: true,
    customFrame,
    ...extra
  };
}

function sheetOf(
  views: DrawingView[],
  annotations: DrawingAnnotation[] = []
): DrawingSheet {
  return {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views,
    ...(annotations.length ? { annotations } : {})
  };
}

function composed(
  sheet: DrawingSheet,
  bodies: Record<string, BodyRepresentation>
) {
  return sheet.views.map((entry) => ({
    view: entry,
    projection: projectView({
      orientation: entry.orientation,
      ...(drawingViewHasOwnFrame(entry)
        ? { frame: drawingViewFrame(entry) }
        : {}),
      hiddenLines: entry.hiddenLines,
      bodies: entry.bodyIds.map((id) => projectionBodyInput(bodies[id]!)!)
    })
  }));
}

function expectVector(actual: Vector3, expected: Vector3) {
  expect(actual.x).toBeCloseTo(expected.x, 12);
  expect(actual.y).toBeCloseTo(expected.y, 12);
  expect(actual.z).toBeCloseTo(expected.z, 12);
}

/** A run's two ends, rounded, in either order. */
function runKey(a: readonly number[], b: readonly number[]): string {
  const key = (p: readonly number[]) =>
    `${p[0]!.toFixed(4)},${p[1]!.toFixed(4)}`;
  const [ka, kb] = [key(a), key(b)];
  return ka < kb ? `${ka}>${kb}` : `${kb}>${ka}`;
}

function runs(lines: Float64Array[]): string[] {
  return lines.map((line) =>
    runKey([line[0]!, line[1]!], [line.at(-2)!, line.at(-1)!])
  );
}

/** A straight edge of `body` along `axis`, picked by `where`. */
function edgeAlong(
  body: BodyRepresentation,
  axis: 'x' | 'y' | 'z',
  where: (start: Vector3) => boolean
): EdgeTopology {
  const found = body.topology!.edges.filter((edge) => {
    if (edge.curve?.type !== 'LINE') return false;
    const p = edge.points;
    const n = p.length;
    const a = { x: p[0]!, y: p[1]!, z: p[2]! };
    const d = { x: p[n - 3]! - a.x, y: p[n - 2]! - a.y, z: p[n - 1]! - a.z };
    const along = Math.abs(d[axis]);
    const across = Math.hypot(d.x, d.y, d.z) - along;
    return along > 1e-6 && across < 1e-9 && where(a);
  });
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe('D01 custom view angles (schema v171)', () => {
  it('reproduces the named views from their angles, and reads the angles back', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(171);
    const cases: [number, number, keyof typeof DRAWING_VIEW_FRAMES][] = [
      [0, 0, 'front'],
      [90, 0, 'right'],
      [-90, 0, 'left'],
      [180, 0, 'back'],
      [0, 90, 'top'],
      [0, -90, 'bottom'],
      [45, Math.atan(1 / Math.SQRT2) / DEG, 'iso']
    ];
    for (const [azimuth, elevation, name] of cases) {
      const frame = drawingViewFrame({
        orientation: 'iso',
        customFrame: drawingCustomFrameFromAngles({ azimuth, elevation })
      });
      const named = DRAWING_VIEW_FRAMES[name];
      expectVector(frame.direction, named.direction);
      expectVector(frame.x, named.x);
      expectVector(frame.up, named.up);
    }
    for (const angles of [
      { azimuth: 30, elevation: 20, roll: 0 },
      { azimuth: -135, elevation: -40, roll: 15 },
      { azimuth: 170, elevation: 89, roll: -90 }
    ]) {
      const back = drawingCustomViewAngles(
        drawingCustomFrameFromAngles(angles)
      );
      expect(back.azimuth).toBeCloseTo(angles.azimuth, 9);
      expect(back.elevation).toBeCloseTo(angles.elevation, 9);
      expect(back.roll).toBeCloseTo(angles.roll, 9);
    }
    // A roll of 90° turns the drawing a quarter counter-clockwise: what was
    // page-up now points page-left.
    const rolled = drawingViewFrame({
      orientation: 'iso',
      customFrame: drawingCustomFrameFromAngles({
        azimuth: 0,
        elevation: 0,
        roll: 90
      })
    });
    expectVector(rolled.x, { x: 0, y: 0, z: -1 });
    expectVector(rolled.up, { x: 1, y: 0, z: 0 });
  });

  it('takes the 3D camera’s direction and roll, unit and square, and refuses a degenerate pose', () => {
    // Looking from front-right-above at the origin, world +Z up.
    const frame = customFrameFromCameraPose({
      position: [40, -40, 40],
      target: [0, 0, 0]
    })!;
    expectVector(frame.direction, DRAWING_VIEW_FRAMES.iso.direction);
    expectVector(frame.x, DRAWING_VIEW_FRAMES.iso.x);
    expect(
      drawingSetError({ sheets: [sheetOf([custom(['b' as BodyId], frame)])] })
    ).toBeNull();
    // A recorded up that is not square to the sight is squared, not stored.
    const tilted = drawingCustomFrameFromCamera(
      { x: 0, y: 2, z: 0 },
      { x: 0.3, y: 0.4, z: 1 }
    )!;
    expect(Math.hypot(tilted.x.x, tilted.x.y, tilted.x.z)).toBeCloseTo(1, 15);
    expect(
      Math.abs(
        tilted.x.x * tilted.direction.x +
          tilted.x.y * tilted.direction.y +
          tilted.x.z * tilted.direction.z
      )
    ).toBeLessThan(1e-12);
    // Straight down with world +Z as up has no page-right.
    expect(
      customFrameFromCameraPose({ position: [0, 0, 10], target: [0, 0, 0] })
    ).toBeNull();
    expect(
      customFrameFromCameraPose({
        position: [0, 0, 10],
        target: [0, 0, 0],
        up: [0, 1, 0]
      })
    ).not.toBeNull();
  });

  it('reads typed angles and refuses ones that name no direction', () => {
    expect(parseCustomViewAngles({ azimuth: '30', elevation: '-20' })).toEqual({
      azimuth: 30,
      elevation: -20,
      roll: 0
    });
    expect(parseCustomViewAngles({ azimuth: '', elevation: '20' })).toMatch(
      /numbers of degrees/
    );
    expect(parseCustomViewAngles({ azimuth: 'x', elevation: '20' })).toMatch(
      /numbers of degrees/
    );
    expect(parseCustomViewAngles({ azimuth: 0, elevation: 91 })).toMatch(
      /Elevation runs from −90°/
    );
  });

  it('projects a unit cube’s edges to their expected page coordinates, hiding the far corner', async () => {
    const document = boxDocument([1, 1, 1]);
    const bodyId = document.bodyOrder[0]!;
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const [azimuth, elevation] = [30, 20];
    const view = custom(
      [bodyId],
      drawingCustomFrameFromAngles({ azimuth, elevation })
    );
    const { projection } = composed(sheetOf([view]), bodies)[0]!;
    // Written out from the angles: page-right (cos a, sin a, 0) and
    // page-up (−sin a sin e, cos a sin e, cos e).
    const [ca, sa, ce, se] = [
      Math.cos(azimuth * DEG),
      Math.sin(azimuth * DEG),
      Math.cos(elevation * DEG),
      Math.sin(elevation * DEG)
    ];
    const page = ([x, y, z]: number[]) => [
      ca * x! + sa * y!,
      -sa * se * x! + ca * se * y! + ce * z!
    ];
    const corners = [0, 1].flatMap((x) =>
      [0, 1].flatMap((y) => [0, 1].map((z) => [x, y, z]))
    );
    const edges = corners.flatMap((a) =>
      corners
        .filter(
          (b) =>
            a < b &&
            a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) === 1
        )
        .map((b) => [a, b] as const)
    );
    expect(edges).toHaveLength(12);
    // Looking along (−cos e sin a, cos e cos a, −sin e), the far corner is
    // (0, 1, 0): its three edges are hidden, the other nine visible.
    const far = (p: readonly number[]) =>
      p[0] === 0 && p[1] === 1 && p[2] === 0;
    const expected = (hidden: boolean) =>
      edges
        .filter(([a, b]) => (far(a) || far(b)) === hidden)
        .map(([a, b]) => runKey(page(a), page(b)))
        .sort();
    expect(runs(projection.visible).sort()).toEqual(expected(false));
    expect(runs(projection.hidden).sort()).toEqual(expected(true));
    expect(projection.bounds!.minU).toBeCloseTo(0, 6);
    expect(projection.bounds!.maxU).toBeCloseTo(ca + sa, 6);
    expect(projection.bounds!.minV).toBeCloseTo(-sa * se, 6);
    expect(projection.bounds!.maxV).toBeCloseTo(ca * se + ce, 6);
    // Named Custom in the editor; never counted as the sheet's isometric.
    expect(drawingViewOrientationLabel(view)).toBe('Custom');
    expect(isIsometricDrawingView(view)).toBe(false);
    expect(nextViewOrientation(sheetOf([view]))).toBe('front');
    expect(
      nextViewOrientation(
        sheetOf([
          { ...front([bodyId]), orientation: 'front' },
          ...(['top', 'right', 'left', 'bottom', 'back'] as const).map(
            (orientation) => ({
              ...front([bodyId]),
              viewId: `dvw_${orientation}` as DrawingViewId,
              orientation
            })
          ),
          view
        ])
      )
    ).toBe('iso');
  });

  it('round-trips, undoes, replays and turns a custom view, and fences it below v171', async () => {
    const document = boxDocument([20, 10, 6]);
    const ids = document.bodyOrder;
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.addDrawingSheet({ sheet: sheetOf([front(ids)]) })
    );
    const first = drawingCustomFrameFromAngles({ azimuth: 30, elevation: 20 });
    manager.execute(
      commandFactories.addDrawingView({
        sheetId,
        view: custom(ids, first)
      })
    );
    const turned = drawingCustomFrameFromAngles({
      azimuth: -60,
      elevation: 45,
      roll: 10
    });
    manager.execute(
      commandFactories.updateDrawingView({
        sheetId,
        viewId: customId,
        customFrame: turned
      })
    );
    const stored = (doc: ProjectDocument) =>
      doc.drawings!.sheets[0]!.views.find((view) => view.viewId === customId);
    const saved = manager.document;
    expect(stored(saved)!.customFrame).toEqual(turned);
    // Stored exactly: through JSON and normalisation, and by replay.
    expect(
      stored(
        normalizeDocument(JSON.parse(JSON.stringify(saved)) as ProjectDocument)
      )!.customFrame
    ).toEqual(turned);
    expect(
      stored(replayCommands(document, saved.commandLog))!.customFrame
    ).toEqual(turned);
    manager.undo();
    expect(stored(manager.document)!.customFrame).toEqual(first);
    manager.undo();
    expect(stored(manager.document)).toBeUndefined();
    manager.redo();
    manager.redo();
    expect(stored(manager.document)!.customFrame).toEqual(turned);
    // One below the v171 gate, never the current version minus one.
    expect(() =>
      normalizeDocument({
        ...saved,
        schemaVersion: 170
      } as unknown as ProjectDocument)
    ).toThrow(/custom drawing views/i);
    // The edit history alone carries one.
    expect(() =>
      normalizeDocument({
        ...saved,
        schemaVersion: 170,
        drawings: { sheets: [sheetOf([front(ids)])] },
        commandLog: []
      } as unknown as ProjectDocument)
    ).toThrow(/custom drawing views/i);
    // So does the command log.
    const { editHistory: _history, ...withoutHistory } = saved;
    expect(() =>
      normalizeDocument({
        ...withoutHistory,
        schemaVersion: 170,
        drawings: { sheets: [sheetOf([front(ids)])] }
      } as unknown as ProjectDocument)
    ).toThrow(/custom drawing views/i);
    // And a command on an older document is refused before it runs.
    const older = new CommandManager({
      ...document,
      schemaVersion: 170
    } as unknown as ProjectDocument);
    older.execute(
      commandFactories.addDrawingSheet({ sheet: sheetOf([front(ids)]) })
    );
    expect(() =>
      older.execute(
        commandFactories.addDrawingView({ sheetId, view: custom(ids, first) })
      )
    ).toThrow(/custom drawing views/i);
  });

  it('refuses malformed frames and anything projected, cut, detailed or seen square from a custom view', () => {
    const ids = ['bdy_a' as BodyId];
    const frame = drawingCustomFrameFromAngles({ azimuth: 30, elevation: 20 });
    const base = custom(ids, frame);
    const cases: [DrawingView[], RegExp][] = [
      [
        [custom(ids, { ...frame, direction: { x: 1, y: 1, z: 0 } })],
        /invalid custom view frame/
      ],
      [
        [custom(ids, { direction: frame.direction, x: frame.direction })],
        /not square/
      ],
      [[{ ...base, orientation: 'front' }], /named orientation/],
      [
        [
          base,
          {
            ...front(ids),
            orientation: 'right',
            parentViewId: customId
          }
        ],
        /projected from a custom view/
      ],
      [
        [
          base,
          {
            ...front(ids),
            orientation: 'iso',
            detail: {
              sourceViewId: customId,
              label: 'A',
              center: { u: 0, v: 0 },
              radius: 2,
              scale: { numerator: 2, denominator: 1 }
            }
          }
        ],
        /taken from a custom view/
      ],
      [
        [
          base,
          {
            ...front(ids),
            section: { sourceViewId: customId, label: 'A', depth: 0 }
          }
        ],
        /taken from a custom view/
      ],
      [
        [
          base,
          {
            ...front(ids),
            orientation: 'iso',
            auxiliary: {
              sourceViewId: customId,
              label: 'A',
              direction: { x: 1, y: 0, z: 0 },
              x: { x: 0, y: 1, z: 0 }
            }
          }
        ],
        /taken from a custom view/
      ]
    ];
    for (const [views, message] of cases)
      expect(drawingSetError({ sheets: [sheetOf(views)] })).toMatch(message);
    // Only a custom view is turned; a named one stays as named.
    const document = boxDocument([20, 10, 6]);
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.addDrawingSheet({
        sheet: sheetOf([front(document.bodyOrder)])
      })
    );
    expect(() =>
      manager.execute(
        commandFactories.updateDrawingView({
          sheetId,
          viewId: frontId,
          customFrame: frame
        })
      )
    ).toThrow(/not a custom view/);
    expect(() =>
      manager.execute(
        commandFactories.addDrawingView({
          sheetId,
          view: custom(document.bodyOrder, {
            ...frame,
            x: { x: 2, y: 0, z: 0 }
          })
        })
      )
    ).toThrow(/invalid custom view frame/);
  });

  it('measures true lengths parallel to the view, refuses foreshortened ones, and re-judges them when the view turns', async () => {
    const document = boxDocument([20, 10, 6]);
    const bodyId = document.bodyOrder[0]!;
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const body = bodies[bodyId]!;
    const { min, max } = body.bbox;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    // The 20 mm edge along X at the front top, and the 6 mm one up Z at the
    // front left.
    const along = edgeAlong(
      body,
      'x',
      (p) => near(p.y, min.y) && near(p.z, max.z)
    );
    const upright = edgeAlong(
      body,
      'z',
      (p) => near(p.x, min.x) && near(p.y, min.y)
    );
    const dimension = (
      annotationId: string,
      edge: EdgeTopology,
      direction: 'aligned' | 'horizontal' | 'vertical' = 'aligned'
    ): DrawingAnnotation => ({
      annotationId: annotationId as DrawingAnnotationId,
      kind: 'linear',
      viewId: customId,
      direction,
      from: { edge: { bodyId, hash: edge.hash }, anchor: 'first' },
      to: { edge: { bodyId, hash: edge.hash }, anchor: 'second' },
      placementMm: { x: 0, y: 15 }
    });
    const annotations = [
      dimension('dann_along', along),
      dimension('dann_up', upright),
      // Page axes are no model axes in a custom view: a horizontal or
      // vertical span is held to the same rule.
      dimension('dann_along_h', along, 'horizontal'),
      dimension('dann_up_v', upright, 'vertical')
    ];
    const resolve = (frame: DrawingCustomFrame) =>
      resolveSheetAnnotations(
        sheetOf([custom([bodyId], frame)], annotations),
        bodies,
        'mm'
      );
    // Seen from in front and 30° above: X lies in the view's plane, Z
    // slopes into it.
    const tilted = resolve(
      drawingCustomFrameFromAngles({ azimuth: 0, elevation: 30 })
    );
    const ok = tilted.get('dann_along' as DrawingAnnotationId)!;
    expect(ok.ok && ok.resolved.label).toBe('20');
    const okH = tilted.get('dann_along_h' as DrawingAnnotationId)!;
    expect(okH.ok && okH.resolved.label).toBe('20');
    for (const id of ['dann_up', 'dann_up_v']) {
      const refused = tilted.get(id as DrawingAnnotationId)!;
      expect(!refused.ok && refused.reason, id).toBe('foreshortened');
    }
    // Turned about Z as well, the X edge slopes into the view too.
    const turned = resolve(
      drawingCustomFrameFromAngles({ azimuth: 30, elevation: 30 })
    );
    // A horizontal span there would read 20 cos 30° = 17.32: refused.
    for (const id of ['dann_along', 'dann_along_h']) {
      const lost = turned.get(id as DrawingAnnotationId)!;
      expect(!lost.ok && lost.reason, id).toBe('foreshortened');
    }
    // Level again, rolled: both are square to the sight and read true.
    const level = resolve(
      drawingCustomFrameFromAngles({ azimuth: 0, elevation: 0, roll: 20 })
    );
    for (const [id, label] of [
      ['dann_along', '20'],
      ['dann_up', '6']
    ] as const) {
      const entry = level.get(id as DrawingAnnotationId)!;
      expect(entry.ok && entry.resolved.label).toBe(label);
    }
    // A pick made under one direction is not a pick under another.
    expect(
      drawingViewSignature(
        custom(
          [bodyId],
          drawingCustomFrameFromAngles({ azimuth: 0, elevation: 30 })
        )
      )
    ).not.toBe(
      drawingViewSignature(
        custom(
          [bodyId],
          drawingCustomFrameFromAngles({ azimuth: 1, elevation: 30 })
        )
      )
    );
  });

  it('is refused by name as a section, detail or auxiliary source, and exports as vector PDF', async () => {
    const document = boxDocument([20, 10, 6]);
    const bodyId = document.bodyOrder[0]!;
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const sheet = sheetOf([
      front([bodyId]),
      custom(
        [bodyId],
        drawingCustomFrameFromAngles({ azimuth: 30, elevation: 20 })
      )
    ]);
    expect(drawingSetError({ sheets: [sheet] })).toBeNull();
    const drawn = composed(sheet, bodies);
    const customEntry = drawn[1]!;
    const box = viewPageBox(
      customEntry.view,
      customEntry.projection.bounds!,
      sheet,
      'mm'
    );
    const middle: [number, number] = [
      box.x + box.width / 2,
      box.y + box.height / 2
    ];
    expect(detailSourceAt(sheet, drawn, middle, 'mm')).toBeNull();
    expect(sectionSourceAt(sheet, drawn, middle, 'mm')).toBeNull();
    expect(customViewAt(sheet, drawn, middle, 'mm')?.view.viewId).toBe(
      customId
    );
    const hit = pickableEdges(sheet, drawn, bodies, 'mm').find(
      (entry) => entry.view.viewId === customId
    )!;
    expect(auxiliaryEdgeRefusal(hit)).toMatch(/custom view/);
    // Exported with its edges among the page's strokes.
    const page = composeSheetPage(
      sheet,
      drawn,
      { projectName: 'Box', units: 'mm' },
      composeSheetAnnotations(
        sheet,
        drawn,
        resolveSheetAnnotations(sheet, bodies, 'mm'),
        'mm'
      )
    );
    const pdf = readDrawingPdf(sheetPagesToPdf([page], 'Box'));
    expect(pdf).toHaveLength(1);
    const alone = composeSheetPage(sheetOf([sheet.views[0]!]), [drawn[0]!], {
      projectName: 'Box',
      units: 'mm'
    });
    expect(page.strokes.length).toBeGreaterThan(alone.strokes.length);
  });
});
