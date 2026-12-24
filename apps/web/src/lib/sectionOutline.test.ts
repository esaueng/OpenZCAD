import { describe, expect, it, vi } from 'vitest';
import {
  toBodyId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport';
import {
  describeSectionOutline,
  measurementAnnotationsOnScreen,
  resolveSectionOutline,
  sectionOutlineExportable,
  sectionOutlineFor,
  sectionOnPickedFace,
  sectionOutlineFromReport,
  sectionOutlineWithBoundary,
  resolveSectionBoundary,
  sectionRefusalDetail,
  sectionSourceOf,
  SECTION_ON_PICKED_FACE_DETAIL,
  writeSectionDxf,
  type ViewportGeometry,
  type ViewportStandIn
} from './sectionOutline';

/**
 * The section rail has two jobs beyond drawing: it says which of the two
 * section pipelines is on screen, and it decides whether there is a drawing
 * to export. Both have been wrong in ways only this layer can be held to —
 * a section of bodies the viewport is not showing, and a live export button
 * for a section the exporter refuses.
 */

const plane = { plane: 'XY' as const, offset: 3 };
const document = { version: 7 } as unknown as ProjectDocument;

/**
 * What the viewport is drawing, the way the workspace builds it. Every
 * question about a section is asked of this and only this — there is no
 * overload that takes a document and a body list a caller paired up itself,
 * because pairing them up itself is how the section came to describe a
 * model nobody was looking at.
 */
function onScreen<S extends ViewportStandIn>(
  drawn: ProjectDocument | null,
  bodyIds: readonly BodyId[],
  standIns: S[] | null = null,
  drawnElsewhere: readonly string[] = []
): ViewportGeometry<S> {
  return {
    document: drawn,
    bodies: bodyIds.map((bodyId) => ({ bodyId }) as BodyRepresentation),
    standIns,
    drawnElsewhere
  };
}

function region(bodyId: string, area: number) {
  return {
    bodyId,
    area,
    boundary: 'exact' as 'exact' | 'approximate',
    loops: [{ kind: 'outer' as const, points: [[0, 0, 3] as const] }],
    positions: new Float32Array([0, 0, 3]),
    indices: new Uint32Array([0])
  };
}

/**
 * A region whose round edges the kernel cut into chords: the demo bracket's
 * base plate at 4 mm, two 3 mm holes as 64-sided polygons.
 */
function chorded(bodyId: string, area = 3143.5421) {
  return { ...region(bodyId, area), boundary: 'approximate' as const };
}

/** The one state the drawing may be written from. */
const exportable = sectionOutlineFromReport({
  plane: { origin: [0, 0, 3], normal: [0, 0, 1] },
  regions: [region('body_a', 540)],
  refusals: []
} as unknown as Parameters<typeof sectionOutlineFromReport>[0]);

const report = (
  regions: ReturnType<typeof region>[],
  refusals: { bodyId: string; reason: string; message: string }[] = []
) =>
  ({
    plane: { origin: [0, 0, 3], normal: [0, 0, 1] },
    regions,
    refusals
  }) as unknown as Parameters<typeof sectionOutlineFromReport>[0];

describe('the exact section asks about the bodies on screen', () => {
  it('hands the signal to the worker so a superseded cut is dropped', async () => {
    const sectionOutline = vi.fn(async () => report([region('body_a', 540)]));
    const visible: BodyId[] = [toBodyId('body_a')];
    const signal = new AbortController().signal;
    await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, visible),
      plane,
      signal
    );
    expect(sectionOutline).toHaveBeenCalledWith(
      document,
      { origin: [0, 0, 3], normal: [0, 0, 1] },
      visible,
      { signal, deferBoundaryCheck: true }
    );
  });

  it("sends the caller's visible body list to the kernel", async () => {
    const sectionOutline = vi.fn(async () => report([region('body_a', 540)]));
    const visible: BodyId[] = [toBodyId('body_a')];

    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, visible),
      plane
    );

    // Not "every body in the document": hiding and isolating never reach the
    // document, so a body the user hid would otherwise be sectioned, drawn
    // floating in empty space, and counted into the area.
    expect(sectionOutline).toHaveBeenCalledWith(
      document,
      { origin: [0, 0, 3], normal: [0, 0, 1] },
      visible,
      { deferBoundaryCheck: true }
    );
    expect(state.kind).toBe('exact');
    expect(state.kind === 'exact' && state.area).toBe(540);
  });

  it('asks about the document those bodies came from, never another one', async () => {
    // The mismatch this exists to prevent: the viewport is drawing a preview
    // document, so the visible list names a body only the preview has. Sent
    // with the LIVE document, the adapter has no geometry for it. The pair
    // is one value, so there is no call site that can split them.
    const sectionOutline = vi.fn(async () =>
      report([region('body_preview_only', 120)])
    );
    const previewDocument = { version: 8 } as unknown as ProjectDocument;
    const previewBodies: BodyId[] = [toBodyId('body_preview_only')];

    await resolveSectionOutline(
      { sectionOutline },
      onScreen(previewDocument, previewBodies),
      plane
    );

    expect(sectionOutline).toHaveBeenCalledWith(
      previewDocument,
      { origin: [0, 0, 3], normal: [0, 0, 1] },
      previewBodies,
      { deferBoundaryCheck: true }
    );
    expect(sectionOutline).not.toHaveBeenCalledWith(
      document,
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
  });

  it('asks nothing at all before a document is open', async () => {
    const sectionOutline = vi.fn(async () => report([]));
    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(null, []),
      plane
    );
    expect(sectionOutline).not.toHaveBeenCalled();
    expect(state).toEqual({ kind: 'clipping' });
  });

  it('writes the section in the export unit the preference names', async () => {
    const exportModel = vi.fn(async () => ({ text: '0\r\nEOF\r\n' }));
    const visible: BodyId[] = [toBodyId('body_a')];
    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, visible),
      plane,
      exportable,
      async () => true,
      'part',
      () => {},
      'inch'
    );
    expect(exportModel).toHaveBeenCalledWith(
      'dxf',
      document,
      visible,
      expect.objectContaining({ units: 'inch' })
    );
  });

  it('writes the DXF of the same bodies the section was cut from', async () => {
    const exportModel = vi.fn(async () => ({ text: '0\r\nEOF\r\n' }));
    const save = vi.fn(async () => true);
    const announced: string[] = [];
    const visible: BodyId[] = [toBodyId('body_a')];

    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, visible),
      plane,
      exportable,
      save,
      'part',
      (message: string) => announced.push(message)
    );

    // Millimetres unless the export-unit preference says otherwise.
    expect(exportModel).toHaveBeenCalledWith('dxf', document, visible, {
      section: { origin: [0, 0, 3], normal: [0, 0, 1] },
      units: 'mm'
    });
    expect(save).toHaveBeenCalledWith(
      'part-section.dxf',
      'dxf',
      '0\r\nEOF\r\n'
    );
    expect(announced.at(-1)).toBe(
      'Exported the XY section to part-section.dxf.'
    );
  });

  it('says so when the drawing it wrote has chords for curves', async () => {
    const exportModel = vi.fn(async () => ({ text: '0\r\nEOF\r\n' }));
    const announced: string[] = [];
    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, [toBodyId('body_a')]),
      plane,
      sectionOutlineFromReport(report([chorded('body_a')])),
      async () => true,
      'part',
      (message: string) => announced.push(message)
    );
    expect(announced.at(-1)).toBe(
      'Exported the XY section to part-section.dxf. Curved edges are written as straight segments.'
    );
  });

  it('says so when an exact section holds a curve the file writes as chords', async () => {
    // #2349: an oblique cylinder cut through its wall is an exact ellipse,
    // and the section badge rightly says exact; R12 has no ellipse, so the
    // exporter writes it as a POLYLINE and counts it. The badge is about
    // the cut, the notice is about the file.
    const polyline =
      '0\r\nSECTION\r\n2\r\nENTITIES\r\n0\r\nPOLYLINE\r\n0\r\nSEQEND\r\n0\r\nENDSEC\r\n0\r\nEOF\r\n';
    const exportModel = vi.fn(async () => ({
      text: polyline,
      sampledCurves: 1
    }));
    const save = vi.fn(async () => true);
    const announced: string[] = [];
    expect(exportable.kind === 'exact' && exportable.boundary).toBe('exact');
    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, [toBodyId('body_a')]),
      plane,
      exportable,
      save,
      'part',
      (message: string) => announced.push(message)
    );
    expect(save).toHaveBeenCalledWith('part-section.dxf', 'dxf', polyline);
    expect(announced.at(-1)).toBe(
      'Exported the XY section to part-section.dxf. Curved edges are written as straight segments.'
    );
  });

  it('writes nothing for a section the exporter would refuse', async () => {
    // The DXF button is shut in this state, so reaching the exporter means
    // a call that did not come from it — a keyboard shortcut, a future menu
    // item. The gate lives with the export, not only on the button.
    const exportModel = vi.fn(async () => ({ text: '0\r\nEOF\r\n' }));
    const save = vi.fn(async () => true);
    const announced: string[] = [];

    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, [toBodyId('body_a')]),
      plane,
      sectionOutlineFromReport(
        report(
          [region('body_a', 540)],
          [
            {
              bodyId: 'body_b',
              reason: 'area-mismatch',
              message: "The kernel's cross-section area disagrees…"
            }
          ]
        )
      ),
      save,
      'part',
      (message: string) => announced.push(message)
    );

    expect(exportModel).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    // And it says nothing: no "Exporting…" for an export that never began.
    expect(announced).toEqual([]);
  });

  it('reports a worker failure instead of throwing at the viewport', async () => {
    const sectionOutline = vi.fn(async () => {
      throw new Error('Geometry worker is unavailable.');
    });
    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, []),
      plane
    );
    expect(state).toEqual({
      kind: 'refused',
      detail: 'Geometry worker is unavailable.'
    });
  });
});

