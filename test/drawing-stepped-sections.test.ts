import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  assertStorableDocument,
  booleanBodies,
  createProjectDocument,
  hasDrawingSteppedSection,
  transformBody,
  updateDrawingView
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  drawingEffectiveSectionSteps,
  drawingSectionCut,
  drawingSectionStepAxis,
  drawingSetError,
  toUserId,
  type BodyId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import {
  composeSheetPage,
  sectionLineOnPage
} from '../apps/web/src/lib/drawing/sheetPage';
import { sectionPlaneKey } from '../apps/web/src/lib/drawing/sheetSources';
import { referenceTrust } from '../apps/web/src/lib/drawing/annotations';
import { resolveEdge } from '../apps/web/src/lib/topologyResolution';
import {
  sectionEdgeNaming,
  sectionEdgeSlot
} from '../packages/kernel-adapter/src/exact-drawing-section';

/**
 * D03 stepped (offset) sections (schema v93): an aligned section whose
 * cutting line steps to another depth along its run. On a 40 × 20 × 10
 * block seen from the front, the line runs at z = 3 to x = 20 and at z = 7
 * after it: the top-down section keeps an L-shaped block, hatches both cut
 * faces, and draws no line where it steps.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_stepped' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;
const sectionId = 'dvw_section' as DrawingViewId;

function block(): ProjectDocument {
  return addPrimitiveFeature(createProjectDocument('Block', toUserId('test')), {
    name: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 20, depth: 10 }
  });
}

/** Front view and, above it in third angle, the stepped top section. */
function sheetOf(
  bodyId: BodyId,
  section: Partial<NonNullable<DrawingView['section']>> = {}
): DrawingSheet {
  return {
    sheetId,
    name: 'Stepped',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 2, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'test' },
    views: [
      {
        viewId: frontId,
        orientation: 'front',
        bodyIds: [bodyId],
        centerMm: { x: 150, y: 80 },
        hiddenLines: false
      },
      {
        viewId: sectionId,
        orientation: 'top',
        bodyIds: [bodyId],
        centerMm: { x: 150, y: 200 },
        hiddenLines: false,
        section: {
          sourceViewId: frontId,
          label: 'A',
          // Looking down (−z), the plane z = 3 is at depth −3.
          depth: -3,
          steps: [{ at: 20, depth: -7 }],
          ...section
        }
      }
    ]
  };
}

describe('stepped section schema', () => {
  const bodyId = 'body_1' as BodyId;

  it('accepts ascending steps and refuses others by name', () => {
    expect(drawingSetError({ sheets: [sheetOf(bodyId)] })).toBeNull();
    const broken = (section: Partial<NonNullable<DrawingView['section']>>) =>
      drawingSetError({ sheets: [sheetOf(bodyId, section)] });
    expect(
      broken({
        steps: [
          { at: 20, depth: -7 },
          { at: 10, depth: -5 }
        ]
      })
    ).toMatch(/out of order/);
    expect(
      broken({
        steps: Array.from({ length: 9 }, (_, i) => ({ at: i, depth: -i }))
      })
    ).toMatch(/invalid section steps \(at most 8\)/);
    expect(broken({ steps: [{ at: 20, depth: Number.NaN }] })).toMatch(
      /invalid section steps/
    );
    // The steps run along the source's x for this column pair.
    expect(drawingSectionStepAxis('front', 'top')).toEqual({
      x: 1,
      y: 0,
      z: 0
    });
    const section = sheetOf(bodyId).views[1]!;
    expect(
      drawingSectionCut({ ...section, section: section.section! }, 'front')
    ).toEqual({
      normal: { x: 0, y: 0, z: -1 },
      depth: -3,
      steps: [{ along: { x: 1, y: 0, z: 0 }, at: 20, depth: -7 }]
    });
    expect(sectionPlaneKey(section)).toBe('top@-3+dvw_front:20@-7');
    // The steps run along an axis its source sets: two sections alike but
    // cut from different views are two cuts.
    expect(
      sectionPlaneKey({
        ...section,
        section: {
          ...section.section!,
          sourceViewId: 'dvw_other' as DrawingViewId
        }
      })
    ).not.toBe(sectionPlaneKey(section));
  });

  it('gates a view update that sets or clears steps', () => {
    expect(
      hasDrawingSteppedSection({
        sheetId,
        viewId: sectionId,
        sectionSteps: [{ at: 20, depth: -7 }]
      })
    ).toBe(true);
    expect(hasDrawingSteppedSection({ sheetId, viewId: sectionId })).toBe(
      false
    );
  });

  it('edits and removes steps, and gates them at v93', () => {
    const document = block();
    const id = document.bodyOrder[0]!;
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.addDrawingSheet({
        sheet: sheetOf(id, { steps: undefined })
      })
    );
    const stepped = updateDrawingView(manager.document, {
      sheetId,
      viewId: sectionId,
      sectionSteps: [{ at: 20, depth: -7 }]
    });
    expect(stepped.drawings!.sheets[0]!.views[1]!.section!.steps).toEqual([
      { at: 20, depth: -7 }
    ]);
    expect(() => assertStorableDocument(stepped)).not.toThrow();
    expect(() =>
      assertStorableDocument({
        ...stepped,
        // The release before stepped sections, whatever came after them.
        schemaVersion: 92
      })
    ).toThrow(/Stepped sections require project schema v93/);
    const plain = updateDrawingView(stepped, {
      sheetId,
      viewId: sectionId,
      sectionSteps: []
    });
    expect('steps' in plain.drawings!.sheets[0]!.views[1]!.section!).toBe(
      false
    );
  });
});

