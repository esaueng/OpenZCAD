import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  drawingPaperPerModelUnit,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingLinearDimension
} from '@openzcad/shared';
import {
  annotationAnchor,
  composeSheetAnnotations,
  layoutAnnotation,
  markBrokenHosts,
  markHiddenLeaders,
  resolveDrawingAnnotation,
  resolveSheetAnnotations,
  type AnnotationBox
} from '../apps/web/src/lib/drawing/annotations';
import { planAutoDimensions } from '../apps/web/src/lib/drawing/autoDimension';
import { auditDrawingDimensions } from '../apps/web/src/lib/drawing/dimensionAudit';
import {
  viewPageBox,
  viewPageTransform
} from '../apps/web/src/lib/drawing/sheetPage';
import {
  boxOperations,
  bracketOperations,
  buildPart,
  countersunkPlate,
  flangeOperations,
  footOperations,
  frontId,
  frustumOperations,
  plateOperations,
  roundedOperations,
  sheetOf,
  slopedOperations,
  stepOperations,
  topId
} from './helpers/drawing-dimension-fixtures';
import {
  autoDimension,
  counter,
  drawnViews,
  expectClearLayout
} from './helpers/drawing-auto-dimension-harness';

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const kinds = (annotations: readonly DrawingAnnotation[]) =>
  annotations.map((annotation) =>
    annotation.kind === 'linear' ? annotation.direction : annotation.kind
  );