/**
 * The viewport draws a document's exact bodies until something is being
 * tried out, and then it draws an approximation over them and hides the
 * bodies underneath. A section of the document while that is up describes
 * geometry that is no longer on screen — the cut curves float beside a part
 * of a different size, the rail calls the old area exact, and the DXF button
 * writes a drawing of a model the user is not looking at.
 *
 * That happened twice for two different reasons, which is why the rule here
 * is about stand-ins in general and never about any one of them.
 */
describe('a section is of the drawing, not of the document behind it', () => {
  /** What a parameter edit nobody has applied puts on screen. */
  const parameterPreview = [
    {
      bodyId: toBodyId('body_a_preview'),
      replaces: [toBodyId('body_a')],
      color: '#8ab4f8',
      parts: []
    }
  ];

  it('has nothing to section while a parameter edit nobody applied is drawn', () => {
    const view = onScreen(document, [toBodyId('body_a')], parameterPreview);

    // The body is still listed — it is what the preview stands in FOR — but
    // there is no document to section it out of, because the shape on screen
    // is not the shape this document builds.
    expect(sectionSourceOf(view)).toEqual({
      document: null,
      bodyIds: [toBodyId('body_a')]
    });
  });

  it('asks the kernel nothing while that preview is up', async () => {
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));

    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, [toBodyId('body_a')], parameterPreview),
      plane
    );

    expect(sectionOutline).not.toHaveBeenCalled();
    // Back to the honest half of the section view: the clipped preview.
    expect(state).toEqual({ kind: 'clipping' });
    expect(sectionOutlineExportable(state)).toBe(false);
  });

  it('writes no DXF of the document a preview is standing in front of', async () => {
    // The reported defect end to end: an exact section is on screen and
    // exportable, and the user types a new parameter value without applying
    // it. The drawing that button would write is of the old geometry.
    const exportModel = vi.fn(async () => ({ text: '0\r\nEOF\r\n' }));
    const save = vi.fn(async () => true);
    const announced: string[] = [];

    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, [toBodyId('body_a')], parameterPreview),
      plane,
      exportable,
      save,
      'part',
      (message: string) => announced.push(message)
    );

    expect(exportModel).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(announced).toEqual([]);
  });

  it('refuses a stand-in it has never heard of', async () => {
    // The next one. It is not the parameter preview, it does not replace a
    // body — it adds geometry the document never built — and this file
    // learns nothing about it. Being drawn is the whole test: reaching the
    // viewport means reaching it through ViewportGeometry, and a section is
    // derived from that same value, so the refusal is structural.
    const somethingNew = [
      { kind: 'simulation-ghost', replaces: [] as BodyId[], frames: 12 }
    ];
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));
    const view = onScreen(document, [toBodyId('body_a')], somethingNew);

    expect(sectionSourceOf(view).document).toBeNull();
    expect(
      await resolveSectionOutline({ sectionOutline }, view, plane)
    ).toEqual({ kind: 'clipping' });
    expect(sectionOutline).not.toHaveBeenCalled();
  });

  it('takes the drawn section down with the geometry it described', () => {
    // The half of this the request path cannot fix: a section computed and
    // drawn a moment ago, still in state, while a parameter edit arrives and
    // hides the body it was cut from. Its curves would keep rendering beside
    // a preview of a different size, and the rail would keep calling the old
    // area exact. Not shown at all — back to the clipped preview.
    const bodies = [toBodyId('body_a')];
    expect(
      sectionOutlineFor(
        onScreen(document, bodies, parameterPreview),
        exportable
      )
    ).toEqual({ kind: 'clipping' });
    expect(
      sectionOutlineFor(
        onScreen(document, bodies, [
          { kind: 'simulation-ghost', replaces: [] as BodyId[] }
        ]),
        exportable
      )
    ).toEqual({ kind: 'clipping' });
    // And with nothing standing in, it is shown exactly as computed.
    expect(sectionOutlineFor(onScreen(document, bodies), exportable)).toBe(
      exportable
    );
  });

  it('has nothing to section while the viewer has a body posed elsewhere', async () => {
    // The Move tool. Press it, type 10 into the Z field, and the box is
    // drawn at z=10..16 while the document still builds it at z=0..6 — no
    // drag, no Apply, and nothing in the workspace's own state says so. The
    // viewer reports what it drew, which is the only place the divergence
    // exists, and a plane at z=3 that now passes under the body cannot be
    // called an exact section of it.
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));
    const view = onScreen(document, [toBodyId('body_a')], null, ['body_a']);

    expect(sectionSourceOf(view)).toEqual({
      document: null,
      bodyIds: [toBodyId('body_a')]
    });
    expect(
      await resolveSectionOutline({ sectionOutline }, view, plane)
    ).toEqual({ kind: 'clipping' });
    expect(sectionOutline).not.toHaveBeenCalled();
  });

  it('takes a drawn section down when a body is posed out from under it', () => {
    // The other half, the same as for a stand-in: a section computed a
    // moment ago and still in state would keep drawing its 200 mm² of curves
    // at z=3 in the empty space the body has left, with the rail calling
    // that area exact.
    expect(
      sectionOutlineFor(
        onScreen(document, [toBodyId('body_a')], null, ['body_a']),
        exportable
      )
    ).toEqual({ kind: 'clipping' });
  });

  it('will not write a DXF of a body the viewer has posed elsewhere', async () => {
    // The export gate is the same one reading of the same one value, so the
    // button being shut and the drawing being refused cannot come apart —
    // and a caller that skips the button is refused here too.
    const exportModel = vi.fn(async () => ({ text: 'DXF' }));
    const save = vi.fn(async () => true);
    const announced: string[] = [];

    await writeSectionDxf(
      { exportModel } as never,
      onScreen(document, [toBodyId('body_a')], null, ['body_a']),
      plane,
      exportable,
      save,
      'part',
      (message: string) => announced.push(message)
    );

    expect(exportModel).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(announced).toEqual([]);
  });

  it('refuses a posed body whatever posed it', async () => {
    // The report names bodies, never mechanisms, and nothing here asks how
    // one came to be posed. A body drawn elsewhere by something written next
    // year arrives as the same one string this rule already reads.
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));
    const view = onScreen(
      document,
      [toBodyId('body_a'), toBodyId('body_b')],
      null,
      ['body_b']
    );

    expect(sectionSourceOf(view).document).toBeNull();
    expect(
      await resolveSectionOutline({ sectionOutline }, view, plane)
    ).toEqual({ kind: 'clipping' });
    expect(sectionOutline).not.toHaveBeenCalled();
  });

  it('sections the drawing again the moment the body is put back', async () => {
    // Cancelling a Move restores the resting pose, the viewer reports an
    // empty set, and the same rule that refused finds nothing posed.
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));
    const bodies = [toBodyId('body_a')];

    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, bodies, null, []),
      plane
    );
    expect(sectionOutline).toHaveBeenCalledWith(
      document,
      { origin: [0, 0, 3], normal: [0, 0, 1] },
      bodies,
      { deferBoundaryCheck: true }
    );
    expect(state.kind).toBe('exact');
  });

  it('sections the drawing again the moment the stand-in comes down', async () => {
    // Cancelling the edit is not a special case either: the same rule that
    // refused reads the same value and finds nothing standing in.
    const sectionOutline = vi.fn(async () => report([region('body_a', 200)]));
    const bodies = [toBodyId('body_a')];

    for (const standIns of [null, []]) {
      sectionOutline.mockClear();
      const state = await resolveSectionOutline(
        { sectionOutline },
        onScreen(document, bodies, standIns),
        plane
      );
      expect(sectionOutline).toHaveBeenCalledWith(
        document,
        { origin: [0, 0, 3], normal: [0, 0, 1] },
        bodies,
        { deferBoundaryCheck: true }
      );
      expect(state.kind).toBe('exact');
    }
  });
});