describe('stepped section on the kernel', () => {
  it('cuts each strip only within its run, across several steps', async () => {
    // z > 7 to x = 10, z > 3 to x = 20, then z > 8: the first strip runs
    // into the deeper second but must not reach the third.
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const sheet = sheetOf(bodyId, {
      depth: -7,
      steps: [
        { at: 10, depth: -3 },
        { at: 20, depth: -8 }
      ]
    });
    const section = sheet.views[1]!;
    const cut = await adapter.drawingSection(
      document,
      [bodyId],
      drawingSectionCut({ ...section, section: section.section! }, 'front')
    );
    const body = cut[bodyId]!;
    // The block's highest point at either end: the first strip's cut at
    // x = 0, the last one's at x = 40 (the second steps between them).
    const top = (x: number) => {
      let high = -Infinity;
      for (let i = 0; i + 2 < body.vertices.length; i += 3)
        if (Math.abs(body.vertices[i]! - x) < 1e-6)
          high = Math.max(high, body.vertices[i + 2]!);
      return high;
    };
    expect(top(0)).toBeCloseTo(7, 9);
    expect(top(40)).toBeCloseTo(8, 9);
    expect(body.cutFaces).toHaveLength(3);
  });

  it('cuts each strip at its own depth, hatches both, and draws no step line', async () => {
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const synced = await adapter.syncDocument(document);
    const { min, max } = synced.bodyRepresentations[bodyId]!.bbox;
    // The test's numbers assume the block at the origin, 40 × 20 × 10.
    expect([min.x, min.y, min.z, max.x, max.y, max.z]).toEqual([
      0, 0, 0, 40, 20, 10
    ]);
    const sheet = sheetOf(bodyId);
    const section = sheet.views[1]!;
    const cut = await adapter.drawingSection(
      document,
      [bodyId],
      drawingSectionCut({ ...section, section: section.section! }, 'front')
    );
    const body = cut[bodyId]!;
    expect(body.approximate).toBeUndefined();
    // Two cut faces: z = 3 left of the step, z = 7 right of it.
    expect(body.cutFaces).toHaveLength(2);
    const projection = projectView({
      orientation: 'top',
      hiddenLines: false,
      bodies: [body]
    });
    const hatch = projection.hatch!;
    let area = 0;
    for (let i = 0; i + 5 < hatch.length; i += 6)
      area +=
        Math.abs(
          (hatch[i + 2]! - hatch[i]!) * (hatch[i + 5]! - hatch[i + 1]!) -
            (hatch[i + 4]! - hatch[i]!) * (hatch[i + 3]! - hatch[i + 1]!)
        ) / 2;
    expect(area).toBeCloseTo(20 * 20 + 20 * 20, 6);
    // No edge lies along the step (x = 20) in the drawing...
    const onStep = body.edges.filter((edge) => {
      for (let i = 0; i + 2 < edge.length; i += 3)
        if (Math.abs(edge[i]! - 20) > 1e-6) return false;
      return true;
    });
    expect(onStep).toEqual([]);
    // ...while its edges stay dimensionable: the jog is 7 − 3 = 4 tall.
    expect(
      body.edgeTopology.some(
        (edge) =>
          edge.curve?.type === 'LINE' &&
          Math.abs((edge.length ?? 0) - 4) < 1e-9 &&
          Math.abs(edge.points[0]! - 20) < 1e-9
      )
    ).toBe(true);

    // On the front view, the line runs at z = 3, jogs up at x = 20 to z = 7,
    // thick at both ends and both corners.
    const front = await adapter.drawingTessellation(document, [bodyId]);
    const frontProjection = projectView({
      orientation: 'front',
      hiddenLines: false,
      bodies: [front[bodyId]!]
    });
    const source = { view: sheet.views[0]!, projection: frontProjection };
    const line = sectionLineOnPage(sheet, section, source, 'mm')!;
    // 2:1 about the front's middle (x 20, z 5) at paper (150, 80).
    expect(line.points).toEqual([
      [150 - 40 - 4, 80 - 4],
      [150, 80 - 4],
      [150, 80 + 4],
      [150 + 40 + 4, 80 + 4]
    ]);
    const page = composeSheetPage(
      sheet,
      [source, { view: section, projection }],
      { projectName: 'Block', units: 'mm' }
    );
    const chain = page.strokes.filter((stroke) => stroke.kind === 'chain');
    expect(chain.some((stroke) => stroke.points.length === 8)).toBe(true);
    // Two ends, and two strokes at each of the two corners.
    expect(
      page.strokes.filter((stroke) => stroke.kind === 'cutting')
    ).toHaveLength(6);
    expect(page.texts.some((text) => text.text === 'SECTION A-A')).toBe(true);
  });
});