describe('D06 Auto-dimension: the corpus', () => {
  it('dimensions a plain box with three spans, from its lowest faces', async () => {
    const { bodies, bodyId } = await buildPart(adapter, boxOperations());
    const { before, plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(before.missing).toHaveLength(3);
    expect(plan.annotations).toHaveLength(3);
    expect(kinds(plan.annotations).sort()).toEqual([
      'horizontal',
      'vertical',
      'vertical'
    ]);
    expect(plan.skipped).toEqual([]);
    expect(plan.onHiddenLines).toBe(0);
    expect(audit).toMatchObject({ missing: [], redundant: [], stated: 3 });
    expectClearLayout(after, views, bodies);
  });

  it('baselines a stepped part from its datum, with no closed chain', async () => {
    const { bodies, bodyId } = await buildPart(adapter, stepOperations());
    const { plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(plan.annotations).toHaveLength(5);
    expect(audit).toMatchObject({ missing: [], redundant: [], stated: 5 });
    expect(audit.unchecked).toEqual([]);
    expectClearLayout(after, views, bodies);
  });

  it('states a 2 × 2 hole pattern by one diameter and baseline positions', async () => {
    const { bodies, bodyId } = await buildPart(
      adapter,
      plateOperations([
        [10, 6],
        [30, 6],
        [10, 14],
        [30, 14]
      ])
    );
    const { plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(kinds(plan.annotations).filter((k) => k === 'diameter')).toEqual([
      'diameter'
    ]);
    // X: hole columns and the far face; Z: hole rows and the top; Y: depth.
    expect(plan.annotations).toHaveLength(1 + 3 + 3 + 1);
    expect(audit).toMatchObject({ missing: [], redundant: [] });
    // The holes are dimensioned where they are seen as circles, visible.
    const diameter = plan.annotations.find((a) => a.kind === 'diameter')!;
    expect(diameter.viewId).toBe(frontId);
    expect(plan.onHiddenLines).toBe(0);
    expectClearLayout(after, views, bodies);
  });

  it('states a bolt circle by a Ø span between two opposite holes', async () => {
    const { bodies, bodyId } = await buildPart(adapter, flangeOperations());
    const { before, plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(before.missing.map((entry) => entry.message)).toContain(
      'Ø20 pitch diameter of the 4× Ø3 bolt circle.'
    );
    // Since v48 a Ø span between opposite holes' centres states the pitch.
    const pitch = plan.annotations.filter(
      (annotation): annotation is DrawingLinearDimension =>
        annotation.kind === 'linear' && annotation.diameter === true
    );
    expect(pitch).toHaveLength(1);
    expect([pitch[0]!.from.anchor, pitch[0]!.to.anchor]).toEqual([
      'center',
      'center'
    ]);
    const view = views.find((v) => v.view.viewId === pitch[0]!.viewId)!.view;
    expect(
      resolveDrawingAnnotation(pitch[0]!, view, bodies, 'mm')
    ).toMatchObject({ ok: true, resolved: { label: 'Ø20' } });
    expect(plan.skipped).toEqual([]);
    expect(audit).toMatchObject({ missing: [], redundant: [], unchecked: [] });
    expect(audit.stated).toBe(audit.required);
    expectClearLayout(after, views, bodies);
  });

  it('never counts a reference dimension as stating a requirement (#2573)', async () => {
    const { bodies, bodyId } = await buildPart(
      adapter,
      plateOperations([
        [10, 6],
        [30, 6]
      ])
    );
    const sheet = sheetOf(bodyId);
    const driving = autoDimension(sheet, bodies);
    expect(driving.audit).toMatchObject({ missing: [], redundant: [] });
    expect(driving.audit.stated).toBe(driving.audit.required);
    expect(kinds(driving.plan.annotations)).toContain('diameter');

    // The same dimensions, each changed to reference: still read, stated
    // nothing, so the sheet misses what an empty one does.
    const asReference = (annotation: DrawingAnnotation) =>
      ({ ...annotation, reference: true }) as DrawingAnnotation;
    const allReference = auditDrawingDimensions(
      { ...sheet, annotations: driving.plan.annotations.map(asReference) },
      bodies,
      'mm'
    );
    expect(allReference.stated).toBe(0);
    expect(allReference.required).toBe(driving.audit.required);
    expect(allReference.redundant).toEqual([]);
    expect(allReference.unchecked).toEqual([]);
    expect(allReference.missing.map((entry) => entry.message)).toEqual(
      driving.before.missing.map((entry) => entry.message)
    );

    // Only the diameter changed to reference: that size is missing again.
    const annotations = driving.plan.annotations.map((annotation) =>
      annotation.kind === 'diameter' ? asReference(annotation) : annotation
    );
    const referenced = { ...sheet, annotations };
    const audit = auditDrawingDimensions(referenced, bodies, 'mm');
    expect(audit.missing.map((entry) => entry.message)).toEqual([
      '2× Ø6 diameter.'
    ]);
    expect(audit.redundant).toEqual([]);
    expect(audit.stated).toBe(audit.required - 1);

    // Auto-dimension proposes it, and the driving diameter it adds beside
    // the reference one states it without being called a repeat.
    let next = 0;
    const plan = planAutoDimensions(
      referenced,
      drawnViews(referenced, bodies),
      bodies,
      'mm',
      () => `dann_driving${(next += 1)}` as DrawingAnnotationId
    );
    expect(plan.skipped).toEqual([]);
    expect(kinds(plan.annotations)).toEqual(['diameter']);
    const after = auditDrawingDimensions(
      { ...referenced, annotations: [...annotations, ...plan.annotations] },
      bodies,
      'mm'
    );
    expect(after).toMatchObject({ missing: [], redundant: [], unchecked: [] });
    expect(after.stated).toBe(after.required);

    // A reference dimension that no longer measures anything is still
    // listed for repair, though it states nothing.
    const broken = annotations.map((annotation) =>
      annotation.kind === 'diameter'
        ? {
            ...annotation,
            edge: {
              bodyId: annotation.edge.bodyId,
              hash: -1
            }
          }
        : annotation
    );
    const brokenId = broken.find((a) => a.kind === 'diameter')!.annotationId;
    const unread = auditDrawingDimensions(
      { ...sheet, annotations: broken },
      bodies,
      'mm'
    );
    expect(unread.unchecked).toEqual([
      {
        annotationId: brokenId,
        message: 'It does not measure anything in the current model.'
      }
    ]);
    expect(unread.stated).toBe(audit.stated);
  });

  it('dimensions the bracket with fillets and a slot completely', async () => {
    const { bodies, bodyId } = await buildPart(adapter, bracketOperations());
    const { plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    // Two equal corner rounds and two equal slot ends: counted radii.
    expect(kinds(plan.annotations)).toContain('radius');
    expect(audit).toMatchObject({ missing: [], redundant: [] });
    expect(audit.stated).toBe(audit.required);
    expect(plan.skipped).toEqual([]);
    expectClearLayout(after, views, bodies);
  });

  it('gives a rounded corner its radius and never a tangent position', async () => {
    const { bodies, bodyId } = await buildPart(adapter, roundedOperations());
    const { plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(kinds(plan.annotations)).toContain('radius');
    expect(audit).toMatchObject({ missing: [], redundant: [] });
    expect(audit.unchecked).toEqual([]);
    expectClearLayout(after, views, bodies);
  });

  it('states a slope by its angle and one corner, and derives the rest', async () => {
    const { bodies, bodyId } = await buildPart(adapter, slopedOperations());
    const { before, plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(before.missing.map((entry) => entry.message)).toContain(
      '45° slope to X.'
    );
    expect(kinds(plan.annotations)).toContain('angle');
    const angle = plan.annotations.find((a) => a.kind === 'angle')!;
    expect(angle.viewId).toBe(frontId);
    const resolved = resolveDrawingAnnotation(
      angle,
      views.find((v) => v.view.viewId === frontId)!.view,
      bodies,
      'mm'
    );
    // Its edges meet at the slope's corner with the top face, 135° inside;
    // v51 states it outside, on the top face's extension, as 45°.
    expect(angle).toMatchObject({ kind: 'angle', outside: 1 });
    expect(resolved.ok && resolved.resolved.kind).toBe('angle');
    if (resolved.ok && resolved.resolved.kind === 'angle')
      expect(resolved.resolved.value).toBeCloseTo(45, 6);
    expect(plan.skipped).toEqual([]);
    expect(audit).toMatchObject({
      missing: [],
      redundant: [],
      unmeasurable: [],
      unchecked: []
    });
    expect(audit.stated).toBe(audit.required);
    expectClearLayout(after, views, bodies);
  });

  it('calls out countersunk holes in one note, not a diameter and a chamfer', async () => {
    const { bodies, bodyId } = await countersunkPlate(adapter);
    const { before, plan, audit, after, views } = autoDimension(
      sheetOf(bodyId, [], ['top', 'front']),
      bodies
    );
    expect(before.missing.map((entry) => entry.message)).toEqual(
      expect.arrayContaining(['2× Ø6 diameter.', '2× 3 × 45° chamfer.'])
    );
    const callouts = plan.annotations.filter(
      (annotation) =>
        annotation.kind === 'diameter' && annotation.countersink !== undefined
    );
    expect(callouts).toHaveLength(1);
    expect(kinds(plan.annotations)).not.toContain('chamfer');
    const top = views.find((v) => v.view.viewId === topId)!.view;
    expect(
      resolveDrawingAnnotation(callouts[0]!, top, bodies, 'mm')
    ).toMatchObject({
      ok: true,
      resolved: { label: '2× Ø6 THRU, CSK Ø12 × 90°' }
    });
    expect(plan.skipped).toEqual([]);
    expect(audit).toMatchObject({
      missing: [],
      redundant: [],
      unmeasurable: [],
      unchecked: []
    });
    expect(audit.stated).toBe(audit.required);
    expectClearLayout(after, views, bodies);
  });

  it('dimensions the turned foot completely: diameters, chamfer, blends and heights', async () => {
    const { bodies, bodyId } = await buildPart(adapter, footOperations());
    const { plan, audit, after, views } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    // Three diameters face-on from above; in the front view (v49) the
    // counted chamfer and blend radius, and (v48) the heights off the
    // rims' silhouettes, the 29 to the shoulder chamfer's corner.
    expect(kinds(plan.annotations)).toEqual([
      'diameter',
      'diameter',
      'diameter',
      'chamfer',
      'radius',
      'vertical',
      'vertical',
      'vertical'
    ]);
    const spans = plan.annotations.filter(
      (a): a is DrawingLinearDimension => a.kind === 'linear'
    );
    expect(spans.every((a) => a.viewId === frontId)).toBe(true);
    expect(spans.flatMap((a) => [a.from.anchor, a.to.anchor])).toEqual([
      'silhouette',
      'silhouette',
      'silhouette',
      'chamfer-corner',
      'silhouette',
      'silhouette'
    ]);
    expect(plan.skipped).toEqual([]);
    expect(audit).toMatchObject({
      missing: [],
      redundant: [],
      unmeasurable: [],
      unchecked: [],
      stated: 8,
      required: 8
    });
    expectClearLayout(after, views, bodies);
  });
});

describe('D06 Auto-dimension: rules', () => {
  it('keeps the user’s dimensions, adds only what is missing, and is idempotent', async () => {
    const { bodies, bodyId } = await buildPart(adapter, stepOperations());
    const first = autoDimension(sheetOf(bodyId), bodies);
    // The user keeps one of them (moved), and removes the rest.
    const kept = {
      ...first.plan.annotations[0]!,
      annotationId: 'dann_user' as DrawingAnnotationId
    };
    const second = autoDimension(sheetOf(bodyId, [kept]), bodies);
    expect(second.after.annotations![0]).toEqual(kept);
    expect(second.plan.annotations).toHaveLength(
      first.plan.annotations.length - 1
    );
    expect(second.audit).toMatchObject({ missing: [], redundant: [] });
    // Run again on the finished sheet: nothing left to add.
    const again = planAutoDimensions(
      second.after,
      second.views,
      bodies,
      'mm',
      counter()
    );
    expect(again.annotations).toEqual([]);
  });

  it('never deletes a repeated user dimension, and adds nothing that repeats it', async () => {
    const { bodies, bodyId } = await buildPart(adapter, boxOperations());
    const first = autoDimension(sheetOf(bodyId), bodies);
    const width = first.plan.annotations.find(
      (a) => a.kind === 'linear' && a.direction === 'horizontal'
    )!;
    const twice = [
      { ...width, annotationId: 'dann_w1' as DrawingAnnotationId },
      {
        ...width,
        annotationId: 'dann_w2' as DrawingAnnotationId,
        placementMm: { x: width.placementMm.x, y: width.placementMm.y - 10 }
      }
    ];
    const { after, audit } = autoDimension(sheetOf(bodyId, twice), bodies);
    expect(after.annotations!.slice(0, 2)).toEqual(twice);
    expect(audit.missing).toEqual([]);
    expect(audit.redundant.map((entry) => entry.annotationId)).toEqual([
      'dann_w2'
    ]);
  });

  it('never dimensions the isometric view', async () => {
    const { bodies, bodyId } = await buildPart(adapter, plateOperations());
    const sheet = sheetOf(bodyId, [], ['front', 'top', 'iso']);
    const { plan, audit } = autoDimension(sheet, bodies);
    const iso = sheet.views.find((view) => view.orientation === 'iso')!;
    expect(plan.annotations.length).toBeGreaterThan(0);
    expect(plan.annotations.some((a) => a.viewId === iso.viewId)).toBe(false);
    expect(audit).toMatchObject({ missing: [], redundant: [] });
  });

  it('measures only edges whose identity no other edge shares', async () => {
    const { bodies, bodyId } = await buildPart(
      adapter,
      plateOperations([
        [10, 6],
        [30, 6],
        [10, 14],
        [30, 14]
      ])
    );
    const { plan } = autoDimension(sheetOf(bodyId), bodies);
    const body = bodies[bodyId]!;
    const hashes = new Map<number, number>();
    for (const edge of body.topology!.edges)
      hashes.set(edge.hash, (hashes.get(edge.hash) ?? 0) + 1);
    for (const annotation of plan.annotations) {
      const refs =
        annotation.kind === 'linear'
          ? [annotation.from, annotation.to].flatMap((point) =>
              'edge' in point ? [point.edge] : []
            )
          : (annotation.kind === 'diameter' || annotation.kind === 'radius') &&
              'edge' in annotation
            ? [annotation.edge]
            : [];
      for (const ref of refs) expect(hashes.get(ref.hash)).toBe(1);
    }
  });

  it('skips with a reason when the sheet has no view that shows an axis', async () => {
    const { bodies, bodyId } = await buildPart(adapter, boxOperations());
    // Front only: Y is never seen true size.
    const sheet = sheetOf(bodyId, [], ['front']);
    const { plan, audit } = autoDimension(sheet, bodies);
    expect(plan.annotations).toHaveLength(2);
    expect(plan.skipped.map((entry) => entry.message)).toEqual([
      expect.stringMatching(/^Y: .*add a view that shows Y\.$/)
    ]);
    expect(audit.missing).toEqual([]);
  });

  it('locates a hole inside its view, beside it, and keeps overall sizes outside', async () => {
    const { bodies, bodyId } = await buildPart(adapter, plateOperations());
    const { plan, after, views, audit } = autoDimension(
      sheetOf(bodyId),
      bodies
    );
    expect(audit).toMatchObject({ missing: [], redundant: [] });
    const k = drawingPaperPerModelUnit(after.scale, 'mm');
    const placed = plan.annotations.flatMap((annotation) => {
      if (annotation.kind !== 'linear') return [];
      const entry = views.find((v) => v.view.viewId === annotation.viewId)!;
      const toPage = viewPageTransform(
        entry.view,
        entry.projection.bounds!,
        after,
        'mm'
      );
      const outline = viewPageBox(
        entry.view,
        entry.projection.bounds!,
        after,
        'mm'
      );
      const resolution = resolveDrawingAnnotation(
        annotation,
        entry.view,
        bodies,
        'mm'
      );
      if (!resolution.ok || resolution.resolved.kind !== 'linear') return [];
      const { box } = layoutAnnotation(
        resolution.resolved,
        toPage,
        k,
        annotationAnchor(annotation, entry.view)
      );
      const ends = [resolution.resolved.from, resolution.resolved.to].map(
        (point) => toPage(...point)
      );
      const axis = annotation.direction === 'horizontal' ? 0 : 1;
      const [lo, hi] =
        axis === 0
          ? [outline.x, outline.x + outline.width]
          : [outline.y, outline.y + outline.height];
      const onOutline = (p: [number, number]) =>
        Math.abs(p[axis] - lo) < 0.01 || Math.abs(p[axis] - hi) < 0.01;
      const inside =
        box.x >= outline.x &&
        box.y >= outline.y &&
        box.x + box.width <= outline.x + outline.width &&
        box.y + box.height <= outline.y + outline.height;
      return [{ overall: ends.every(onOutline), inside }];
    });
    // The 40 and 20 envelope outside; a hole's position beside the hole.
    expect(placed.filter((p) => p.overall).every((p) => !p.inside)).toBe(true);
    expect(placed.some((p) => !p.overall && p.inside)).toBe(true);
    expectClearLayout(after, views, bodies);
  });

  it('stacks spans shortest nearest the part', async () => {
    const { bodies, bodyId } = await buildPart(adapter, stepOperations());
    const { plan, after, views } = autoDimension(sheetOf(bodyId), bodies);
    const front = views.find((entry) => entry.view.viewId === frontId)!;
    const toPage = viewPageTransform(
      front.view,
      front.projection.bounds!,
      after,
      'mm'
    );
    const outline = viewPageBox(
      front.view,
      front.projection.bounds!,
      after,
      'mm'
    );
    const vertical = plan.annotations.flatMap((annotation) => {
      if (
        annotation.viewId !== frontId ||
        annotation.kind !== 'linear' ||
        annotation.direction !== 'vertical'
      )
        return [];
      const resolution = resolveDrawingAnnotation(
        annotation,
        front.view,
        bodies,
        'mm'
      );
      if (!resolution.ok || resolution.resolved.kind !== 'linear') return [];
      const x = front.view.centerMm.x + annotation.placementMm.x;
      return [
        {
          value: resolution.resolved.value,
          distance: Math.min(
            Math.abs(x - outline.x),
            Math.abs(x - (outline.x + outline.width))
          ),
          page: toPage(...resolution.resolved.from)
        }
      ];
    });
    expect(vertical.map((entry) => entry.value).sort()).toEqual([10, 20]);
    const [short, long] = [...vertical].sort((p, q) => p.value - q.value);
    expect(short!.distance).toBeLessThan(long!.distance);
  });
});

describe('#2891: Auto-dimension reads each body by its own coincidence', () => {
  it('never counts a small part’s edge visible off a line 0.1 mm beside it because a large body shares its views', async () => {
    const { bodies, bodyId } = await buildPart(adapter, boxOperations());
    // Every visible line drawn 0.1 mm above where the box's edges are: at
    // 1:1 the box's own tolerance (the paper's 0.05 mm) reads its level
    // edges as not drawn visible (an upright one still lies on its line).
    const views = drawnViews(sheetOf(bodyId), bodies).map((entry) => ({
      ...entry,
      projection: {
        ...entry.projection,
        edgeRuns: {
          visible: (entry.projection.edgeRuns ?? entry.projection).visible.map(
            (run) =>
              Float64Array.from(run, (value, i) =>
                i % 2 === 1 ? value + 0.1 : value
              )
          ),
          hidden: []
        }
      }
    }));
    const alone = planAutoDimensions(
      sheetOf(bodyId),
      views,
      bodies,
      'mm',
      counter()
    );
    expect(alone.annotations.length).toBeGreaterThan(0);
    expect(alone.onHiddenLines).toBeGreaterThan(0);
    // A body 2,000 long in the same views (only its size matters here,
    // with no edges of its own) leaves the box's edges at its tolerance,
    // never 2 mm off the large body's.
    const large = 'body_large' as BodyId;
    const withLarge: Record<string, BodyRepresentation> = {
      ...bodies,
      [large]: {
        ...bodies[bodyId]!,
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 2000, y: 0, z: 0 } },
        topology: undefined
      }
    };
    const both = (view: (typeof views)[number]['view']) => ({
      ...view,
      bodyIds: [bodyId, large]
    });
    const sheet = sheetOf(bodyId);
    const mixed = planAutoDimensions(
      { ...sheet, views: sheet.views.map(both) },
      views.map((entry) => ({ ...entry, view: both(entry.view) })),
      withLarge,
      'mm',
      counter()
    );
    expect(mixed.onHiddenLines).toBe(alone.onHiddenLines);
    expect(mixed.annotations).toEqual(alone.annotations);
  });
});

describe('#2214: Auto-dimension and a frustum', () => {
  it.each([
    ['widening downward', 13, 12],
    ['widening upward', 12, 13]
  ])(
    'plans no chamfer for a 1:16 Cone primitive %s, as the check reads it',
    async (_, bottom, top) => {
      const { bodies, bodyId } = await buildPart(
        adapter,
        frustumOperations(bottom, top)
      );
      const { plan, audit } = autoDimension(sheetOf(bodyId), bodies);
      expect(kinds(plan.annotations)).toEqual(['vertical']);
      expect(plan.annotations.some((a) => a.kind === 'chamfer')).toBe(false);
      // The taper it leaves is the check's own note, not a chamfer it could
      // not place.
      expect(plan.skipped.map((entry) => entry.message)).toEqual([
        '1.79° taper to the axis (1:16 on diameter): its size and position need a dimension this check does not read yet.'
      ]);
      expect(audit).toMatchObject({ missing: [], redundant: [] });
    }
  );
});

describe('#3167: Auto-dimension keeps clear of attached frames where the sheet draws them', () => {
  const id = (name: string) => `dann_${name}` as DrawingAnnotationId;
  const frame = (
    name: string,
    amount: number,
    placementMm: { x: number; y: number }
  ) =>
    ({
      annotationId: id(name),
      kind: 'feature-control-frame',
      viewId: frontId,
      attachedTo: id('host'),
      characteristic: 'flatness',
      amount,
      placementMm
    }) as DrawingAnnotation;
  const overlaps = (a: AnnotationBox, b: AnnotationBox) =>
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

  /**
   * The stepped part with the user's shorter span moved out to the second
   * row below the front view, carrying `frames`: frames hang beneath its
   * text, where the longer span would otherwise go.
   */
  const plannedAround = async (
    frames: (
      host: DrawingAnnotation,
      body: BodyRepresentation,
      bodyId: BodyId
    ) => DrawingAnnotation[]
  ) => {
    const { bodies, bodyId } = await buildPart(adapter, stepOperations());
    const first = autoDimension(sheetOf(bodyId), bodies);
    const short = first.plan.annotations.find(
      (a) => a.kind === 'linear' && a.direction === 'horizontal'
    )!;
    const host = {
      ...short,
      annotationId: id('host'),
      placementMm: { x: short.placementMm.x, y: -28 }
    };
    const sheet = sheetOf(bodyId, [
      host,
      ...frames(host, bodies[bodyId]!, bodyId)
    ]);
    const views = drawnViews(sheet, bodies);
    const plan = planAutoDimensions(sheet, views, bodies, 'mm', counter());
    const after = {
      ...sheet,
      annotations: [...sheet.annotations!, ...plan.annotations]
    };
    // Resolved as the editor resolves the sheet it draws.
    const resolutions = markBrokenHosts(
      after,
      markHiddenLeaders(
        after,
        resolveSheetAnnotations(after, bodies, 'mm'),
        views,
        'mm',
        bodies
      )
    );
    const layer = composeSheetAnnotations(after, views, resolutions, 'mm');
    return { plan, layer, views, resolutions };
  };

  it('treats both stacked rows on a dimension as occupied', async () => {
    // Both click points lie on the first row: read there, the second row
    // looks free, but the sheet stacks the second frame in it.
    const at = { x: -1, y: -32 };
    const { plan, layer } = await plannedAround(() => [
      frame('f1', 0.1, at),
      frame('f2', 0.2, at)
    ]);
    const rows = [layer.boxes.get(id('f1'))!, layer.boxes.get(id('f2'))!];
    expect(rows[1]!.y + rows[1]!.height).toBeCloseTo(rows[0]!.y, 9);
    const horizontal = plan.annotations.filter(
      (a) => a.kind === 'linear' && a.direction === 'horizontal'
    );
    expect(horizontal).toHaveLength(1);
    for (const annotation of plan.annotations)
      for (const row of rows)
        expect(
          overlaps(layer.boxes.get(annotation.annotationId)!, row),
          annotation.annotationId
        ).toBe(false);
    // It still goes below the view, past the stack, rather than giving up.
    const span = layer.boxes.get(horizontal[0]!.annotationId)!;
    expect(span.y + span.height).toBeLessThan(rows[1]!.y);
  });

  it('gives a frame the sheet leaves undrawn no row in the stack', async () => {
    // Datum A's symbol points at the back bottom edge, which the front view
    // (hidden lines off) does not draw: the symbol is broken there, the
    // first frame cites A and is broken with it, and the second frame takes
    // the first row, as on the sheet.
    const at = { x: -1, y: -32 };
    const broken = {
      ...frame('f1', 0.1, at),
      characteristic: 'parallelism',
      datums: [{ letter: 'A' }]
    } as DrawingAnnotation;
    const withBroken = await plannedAround((_, body, bodyId) => {
      const { min, max } = body.bbox;
      const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
      const backBottom = body.topology!.edges.filter((edge) => {
        const p = edge.points;
        return (
          edge.displayRole !== 'seam' &&
          [p[1]!, p[p.length - 2]!].every((y) => near(y, max.y)) &&
          [p[2]!, p[p.length - 1]!].every((z) => near(z, min.z))
        );
      });
      expect(backBottom).toHaveLength(1);
      const datum = {
        annotationId: id('a'),
        kind: 'datum-feature',
        viewId: frontId,
        leader: {
          bodyId,
          hash: backBottom[0]!.hash,
          ...(backBottom[0]!.reference
            ? { reference: backBottom[0]!.reference }
            : {})
        },
        letter: 'A',
        placementMm: { x: -60, y: 60 }
      } as DrawingAnnotation;
      return [broken, frame('f2', 0.2, at), datum];
    });
    expect(withBroken.resolutions.get(id('a'))).toMatchObject({
      ok: false,
      reason: 'leader-hidden'
    });
    expect(withBroken.resolutions.get(id('f1'))).toMatchObject({ ok: false });
    expect(withBroken.layer.boxes.has(id('f1'))).toBe(false);
    const alone = await plannedAround(() => [frame('f2', 0.2, at)]);
    expect(withBroken.layer.boxes.get(id('f2'))).toEqual(
      alone.layer.boxes.get(id('f2'))
    );
    // Placed exactly as if the undrawn frame were not on the sheet (each
    // build names its body afresh, so only the placements compare).
    const placements = (plan: { annotations: DrawingAnnotation[] }) =>
      plan.annotations.map((a) => [a.annotationId, a.kind, a.placementMm]);
    expect(placements(withBroken.plan)).toEqual(placements(alone.plan));
  });

  it('measures a single frame under its host, not at a distant click point', async () => {
    const { plan, layer, views } = await plannedAround(() => [
      frame('f1', 0.1, { x: -80, y: 150 })
    ]);
    const drawn = layer.boxes.get(id('f1'))!;
    // The click point is nowhere near where the frame is drawn.
    const front = views.find((entry) => entry.view.viewId === frontId)!.view;
    expect(
      Math.hypot(
        front.centerMm.x - 80 - drawn.x,
        front.centerMm.y + 150 - drawn.y
      )
    ).toBeGreaterThan(100);
    for (const annotation of plan.annotations)
      expect(
        overlaps(layer.boxes.get(annotation.annotationId)!, drawn),
        annotation.annotationId
      ).toBe(false);
  });
});