describe('what the section rail may offer to export', () => {
  // Two DIFFERENT bodies: the kernel reports per solid, so two refusals
  // against one id would be one body in two states, which is the case the
  // body-granular counting below is about.
  const missed = {
    bodyId: 'body_b',
    reason: 'plane-misses-body',
    message: 'The section plane does not pass through this body.'
  };
  const mismatch = {
    bodyId: 'body_c',
    reason: 'area-mismatch',
    message: "The kernel's cross-section area (720.8013) disagrees…"
  };

  it('never reports a chorded section as exact', () => {
    // UX-013: the rail said "Exact" and 3143.54 mm² over two holes the
    // kernel had cut into 64-sided polygons; the true area is 3143.45.
    const state = sectionOutlineFromReport(report([chorded('body_a')]));
    expect(state).toMatchObject({ kind: 'exact', boundary: 'approximate' });
    const status = describeSectionOutline(state, 'mm');
    expect(status.kind).toBe('approximate');
    expect(status.detail).toBe(
      'About 3143.54 mm² of material. Curved edges are cut as straight segments.'
    );
    // The kernel's polygon is still a drawing of the whole cut.
    expect(sectionOutlineExportable(state)).toBe(true);
  });

  it('is approximate as soon as one region of several is', () => {
    const state = sectionOutlineFromReport(
      report([region('body_a', 100), chorded('body_b', 50)])
    );
    expect(state).toMatchObject({ boundary: 'approximate', area: 150 });
    expect(describeSectionOutline(state, 'mm').kind).toBe('approximate');
  });

  it('quotes no tolerance for an approximate area, even one it is handed', () => {
    // Review of #1695: every figure tried for "how far off" could understate
    // it, so none is carried. A report that still holds some — an older
    // worker's — gets no "±" and no "within" out of them.
    const state = sectionOutlineFromReport(
      report([
        {
          ...chorded('body_a', 600),
          boundaryDeviation: 0.0036136,
          areaUncertainty: 0.1362
        } as ReturnType<typeof region>
      ])
    );
    expect(state).not.toHaveProperty('boundaryDeviation');
    expect(state).not.toHaveProperty('areaUncertainty');
    const status = describeSectionOutline(state, 'mm');
    expect(status).toEqual({
      kind: 'approximate',
      detail:
        'About 600 mm² of material. Curved edges are cut as straight segments.',
      headline: 'About 600 mm² of material',
      notes: ['Curved edges are cut as straight segments.']
    });
    expect(status.detail).not.toMatch(/±|within/);
  });

  it('takes a region that does not say it is exact for approximate', () => {
    // A report from an adapter that never checked carries no verdict. That
    // is not evidence of an exact boundary.
    const { boundary: _unsaid, ...unchecked } = region('body_a', 540);
    const state = sectionOutlineFromReport(
      report([unchecked as ReturnType<typeof region>])
    );
    expect(state).toMatchObject({ kind: 'exact', boundary: 'approximate' });
    expect(describeSectionOutline(state, 'mm').kind).toBe('approximate');
  });

  it('keeps the notes about other bodies beside an approximate area', () => {
    const state = sectionOutlineFromReport(
      report([chorded('body_a', 540)], [missed])
    );
    expect(describeSectionOutline(state, 'mm').detail).toBe(
      'About 540 mm² of material, 1 body is not cut here. Curved edges are cut as straight segments.'
    );
  });

  describe('bodies that overlap in the cut (#2352)', () => {
    // The issue's cut: three bodies whose rectangular sections at
    // Z = 17.5 mm share a 2.166667 mm² patch. Their areas add up to
    // 13.433333 mm², while the plane they cover is 9.10 mm².
    const overlapping = () =>
      report([
        region('body_union', 8.666667),
        region('body_split', 2.166667),
        region('body_mirror', 2.6)
      ]);

    it('says the area is a sum over solids, never material', () => {
      const state = sectionOutlineFromReport(overlapping());
      // The measured value is kept as it was: the sum of the bodies' areas.
      expect(state).toMatchObject({ kind: 'exact', boundary: 'exact' });
      expect(state.kind === 'exact' && state.area).toBeCloseTo(13.433334, 6);
      const status = describeSectionOutline(state, 'mm');
      expect(status).toEqual({
        kind: 'exact',
        detail:
          '13.43 mm² summed over 3 solids (overlapping regions count more than once)',
        // The panel's line keeps the sum and the count; the caveat is one
        // tap away, never dropped.
        headline: '13.43 mm² over 3 solids',
        notes: ['Overlapping regions count more than once.']
      });
      expect(status.headline).not.toMatch(/of material/);
      expect(status.detail).not.toMatch(/of material/);
    });

    it('says so beside the notes and in an approximate section', () => {
      const state = sectionOutlineFromReport(
        report([chorded('body_a', 100), region('body_c', 50)], [missed])
      );
      expect(describeSectionOutline(state, 'mm').detail).toBe(
        'About 150 mm² summed over 2 solids (overlapping regions count more than once), 1 body is not cut here. Curved edges are cut as straight segments.'
      );
    });

    it('counts solids, not bodies: a STEP body of two overlapping cubes beside a third', () => {
      // Review of #2512: two 10 mm cubes offset by 5 mm imported as ONE
      // body, plus a separate cube. The kernel sections each solid, so the
      // 50 mm² patch inside the imported body counts twice in 300 mm².
      const state = sectionOutlineFromReport(
        report([
          region('body_import', 100),
          region('body_import', 100),
          region('body_cube', 100)
        ])
      );
      const detail = describeSectionOutline(state, 'mm').detail;
      expect(detail).toBe(
        '300 mm² summed over 3 solids (overlapping regions count more than once)'
      );
      expect(detail).not.toMatch(/bodies|of material/);
    });

    it('never calls one body of two overlapping solids material', () => {
      const state = sectionOutlineFromReport(
        report([region('body_import', 100), region('body_import', 100)])
      );
      expect(describeSectionOutline(state, 'mm').detail).toBe(
        '200 mm² summed over 2 solids (overlapping regions count more than once)'
      );
    });
  });

  it('counts a plane that misses a body apart from one it cannot section', () => {
    const state = sectionOutlineFromReport(
      report([region('body_a', 540)], [missed, mismatch])
    );
    expect(state).toMatchObject({ kind: 'exact', missed: 1, unsectioned: 1 });
  });

  it("counts bodies, not the kernel's per-solid outcomes", () => {
    // One imported body holding two solids, the plane through one of them.
    // The kernel answers per solid, so the same body appears as a region
    // AND as a refusal. Counting refusals told the user "1 body is not cut
    // here" while pointing at that body's own cross-section.
    const state = sectionOutlineFromReport(
      report(
        [region('body_import', 100)],
        [
          {
            bodyId: 'body_import',
            reason: 'plane-misses-body',
            message: 'The section plane does not pass through this body.'
          }
        ]
      )
    );
    expect(state).toMatchObject({ kind: 'exact', missed: 0, unsectioned: 0 });
    expect(sectionOutlineExportable(state)).toBe(true);
    expect(describeSectionOutline(state, 'mm').detail).toBe(
      '100 mm² of material'
    );
  });

  it('counts a body with two kinds of refusal once, as unsectioned', () => {
    // Three solids under one body: one missed, one refused, none cut. The
    // drawing is what decides — a body with material the exporter cannot
    // write is unsectioned, never "not cut here".
    const state = sectionOutlineFromReport(
      report(
        [region('body_a', 540)],
        [
          { ...missed, bodyId: 'body_multi' },
          { ...mismatch, bodyId: 'body_multi' }
        ]
      )
    );
    expect(state).toMatchObject({ kind: 'exact', missed: 0, unsectioned: 1 });
    expect(sectionOutlineExportable(state)).toBe(false);
  });

  it('shuts the export for a body the document has no geometry for', () => {
    // The adapter refuses a body id its build never made rather than losing
    // the whole section to a throw. It is not the plane missing, so the
    // drawing is off: `exportSectionDxf` fails closed on the same body.
    const state = sectionOutlineFromReport(
      report(
        [region('body_a', 540)],
        [
          {
            bodyId: 'body_preview_only',
            reason: 'unknown-body',
            message:
              'Body body_preview_only has no exact geometry in this model.'
          }
        ]
      )
    );
    expect(state).toMatchObject({ kind: 'exact', missed: 0, unsectioned: 1 });
    expect(sectionOutlineExportable(state)).toBe(false);
  });

  it('offers the export when the only refusal is a plane that missed', () => {
    const state = sectionOutlineFromReport(
      report([region('body_a', 540)], [missed])
    );
    expect(sectionOutlineExportable(state)).toBe(true);
    expect(describeSectionOutline(state, 'mm').detail).toBe(
      '540 mm² of material, 1 body is not cut here'
    );
  });

  it('refuses the export when a body the plane cuts has no exact section', () => {
    // `exportSectionDxf` throws on this state rather than leaving the body's
    // material out of the drawing, so the button must not offer it: the user
    // would get a raw kernel diagnostic and no file.
    const state = sectionOutlineFromReport(
      report([region('body_a', 540)], [mismatch])
    );
    expect(sectionOutlineExportable(state)).toBe(false);
    expect(describeSectionOutline(state, 'mm').detail).toBe(
      '540 mm² of material, 1 body has no exact section, so there is no drawing to export'
    );
  });

  it('never offers the export for a preview, a pending cut, or a refusal', () => {
    expect(sectionOutlineExportable({ kind: 'clipping' })).toBe(false);
    expect(sectionOutlineExportable({ kind: 'computing' })).toBe(false);
    expect(
      sectionOutlineExportable({ kind: 'refused', detail: 'no cut' })
    ).toBe(false);
  });

  it('is a refusal, not an empty section, when nothing was cut', () => {
    expect(sectionOutlineFromReport(report([], [missed]))).toEqual({
      kind: 'refused',
      detail: 'The section plane does not pass through this body.'
    });
  });

  it('says a refused cut is approximate instead of quoting the kernel', () => {
    // The panel used to read out "The kernel's cross-section area
    // (720.0000) disagrees with the tessellated witness (576.2842) by more
    // than 0.8641." — a diagnostic, with two numbers neither of which is
    // the exact area.
    const state = sectionOutlineFromReport(report([], [mismatch]));
    expect(state).toEqual({
      kind: 'refused',
      detail: 'Area is approximate for this cut.'
    });
    const detail = describeSectionOutline(state, 'mm').detail;
    expect(detail).not.toMatch(/kernel|witness|tessellat|[0-9]/);
    expect(sectionOutlineExportable(state)).toBe(false);
  });

  it('keeps every other refusal free of kernel vocabulary', () => {
    const details = new Set<string>();
    for (const reason of [
      'kernel-refused',
      'empty-section',
      'non-planar-section',
      'wire-order-unverified',
      'unknown-body'
    ] as const) {
      const state = sectionOutlineFromReport(
        report(
          [],
          [
            {
              bodyId: 'body_a',
              reason,
              message: 'The kernel returned a bspline cross-section face.'
            }
          ]
        )
      );
      expect(state.kind).toBe('refused');
      const detail = describeSectionOutline(state, 'mm').detail;
      expect(detail).toMatch(/approximately/);
      expect(detail).not.toMatch(/kernel|witness|tessellat|bspline|[0-9]/i);
      details.add(detail);
    }
    // Each refusal says its own reason, not one generic sentence (I48).
    expect(details.size).toBe(5);
  });

  it('names a round face as the reason the demos never cut exactly', () => {
    // What the paired kernel says for the Mounting Bracket's boss and holes
    // and for the Heat Sink's fillets at their default cuts (I48).
    for (const message of [
      'The kernel could not section this body: section: unsupported configuration: cylindrical section parallel to axis requires authoritative cap clipping',
      'The kernel could not section this body: section: unsupported configuration: cylindrical section requires a complete two-rim band without holes'
    ]) {
      const state = sectionOutlineFromReport(
        report([], [{ bodyId: 'body_a', reason: 'kernel-refused', message }])
      );
      expect(state.kind).toBe('refused');
      expect(describeSectionOutline(state, 'mm').detail).toMatch(
        /hole, boss or fillet/
      );
      expect(sectionOutlineExportable(state)).toBe(false);
    }
  });

  it('explains the refusal that stops the cut, not a body the plane misses', () => {
    const state = sectionOutlineFromReport(
      report(
        [],
        [
          missed,
          {
            bodyId: 'body_d',
            reason: 'kernel-refused',
            message: 'cylindrical section requires a complete two-rim band'
          }
        ]
      )
    );
    expect(state.kind).toBe('refused');
    expect(describeSectionOutline(state, 'mm').detail).toMatch(
      /hole, boss or fillet/
    );
  });
});