/** The plane a top section of `sheetOf` cuts, with `steps` as given. */
function topCut(
  depth: number,
  steps: { at: number; depth: number }[]
): Parameters<Adapter['drawingSection']>[2] {
  const along = { x: 1, y: 0, z: 0 };
  return {
    normal: { x: 0, y: 0, z: -1 },
    depth,
    ...(steps.length
      ? { steps: steps.map((step) => ({ along, ...step })) }
      : {})
  };
}

type SectionBody = Awaited<ReturnType<Adapter['drawingSection']>>[BodyId];

/** The cut edges' lineage names, sorted. */
function sectionNames(body: SectionBody): string[] {
  return body.edgeTopology
    .flatMap((edge) => (edge.reference ? [edge.reference.lineageName] : []))
    .sort();
}

describe('stepped section steps that change no depth', () => {
  it('drops a step to the depth the line already runs at', () => {
    expect(
      drawingEffectiveSectionSteps(3, [
        { at: 6, depth: 3 },
        { at: 15, depth: 5 },
        { at: 20, depth: 5 },
        { at: 26, depth: 2 }
      ])
    ).toEqual([
      { at: 15, depth: 5 },
      { at: 26, depth: 2 }
    ]);
    // A depth typed in another unit and converted back is that depth: an
    // inch cut at -0.3 with a jog typed as the 7.62 mm it shows.
    const jog = { at: 1, depth: -7.62 / 25.4 };
    expect(jog.depth).not.toBe(-0.3);
    expect(drawingEffectiveSectionSteps(-0.3, [jog])).toEqual([]);
    expect(
      drawingEffectiveSectionSteps(-0.3, [{ at: 1, depth: -0.31 }])
    ).toHaveLength(1);
    // A section whose every step is redundant goes to the worker plain.
    const section = sheetOf('body_1' as BodyId, {
      steps: [{ at: 6, depth: -3 }]
    }).views[1]!;
    expect(
      drawingSectionCut({ ...section, section: section.section! }, 'front')
    ).toEqual({ normal: { x: 0, y: 0, z: -1 }, depth: -3 });
    // Among others it goes as declared, for the worker to number the
    // line's spans over (it cuts without it).
    const among = sheetOf('body_1' as BodyId, {
      steps: [
        { at: 6, depth: -3 },
        { at: 15, depth: -5 }
      ]
    }).views[1]!;
    expect(
      drawingSectionCut({ ...among, section: among.section! }, 'front').steps
    ).toEqual([
      { along: { x: 1, y: 0, z: 0 }, at: 6, depth: -3 },
      { along: { x: 1, y: 0, z: 0 }, at: 15, depth: -5 }
    ]);
  });

  it('cuts and names a block as without a same-depth leading step (#2228)', async () => {
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const real = [
      { at: 15, depth: -5 },
      { at: 26, depth: -2 }
    ];
    const plain = (
      await adapter.drawingSection(document, [bodyId], topCut(-3, real))
    )[bodyId]!;
    const redundant = (
      await adapter.drawingSection(
        document,
        [bodyId],
        topCut(-3, [{ at: 6, depth: -3 }, ...real])
      )
    )[bodyId]!;
    expect(redundant.approximate).toBeUndefined();
    expect(Array.from(redundant.vertices)).toEqual(Array.from(plain.vertices));
    expect(redundant.cutFaces).toEqual(plain.cutFaces);
    expect(redundant.edges.length).toBe(plain.edges.length);
    // No seam half-way from the redundant step to the next (x = 10.5).
    const seam = redundant.edgeTopology.filter((edge) => {
      for (let i = 0; i + 2 < edge.points.length; i += 3)
        if (Math.abs(edge.points[i]! - 10.5) > 1e-6) return false;
      return true;
    });
    expect(seam).toEqual([]);
    // The spans are numbered over the declared steps: the redundant step
    // keeps its slot, so each span after it is one further on.
    expect(sectionNames(plain).length).toBeGreaterThan(0);
    expect(sectionNames(redundant)).toEqual(
      sectionNames(plain)
        .map((name) =>
          name.replace(/@(\d+)$/, (_, n: string) =>
            n === '0' ? '@0' : `@${Number(n) + 1}`
          )
        )
        .sort()
    );
  });

  it('still cuts a counterbored sleeve exactly after a same-depth step (#2226)', async () => {
    // Ø26 × 16 sleeve, Ø7.5 through bore, Ø10.7 counterbore from z = 4.
    let document = addPrimitiveFeature(
      createProjectDocument('Sleeve', toUserId('test')),
      {
        name: 'Sleeve',
        primitiveKind: 'cylinder',
        dimensions: { radius: 13, height: 16 }
      }
    );
    const sleeve = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Bore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 3.75, height: 20 }
    });
    const bore = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Bore position',
      targetBodyId: bore,
      translation: { x: 0, y: 0, z: -2 }
    }).document;
    document = addPrimitiveFeature(document, {
      name: 'Counterbore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5.35, height: 14 }
    });
    const counterbore = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Counterbore position',
      targetBodyId: counterbore,
      translation: { x: 0, y: 0, z: 4 }
    }).document;
    document = booleanBodies(document, {
      name: 'Bores',
      operation: 'subtract',
      targetBodyIds: [sleeve, bore, counterbore]
    }).document;
    const bodyId = document.bodyOrder.at(-1)!;
    const along = { x: 1, y: 0, z: 0 };
    // Looking along +z: the base cut at z = 3, stepping to z = 5 at x = 0.
    const plane = (steps: { at: number; depth: number }[]) => ({
      normal: { x: 0, y: 0, z: 1 },
      depth: 3,
      steps: steps.map((step) => ({ along, ...step }))
    });
    const one = (
      await adapter.drawingSection(
        document,
        [bodyId],
        plane([{ at: 0, depth: 5 }])
      )
    )[bodyId]!;
    expect(one.approximate).toBeUndefined();
    const two = (
      await adapter.drawingSection(
        document,
        [bodyId],
        plane([
          { at: 0, depth: 5 },
          { at: 6.5, depth: 5 }
        ])
      )
    )[bodyId]!;
    expect(two.approximate).toBeUndefined();
    expect(Array.from(two.vertices)).toEqual(Array.from(one.vertices));
    expect(two.cutFaces).toEqual(one.cutFaces);
  });
});