describe('measurement labels are placed against the drawing', () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  function annotation(id: string, bodyId?: string) {
    return {
      id,
      label: '1.00 mm²',
      selected: false,
      status: 'current' as const,
      graphic: 'anchor' as const,
      anchor: { x: 0, y: 0, z: 0 },
      segments: [],
      ...(bodyId ? { extent: { bodyId: toBodyId(bodyId), ...box } } : {})
    };
  }
  const annotations = [
    annotation('a', 'body_a'),
    annotation('b', 'body_b'),
    annotation('draft')
  ];
  const both = [toBodyId('body_a'), toBodyId('body_b')];

  it('keeps every face box while the bodies are drawn as built', () => {
    expect(
      measurementAnnotationsOnScreen(annotations, onScreen(document, both))
    ).toBe(annotations);
  });

  it('drops the box of a face under a parameter preview or a Move pose', () => {
    // The box was read from the built body. While a preview stands in for
    // it, or the viewer has posed it elsewhere, a label placed beside that
    // box would stand by geometry nobody can see — so it falls back to
    // standing outside the whole model.
    const [a, b] = measurementAnnotationsOnScreen(
      annotations,
      onScreen(document, both, [{ replaces: [toBodyId('body_a')] }])
    );
    expect(a).not.toHaveProperty('extent');
    expect(b).toBe(annotations[1]);
    const [, moved] = measurementAnnotationsOnScreen(
      annotations,
      onScreen(document, both, null, ['body_b'])
    );
    expect(moved).not.toHaveProperty('extent');
    // A hidden body is not drawn at all.
    const [hidden] = measurementAnnotationsOnScreen(
      annotations,
      onScreen(document, [toBodyId('body_b')])
    );
    expect(hidden).not.toHaveProperty('extent');
  });

  it('keeps the box of a face on a part standing at its assembly pose', () => {
    const posed = new Set([toBodyId('body_a')]);
    // The viewer reports the pose it drew, which the box already follows.
    const view = onScreen(document, both, null, ['body_a', 'body_b']);
    const [a, b] = measurementAnnotationsOnScreen(annotations, view, posed);
    expect(a).toBe(annotations[0]);
    expect(b).not.toHaveProperty('extent');
    // A parameter preview over the part still takes the box away.
    const [previewed] = measurementAnnotationsOnScreen(
      annotations,
      onScreen(document, both, [{ replaces: [toBodyId('body_a')] }]),
      posed
    );
    expect(previewed).not.toHaveProperty('extent');
  });
});

describe('a cut left on the face it was picked from', () => {
  // The top face of a 10 mm cube, picked: the cut sits on it at offset 0.
  const onTop = (offset: number): SectionViewSettings => ({
    plane: 'XY',
    source: {
      kind: 'reference',
      ref: {
        type: 'frame',
        frame: {
          origin: { x: 5, y: 5, z: 10 },
          xAxis: { x: 1, y: 0, z: 0 },
          yAxis: { x: 0, y: 1, z: 0 },
          zAxis: { x: 0, y: 0, z: 1 }
        }
      },
      label: 'Face 6 · Body 1'
    },
    basis: { origin: [5, 5, 10], normal: [0, 0, 1] },
    offset
  });

  it('is told apart from a cut moved into the body or an axis cut', () => {
    expect(sectionOnPickedFace(onTop(0))).toBe(true);
    expect(sectionOnPickedFace(onTop(-0.05))).toBe(false);
    expect(sectionOnPickedFace({ plane: 'XY', offset: 0 })).toBe(false);
  });

  it('says to move the cut into the body instead of that it misses', () => {
    const misses = { reason: 'plane-misses-body' } as const;
    expect(sectionRefusalDetail(misses, { onPickedFace: true })).toBe(
      'The cut lies on the picked face · move it into the body.'
    );
    expect(
      sectionRefusalDetail({ reason: 'empty-section' }, { onPickedFace: true })
    ).toBe(SECTION_ON_PICKED_FACE_DETAIL);
    // Any other cut keeps its own sentence.
    expect(sectionRefusalDetail(misses)).toBe(
      'The section plane does not pass through this body.'
    );
    // A refusal that is not about the plane touching keeps its own, too.
    expect(
      sectionRefusalDetail({ reason: 'area-mismatch' }, { onPickedFace: true })
    ).toBe('Area is approximate for this cut.');
  });

  it('reaches the panel from the exact section of a flush cut', async () => {
    const sectionOutline = vi.fn(async () =>
      report(
        [],
        [{ bodyId: 'body_a', reason: 'plane-misses-body', message: 'misses' }]
      )
    );
    const state = await resolveSectionOutline(
      { sectionOutline },
      onScreen(document, [toBodyId('body_a')]),
      onTop(0)
    );
    expect(state).toEqual({
      kind: 'refused',
      detail: SECTION_ON_PICKED_FACE_DETAIL
    });
  });
});