describe('stepped section segments at a repeated depth', () => {
  /** z = 5 and z = 3 by turns, stepping every 4 from x = `first`. */
  const alternating = (first: number) =>
    [first, 8, 12, 16, 20, 24, 28, 32].map((at, index) => ({
      at,
      depth: index % 2 === 0 ? -5 : -3
    }));
  /** The cut edge on the block's front face (y = 0) at z = 3 from x = 0. */
  const firstSpan = (body: SectionBody) =>
    body.edgeTopology.find((edge) => {
      const p = edge.points;
      const n = p.length;
      if (edge.curve?.type !== 'LINE') return false;
      for (let i = 0; i + 2 < n; i += 3)
        if (Math.abs(p[i + 1]!) > 1e-9 || Math.abs(p[i + 2]! - 3) > 1e-9)
          return false;
      return Math.min(p[0]!, p[n - 3]!) < 1e-9;
    });

  it('names each span apart and keeps its name when its jog moves (#2230)', async () => {
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const before = (
      await adapter.drawingSection(
        document,
        [bodyId],
        topCut(-3, alternating(4))
      )
    )[bodyId]!;
    const edge = firstSpan(before)!;
    expect(edge.length).toBeCloseTo(4, 9);
    // Five spans at z = 3 trace the front face: each has its own name.
    const name = edge.reference?.lineageName;
    expect(name).toMatch(/^section\.edge\..+@0$/);
    const names = sectionNames(before);
    expect(new Set(names).size).toBe(names.length);
    const after = (
      await adapter.drawingSection(
        document,
        [bodyId],
        topCut(-3, alternating(5))
      )
    )[bodyId]!;
    const moved = after.edgeTopology.find(
      (entry) => entry.reference?.lineageName === name
    )!;
    expect(moved).toBe(firstSpan(after));
    expect(moved.length).toBeCloseTo(5, 9);
  });
});

/** The cut edge on the block's face at y = `y`, at height `z`. */
function spanAt(body: SectionBody, z: number, y = 0) {
  return body.edgeTopology.find((edge) => {
    const p = edge.points;
    if (edge.curve?.type !== 'LINE') return false;
    for (let i = 0; i + 2 < p.length; i += 3)
      if (Math.abs(p[i + 1]! - y) > 1e-9 || Math.abs(p[i + 2]! - z) > 1e-9)
        return false;
    return true;
  });
}

/** A dimension on `edge` as saved, resolved against `body`'s cut edges. */
function resolveOn(
  body: SectionBody,
  bodyId: BodyId,
  edge: SectionBody['edgeTopology'][number]
) {
  const saved = { bodyId, hash: edge.hash, reference: edge.reference! };
  expect(referenceTrust(saved)).toBe('trusted');
  const representation = {
    topology: { faces: [], edges: body.edgeTopology }
  } as unknown as Parameters<typeof resolveEdge>[0];
  const found = resolveEdge(representation, saved);
  return found.ok ? found.entry : null;
}

describe('section span names across a same-depth step', () => {
  it('numbers spans over the declared steps, so later spans keep their names (review of #2462)', async () => {
    // Cut at z = 3, stepping to z = 3 (redundant) at x = 6, z = 5 at x = 15
    // and z = 2 at x = 26. The redundant step keeps its slot: the 11 mm
    // front edge (x 15–26) is `@2` and the 14 mm one (x 26–40) `@3`, as
    // they are once that step goes to a depth of its own.
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const cut = async (second: number) =>
      (
        await adapter.drawingSection(
          document,
          [bodyId],
          topCut(-3, [
            { at: 6, depth: second },
            { at: 15, depth: -5 },
            { at: 26, depth: -2 }
          ])
        )
      )[bodyId]!;
    const redundant = await cut(-3);
    const eleven = spanAt(redundant, 5)!;
    const fourteen = spanAt(redundant, 2)!;
    expect(eleven.length).toBeCloseTo(11, 9);
    expect(fourteen.length).toBeCloseTo(14, 9);
    expect(eleven.reference?.lineageName).toMatch(/@2$/);
    expect(fourteen.reference?.lineageName).toMatch(/@3$/);
    expect(spanAt(redundant, 3)!.reference?.lineageName).toMatch(/@0$/);
    expect(resolveOn(redundant, bodyId, eleven)).toBe(eleven);
    // The step given a depth of its own: the spans after it keep their
    // names, so a dimension on the 11 mm edge stays on it.
    const stepped = await cut(-4);
    expect(spanAt(stepped, 4)!.reference?.lineageName).toMatch(/@1$/);
    expect(spanAt(stepped, 5)!.reference?.lineageName).toBe(
      eleven.reference!.lineageName
    );
    expect(spanAt(stepped, 2)!.reference?.lineageName).toBe(
      fourteen.reference!.lineageName
    );
    expect(resolveOn(stepped, bodyId, eleven)).toBe(spanAt(stepped, 5));
    expect(resolveOn(stepped, bodyId, fourteen)).toBe(spanAt(stepped, 2));
  });

  it('keeps a dimension on its own edge when another edge moves to where it was (review of #2462)', async () => {
    // A 20 mm deep (y) block cut at z = 3: a dimension on the back cut edge
    // at y = 20. Moved +20 in y, the front cut edge sits at y = 20, exactly
    // where the dimensioned edge was; the dimension stays on its own edge.
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const before = (
      await adapter.drawingSection(document, [bodyId], topCut(-3, []))
    )[bodyId]!;
    const back = spanAt(before, 3, 20)!;
    expect(back.length).toBeCloseTo(40, 9);
    const moved = transformBody(document, {
      name: 'Move',
      targetBodyId: bodyId,
      translation: { x: 0, y: 20, z: 0 }
    }).document;
    const movedId = moved.bodyOrder[0]!;
    const after = (
      await adapter.drawingSection(moved, [movedId], topCut(-3, []))
    )[movedId]!;
    const front = spanAt(after, 3, 20)!;
    const movedBack = spanAt(after, 3, 40)!;
    // The front edge now carries the dimensioned edge's old hash.
    expect(front.hash).toBe(back.hash);
    expect(movedBack.reference?.lineageName).toBe(back.reference?.lineageName);
    expect(resolveOn(after, movedId, back)).toBe(movedBack);
  });
});