describe('a section whose curved edges are checked after it is drawn', () => {
  const pending = (bodyId: string, area: number) => ({
    ...region(bodyId, area),
    boundary: 'approximate' as const,
    boundaryPending: true as const
  });
  const deferredReport = (regions: ReturnType<typeof region>[]) =>
    ({
      ...report(regions),
      boundaryCheck: { token: 'section-boundary:3' }
    }) as Parameters<typeof sectionOutlineFromReport>[0];

  it('reads "checking", never exact, until the check comes back', () => {
    const state = sectionOutlineFromReport(
      deferredReport([pending('body_a', 540), region('body_b', 60)])
    );
    expect(state).toMatchObject({
      kind: 'exact',
      boundary: 'checking',
      boundaryToken: 'section-boundary:3',
      area: 600
    });
    const status = describeSectionOutline(state, 'mm');
    expect(status.kind).toBe('checking');
    expect(status.detail).toBe(
      'About 600 mm² summed over 2 solids (overlapping regions count more than once). Checking the curved edges…'
    );
    // The outline is the kernel's whole cut: the drawing can be written.
    expect(sectionOutlineExportable(state)).toBe(true);
  });

  it('is approximate at once when a region is already settled approximate', () => {
    const state = sectionOutlineFromReport(
      deferredReport([pending('body_a', 540), chorded('body_b', 60)])
    );
    expect(state).toMatchObject({ boundary: 'approximate' });
    expect(state).not.toHaveProperty('boundaryToken');
  });

  it('is exact only when every region checks exact', () => {
    const state = sectionOutlineFromReport(
      deferredReport([pending('body_a', 540), pending('body_b', 60)])
    );
    expect(sectionOutlineWithBoundary(state, ['exact', 'exact'])).toMatchObject(
      { boundary: 'exact' }
    );
    expect(
      sectionOutlineWithBoundary(state, ['exact', 'exact'])
    ).not.toHaveProperty('boundaryToken');
    for (const boundaries of [
      ['exact', 'approximate'],
      ['exact'],
      [],
      null
    ] as const) {
      const settled = sectionOutlineWithBoundary(state, boundaries);
      expect(settled).toMatchObject({ boundary: 'approximate' });
      expect(describeSectionOutline(settled, 'mm').kind).toBe('approximate');
    }
  });

  it('asks the worker about the same document, and takes a failure for approximate', async () => {
    const state = sectionOutlineFromReport(
      deferredReport([pending('body_a', 540)])
    );
    const visible = [toBodyId('body_a')];
    const signal = new AbortController().signal;
    const sectionBoundary = vi.fn(async () => ['exact' as const]);
    expect(
      await resolveSectionBoundary(
        { sectionBoundary },
        onScreen(document, visible),
        state,
        signal
      )
    ).toMatchObject({ boundary: 'exact' });
    expect(sectionBoundary).toHaveBeenCalledWith(
      document,
      'section-boundary:3',
      { signal }
    );
    const failing = vi.fn(async () => {
      throw new Error('Geometry worker is unavailable.');
    });
    expect(
      await resolveSectionBoundary(
        { sectionBoundary: failing },
        onScreen(document, visible),
        state
      )
    ).toMatchObject({ boundary: 'approximate' });
    // A stand-in went up meanwhile: nothing is asked, nothing called exact.
    const covered = vi.fn(async () => ['exact' as const]);
    expect(
      await resolveSectionBoundary(
        { sectionBoundary: covered },
        onScreen(document, visible, [{ replaces: visible }]),
        state
      )
    ).toMatchObject({ boundary: 'approximate' });
    expect(covered).not.toHaveBeenCalled();
    // A settled section asks nothing.
    const settled = sectionOutlineFromReport(report([region('body_a', 540)]));
    expect(
      await resolveSectionBoundary(
        { sectionBoundary: covered },
        onScreen(document, visible),
        settled
      )
    ).toBe(settled);
    expect(covered).not.toHaveBeenCalled();
  });
});