/**
 * The section edge naming on main before #2462, copied as the reference:
 * an edge cut by the section is named for the first of its planes (its own
 * 0, the k-th step's k) it lies wholly in, to the kernel's precision.
 */
function legacySectionSlot(
  samples: ArrayLike<number>,
  plane: Parameters<typeof sectionEdgeNaming>[0]
): number | null {
  const steps = plane.steps ?? [];
  const planes = [
    plane,
    ...steps.map((step) => ({ ...plane, depth: step.depth }))
  ];
  if (!samples || samples.length < 6) return null;
  let extent = 1;
  for (let i = 0; i < samples.length; i += 1)
    extent = Math.max(extent, Math.abs(samples[i]!));
  const tolerance = extent * 1e-9;
  const index = planes.findIndex((entry) => {
    const n = entry.normal;
    for (let i = 0; i + 2 < samples.length; i += 3) {
      const d =
        n.x * samples[i]! + n.y * samples[i + 1]! + n.z * samples[i + 2]!;
      if (Math.abs(d - entry.depth) > tolerance) return false;
    }
    return true;
  });
  return index < 0 ? null : index;
}

/** Every named cut edge of `body` carries the legacy name's slot. */
function expectLegacyNames(
  body: SectionBody,
  plane: Parameters<typeof sectionEdgeNaming>[0]
): number {
  let count = 0;
  for (const edge of body.edgeTopology) {
    const match = /^section\.edge\..+@(\d+)$/.exec(
      edge.reference?.lineageName ?? ''
    );
    if (!match) continue;
    count += 1;
    expect(Number(match[1])).toBe(legacySectionSlot(edge.points, plane));
  }
  return count;
}

describe('section edge names with no depth declared twice', () => {
  /** A seeded generator, so a failure replays. */
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  it('are the plane-indexed names main gave, across random step layouts (review of #2462)', () => {
    const next = random(2462);
    const unit = (v: { x: number; y: number; z: number }) => {
      const l = Math.hypot(v.x, v.y, v.z);
      return { x: v.x / l, y: v.y / l, z: v.z / l };
    };
    let named = 0;
    for (let layout = 0; layout < 400; layout += 1) {
      // A random frame: the plane's normal and an axis across it.
      const normal =
        layout % 2 === 0
          ? { x: 0, y: 0, z: -1 }
          : unit({ x: next() - 0.5, y: next() - 0.5, z: next() + 0.1 });
      const seed =
        Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const dot = seed.x * normal.x + seed.y * normal.y + seed.z * normal.z;
      const along = unit({
        x: seed.x - dot * normal.x,
        y: seed.y - dot * normal.y,
        z: seed.z - dot * normal.z
      });
      const across = {
        x: normal.y * along.z - normal.z * along.y,
        y: normal.z * along.x - normal.x * along.z,
        z: normal.x * along.y - normal.y * along.x
      };
      // Far from the origin at times, where the kernel's precision is
      // coarser than a near-equal pair of depths.
      const scale = [1, 100, 1e5][layout % 3]!;
      const count = Math.floor(next() * 7);
      const depths: number[] = [];
      while (depths.length < count + 1) {
        const near = depths.length > 0 && next() < 0.3;
        const depth = near
          ? depths.at(-1)! + (next() < 0.5 ? -1 : 1) * 5e-5 * (1 + next())
          : (next() - 0.5) * 40;
        if (depths.every((d) => Math.abs(d - depth) > 1e-6)) depths.push(depth);
      }
      let at = (next() - 0.5) * scale;
      const first = at;
      const steps = depths.slice(1).map((depth) => {
        at += 0.5 + next() * scale * 0.2;
        return { along, at, depth };
      });
      const plane = {
        normal,
        depth: depths[0]!,
        ...(steps.length ? { steps } : {})
      };
      const naming = sectionEdgeNaming(plane);
      const point = (depth: number, s: number, t: number) => [
        normal.x * depth + along.x * s + across.x * t,
        normal.y * depth + along.y * s + across.y * t,
        normal.z * depth + along.z * s + across.z * t
      ];
      for (let edge = 0; edge < 12; edge += 1) {
        const segment = Math.floor(next() * depths.length);
        const from = segment === 0 ? first - scale : steps[segment - 1]!.at;
        const to = segment === steps.length ? from + scale : steps[segment]!.at;
        // In its segment, across its whole plane, or off every plane.
        const kind = next();
        const depth =
          kind < 0.8 ? depths[segment]! : depths[segment]! + 0.5 + next();
        const [s0, s1] =
          kind < 0.6
            ? [from + (to - from) * next(), from + (to - from) * next()]
            : [first - 2 * scale * next(), at + 2 * scale * next()];
        const t = (next() - 0.5) * scale;
        const samples = [
          ...point(depth, s0, t),
          ...point(depth, (s0 + s1) / 2, t + next()),
          ...point(depth, s1, t)
        ];
        const legacy = legacySectionSlot(samples, plane);
        if (legacy !== null) named += 1;
        expect(sectionEdgeSlot(samples, naming)).toBe(legacy);
      }
    }
    expect(named).toBeGreaterThan(1000);
  });

  it('keeps the legacy name of a far block cut at a near-equal depth (review of #2462)', async () => {
    // Two 40 × 20 × 10 blocks, at x = 0 and x = 100 000, cut at z = 3
    // stepping at x = 50 to z = 3.00005: two depths, but within the far
    // block's precision of each other, so main named its front cut edge
    // `@0`. A dimension saved on it then stays on it after a 5 mm move.
    let document = block();
    const near = document.bodyOrder[0]!;
    document = addPrimitiveFeature(document, {
      name: 'Far block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 10 }
    });
    const far = document.bodyOrder.at(-1)!;
    const placed = (y: number) =>
      transformBody(document, {
        name: 'Far position',
        targetBodyId: far,
        translation: { x: 100_000, y, z: 0 }
      }).document;
    const plane = topCut(-3, [{ at: 50, depth: -3.00005 }]);
    const cut = async (y: number) =>
      adapter.drawingSection(placed(y), [near, far], plane);
    const frontOf = (body: SectionBody, y: number) =>
      body.edgeTopology.find((edge) => {
        const p = edge.points;
        if (edge.curve?.type !== 'LINE') return false;
        for (let i = 0; i + 2 < p.length; i += 3)
          if (
            Math.abs(p[i + 1]! - y) > 1e-6 ||
            Math.abs(p[i + 2]! - 3.00005) > 1e-6
          )
            return false;
        return p[0]! > 99_000;
      });
    const before = await cut(0);
    const front = frontOf(before[far]!, 0)!;
    expect(front.length).toBeCloseTo(40, 6);
    expect(front.reference?.lineageName).toMatch(/^section\.edge\..+@0$/);
    expect(expectLegacyNames(before[far]!, plane)).toBeGreaterThan(0);
    expect(expectLegacyNames(before[near]!, plane)).toBeGreaterThan(0);
    const after = await cut(5);
    const moved = frontOf(after[far]!, 5)!;
    expect(moved.hash).not.toBe(front.hash);
    expect(resolveOn(after[far]!, far, front)).toBe(moved);
    expectLegacyNames(after[far]!, plane);
  });

  it('are the legacy names on the earlier review cases (review of #2462)', async () => {
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const planes = [
      topCut(-3, []),
      topCut(-3, [{ at: 20, depth: -7 }]),
      topCut(-3, [
        { at: 15, depth: -5 },
        { at: 26, depth: -2 }
      ]),
      topCut(-3, [
        { at: 6, depth: -4 },
        { at: 15, depth: -5 },
        { at: 26, depth: -2 }
      ]),
      topCut(-7, [
        { at: 10, depth: -3 },
        { at: 20, depth: -8 }
      ])
    ];
    for (const plane of planes) {
      const body = (await adapter.drawingSection(document, [bodyId], plane))[
        bodyId
      ]!;
      expect(expectLegacyNames(body, plane)).toBeGreaterThan(0);
    }
  });
});

describe('section edge names at a repeated or near-equal depth', () => {
  it('keeps each declared slot of a repeated depth near another plane (review of #2462)', async () => {
    // A 40 × 20 × 10 block at x = 100 000, cut at z = 3.00005 stepping to
    // z = 3 at x = 50, z = 5 at x = 100 015 and z = 3 at x = 100 025. Both
    // z = 3 front edges lie within the far block's precision of the
    // section's own plane, but are the steps' planes: `@1` and `@3`, never
    // one shared `@0` that names neither. Each keeps its name over a move.
    const document = block();
    const bodyId = document.bodyOrder[0]!;
    const placed = (y: number) =>
      transformBody(document, {
        name: 'Far position',
        targetBodyId: bodyId,
        translation: { x: 100_000, y, z: 0 }
      }).document;
    const plane = topCut(-3.00005, [
      { at: 50, depth: -3 },
      { at: 100_015, depth: -5 },
      { at: 100_025, depth: -3 }
    ]);
    const cut = async (y: number) => {
      const moved = placed(y);
      const id = moved.bodyOrder[0]!;
      return {
        id,
        body: (await adapter.drawingSection(moved, [id], plane))[id]!
      };
    };
    /** The z = 3 front edges at y = `y`, by x. */
    const fronts = (body: SectionBody, y: number) =>
      body.edgeTopology
        .filter((edge) => {
          const p = edge.points;
          if (edge.curve?.type !== 'LINE') return false;
          for (let i = 0; i + 2 < p.length; i += 3)
            if (
              Math.abs(p[i + 1]! - y) > 1e-6 ||
              Math.abs(p[i + 2]! - 3) > 1e-6
            )
              return false;
          return true;
        })
        .sort((a, b) => a.points[0]! - b.points[0]!);
    const before = await cut(0);
    const [first, second] = fronts(before.body, 0);
    expect(fronts(before.body, 0)).toHaveLength(2);
    expect(first!.length).toBeCloseTo(15, 6);
    expect(second!.length).toBeCloseTo(15, 6);
    expect(first!.reference?.lineageName).toMatch(/^section\.edge\..+@1$/);
    expect(second!.reference?.lineageName).toMatch(/^section\.edge\..+@3$/);
    expect(first!.reference?.lineageName.replace(/@1$/, '@3')).toBe(
      second!.reference?.lineageName
    );
    const after = await cut(5);
    const moved = fronts(after.body, 5);
    expect(moved).toHaveLength(2);
    expect(moved[0]!.hash).not.toBe(first!.hash);
    expect(moved[1]!.hash).not.toBe(second!.hash);
    expect(resolveOn(after.body, after.id, first!)).toBe(moved[0]);
    expect(resolveOn(after.body, after.id, second!)).toBe(moved[1]);
  });

  it('names two spans one plane-indexed name would join for their own planes (review of #2462)', async () => {
    // The block at x = 100 000 cut at z = 3, stepping to z = 5 at
    // x = 100 010 and z = 3.00005 at x = 100 030: no depth declared twice,
    // but both 10 mm front cut edges lie within the block's precision of
    // z = 3, so main gave both `@0` and so neither a name. Each is named
    // for its span's plane instead.
    const source = block();
    const document = transformBody(source, {
      name: 'Far position',
      targetBodyId: source.bodyOrder[0]!,
      translation: { x: 100_000, y: 0, z: 0 }
    }).document;
    const bodyId = document.bodyOrder[0]!;
    const plane = topCut(-3, [
      { at: 100_010, depth: -5 },
      { at: 100_030, depth: -3.00005 }
    ]);
    const body = (await adapter.drawingSection(document, [bodyId], plane))[
      bodyId
    ]!;
    const front = body.edgeTopology
      .filter((edge) => {
        const p = edge.points;
        if (edge.curve?.type !== 'LINE') return false;
        for (let i = 0; i + 2 < p.length; i += 3)
          if (Math.abs(p[i + 1]!) > 1e-6 || Math.abs(p[i + 2]! - 3) > 1e-4)
            return false;
        return true;
      })
      .sort((a, b) => a.points[0]! - b.points[0]!);
    expect(front).toHaveLength(2);
    expect(front[0]!.length).toBeCloseTo(10, 6);
    expect(front[1]!.length).toBeCloseTo(10, 6);
    expect(front[0]!.reference?.lineageName).toMatch(/^section\.edge\..+@0$/);
    expect(front[1]!.reference?.lineageName).toMatch(/^section\.edge\..+@2$/);
  });
});
