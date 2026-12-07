import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  importStepBody,
  transformBody
} from '@openzcad/document-core';
import { toBodyId, toUserId } from '@openzcad/shared';
import type {
  BodyId,
  BodyRepresentation,
  ImportedSourceReference,
  ProjectDocument,
  UnitSystem
} from '@openzcad/shared';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { buildDemoDocument, DEMO_DEFINITIONS } from '../apps/web/src/lib/demos';
import {
  describeSectionOutline,
  sectionOutlineFromReport,
  sectionPlaneSpec,
  sectionPlaneSpecFor,
  writeSectionDxf
} from '../apps/web/src/lib/sectionOutline';
import {
  HISTORY_ARENA_RECYCLE_RETIRED_SLOTS,
  MAX_HISTORY_REPLAY_WORK
} from '../packages/kernel-adapter/src/exact-history-cache';
import { sectionPlaneFrame } from '../packages/kernel-adapter/src/exact-section';
import { kernelRefusalCategoryOf } from '../packages/kernel-adapter/src/kernel-refusal';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { sectionPlaneThrough } from '../packages/viewport/src/sectionPlane';

/**
 * The document-level exact section: what the app asks for when the section
 * slider is released, and what it writes when someone exports the cut.
 */

let adapter: ExactKernelAdapter | null = null;

afterAll(() => {
  adapter?.dispose();
  adapter = null;
});

async function kernel(): Promise<ExactKernelAdapter> {
  adapter ??= await createExactKernelAdapter();
  return adapter;
}

/**
 * A 20 x 10 x 6 bar with a 4-unit bore through its thickness at (10, 5).
 * A box primitive's `depth` is its vertical extent, not its `height`.
 */
function boredBar(units: UnitSystem = 'mm'): ProjectDocument {
  let doc = createProjectDocument('Section', toUserId('user_section'), units);
  doc = addPrimitiveFeature(doc, {
    name: 'bar',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 6 }
  });
  doc = addPrimitiveFeature(doc, {
    name: 'bore',
    primitiveKind: 'cylinder',
    dimensions: { radius: 2, height: 20 }
  });
  const barId = doc.bodyOrder[0]!;
  const boreId = doc.bodyOrder.at(-1)!;
  doc = transformBody(doc, {
    name: 'Place bore',
    targetBodyId: boreId,
    translation: { x: 10, y: 5, z: -5 }
  }).document;
  return booleanBodies(doc, {
    name: 'Bore',
    operation: 'subtract',
    targetBodyIds: [barId, boreId]
  }).document;
}

/**
 * Two separate bars, 20 x 10 x 6 and 8 x 4 x 6, both standing on z = 0 so a
 * plane at z = 3 cuts each of them. Bodies are corner-origin, so the second
 * clears the first by translating in x alone.
 */
function twoBars(): {
  document: ProjectDocument;
  first: BodyId;
  second: BodyId;
} {
  let doc = createProjectDocument('Two bars', toUserId('user_section'));
  doc = addPrimitiveFeature(doc, {
    name: 'left',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 6 }
  });
  const first = doc.bodyOrder.at(-1)!;
  doc = addPrimitiveFeature(doc, {
    name: 'right',
    primitiveKind: 'box',
    dimensions: { width: 8, height: 4, depth: 6 }
  });
  const second = doc.bodyOrder.at(-1)!;
  doc = transformBody(doc, {
    name: 'Place right',
    targetBodyId: second,
    translation: { x: 40, y: 0, z: 0 }
  }).document;
  return { document: doc, first, second };
}

/**
 * ONE body holding TWO disjoint solids, written and re-imported through the
 * adapter's own STEP path because that is the only way a model gets one: a
 * 10-cube on the origin and a 6-cube lifted clear of it. A plane at z = 5
 * cuts the first solid and misses the second, so the kernel — which answers
 * per solid — reports a region and a refusal for the same body.
 */
async function twoSolidBody(exact: ExactKernelAdapter): Promise<{
  document: ProjectDocument;
  bodyId: BodyId;
}> {
  let source = createProjectDocument('Two solids', toUserId('user_section'));
  source = addPrimitiveFeature(source, {
    name: 'Low',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  source = addPrimitiveFeature(source, {
    name: 'High',
    primitiveKind: 'box',
    dimensions: { width: 6, height: 6, depth: 6 }
  });
  const high = source.bodyOrder.at(-1)!;
  source = transformBody(source, {
    name: 'Lift',
    targetBodyId: high,
    translation: { x: 40, y: 0, z: 40 }
  }).document;
  const stepText = await exact.exportStep(source, source.bodyOrder);
  const imported = importStepBody(
    createProjectDocument('Imported', toUserId('user_section')),
    {
      name: 'Imported',
      artifactId: 'artifact_two_solids',
      sourceName: 'two-solids.step',
      stepText
    }
  );
  return { document: imported.document, bodyId: imported.bodyId };
}

const XY_AT_3 = { origin: [0, 0, 3], normal: [0, 0, 1] } as const;

/** DXF is a flat stream of [group code, value] line pairs. */
function groups(text: string): Array<[number, string]> {
  const lines = text.split('\r\n').filter((line) => line.length > 0);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    pairs.push([Number(lines[i]), lines[i + 1]!]);
  }
  return pairs;
}

/** The drawing alone, for the tests that read only its entities. */
async function sectionDxfText(
  exact: ExactKernelAdapter,
  ...args: Parameters<ExactKernelAdapter['exportSectionDxf']>
): Promise<string> {
  return (await exact.exportSectionDxf(...args)).text;
}

/** Every value carried by one group code, as a number. */
function values(text: string, code: number): number[] {
  return groups(text)
    .filter(([group]) => group === code)
    .map(([, value]) => Number(value));
}

function extent(text: string, code: number): number {
  const found = values(text, code);
  return Math.max(...found) - Math.min(...found);
}

describe('sectionOutline', () => {
  it('returns the cut region with its bore, in document space', async () => {
    const exact = await kernel();
    const report = await exact.sectionOutline(boredBar(), XY_AT_3);
    expect(report.refusals).toEqual([]);
    expect(report.regions).toHaveLength(1);
    const region = report.regions[0]!;
    // The kernel keeps the bore's circle, so the area is the true one and
    // the verdict that crosses out of the build with the region is exact.
    // (A chorded boundary's verdict is covered in exact-section.test.ts.)
    expect(Math.abs(region.area - (200 - Math.PI * 4))).toBeLessThan(1e-9);
    expect(region.boundary).toBe('exact');
    // A verdict only: no figure for how far off the polygon is.
    expect(region).not.toHaveProperty('boundaryDeviation');
    expect(region).not.toHaveProperty('areaUncertainty');
    expect(region.loops.map((loop) => loop.kind)).toEqual(['outer', 'inner']);
    for (const loop of region.loops) {
      for (const point of loop.points) {
        expect(point[2]).toBeCloseTo(3, 9);
      }
    }
    expect(region.indices.length).toBeGreaterThanOrEqual(3);
  }, 120_000);

  it('sections only the bodies it is given', async () => {
    const exact = await kernel();
    const { document, first, second } = twoBars();

    const both = await exact.sectionOutline(document, XY_AT_3);
    expect(both.regions.map((region) => region.bodyId).sort()).toEqual(
      [first, second].sort()
    );

    // Hiding or isolating a body is device-local view state the document
    // never carries. Asked without a list, the adapter sections both bars —
    // so the app has to name the ones its viewport is showing, or a hidden
    // body's cut is drawn floating in empty space and its area counted in.
    const named = await exact.sectionOutline(document, XY_AT_3, [first]);
    expect(named.regions).toHaveLength(1);
    expect(named.regions[0]!.bodyId).toBe(first);
    expect(named.regions[0]!.area).toBeCloseTo(200, 3);
    expect(named.refusals).toEqual([]);
  }, 120_000);

  it('refuses a body this document has no geometry for, keeping the rest', async () => {
    const exact = await kernel();
    const { document, first } = twoBars();

    // The mismatch this guards: the viewport is showing a PREVIEW
    // document's bodies while the live document is the one being sectioned,
    // so the list names a body the live build never made. Thrown, it took
    // the whole section with it and put a raw internal message on the rail;
    // refused by name, every body that does cut is still drawn and measured.
    const report = await exact.sectionOutline(document, XY_AT_3, [
      first,
      toBodyId('body_preview_only')
    ]);
    expect(report.regions).toHaveLength(1);
    expect(report.regions[0]!.bodyId).toBe(first);
    expect(report.regions[0]!.area).toBeCloseTo(200, 3);
    expect(report.refusals).toEqual([
      {
        bodyId: 'body_preview_only',
        reason: 'unknown-body',
        message: 'Body body_preview_only has no exact geometry in this model.'
      }
    ]);
  }, 120_000);

  it('sections a preview document by ITS bodies, which the live one lacks', async () => {
    const exact = await kernel();
    const { document: live, first } = twoBars();
    // What a form preview publishes: the live document plus the command's
    // result, never written back. The viewport draws THIS document's bodies
    // while `doc` is still the one above.
    const preview = addPrimitiveFeature(live, {
      name: 'preview',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 4, depth: 6 }
    });
    const previewOnly = preview.bodyOrder.at(-1)!;
    expect(live.bodyOrder).not.toContain(previewOnly);
    const visible = [first, previewOnly];

    // Asked of the document the bodies came from, both cut.
    const shown = await exact.sectionOutline(preview, XY_AT_3, visible);
    expect(shown.refusals).toEqual([]);
    expect(shown.regions.map((region) => region.bodyId).sort()).toEqual(
      [...visible].sort()
    );
    expect(
      shown.regions.reduce((total, region) => total + region.area, 0)
    ).toBeCloseTo(200 + 16, 3);

    // Asked of the LIVE one, the preview body is refused by name — and the
    // bar is still sectioned, drawn and measured. Thrown, this took the
    // whole section down and put the throw's text on the rail instead.
    const stale = await exact.sectionOutline(live, XY_AT_3, visible);
    expect(stale.regions).toHaveLength(1);
    expect(stale.regions[0]!.bodyId).toBe(first);
    expect(stale.refusals.map((refusal) => refusal.reason)).toEqual([
      'unknown-body'
    ]);
  }, 180_000);

  it('answers per solid for a body that holds several', async () => {
    const exact = await kernel();
    const { document, bodyId } = await twoSolidBody(exact);
    const report = await exact.sectionOutline(document, {
      origin: [0, 0, 5],
      normal: [0, 0, 1]
    });
    // One body, two solids, one of them cut: a region and a refusal both
    // carrying the SAME body id. Anything counting refusals as bodies then
    // tells the user this body is not cut while drawing its cross-section.
    expect(report.regions).toHaveLength(1);
    expect(report.regions[0]!.bodyId).toBe(bodyId);
    expect(report.regions[0]!.area).toBeCloseTo(100, 3);
    expect(report.refusals).toEqual([
      {
        bodyId,
        reason: 'plane-misses-body',
        message: 'The section plane does not pass through this body.'
      }
    ]);
  }, 180_000);

  it('reports a plane that misses the body as a refusal, not a failure', async () => {
    const exact = await kernel();
    const report = await exact.sectionOutline(boredBar(), {
      origin: [0, 0, 40],
      normal: [0, 0, 1]
    });
    expect(report.regions).toEqual([]);
    expect(report.refusals).toHaveLength(1);
    expect(report.refusals[0]!.reason).toBe('plane-misses-body');
  }, 120_000);
});

describe('the demo bracket cut at 4 mm (UX-013)', () => {
  /**
   * The cut the design review made: Mounting Bracket, Top (XY), 4 mm — the
   * 80 x 40 base plate through its two radius-3 mounting holes. The rail
   * said "Exact" and 3143.54 mm² over a DXF of 132 LINEs: each hole a
   * 64-sided polygon, where the true area is 80*40 - 2*pi*3² = 3143.4513.
   *
   * Two outcomes are honest, and this holds whichever the paired kernel
   * gives: the section keeps the holes as circles and reports the analytic
   * area, or it says it is approximate. A polygon called exact is neither.
   */
  it('is exact only with circles and the analytic area', async () => {
    const exact = await kernel();
    const bracket = await buildDemoDocument(
      DEMO_DEFINITIONS.find((candidate) => candidate.key === 'bracket')!,
      toUserId('user_section'),
      (candidate) => exact.syncDocument(candidate)
    );
    const cut = { origin: [0, 0, 4], normal: [0, 0, 1] } as const;

    const report = await exact.sectionOutline(bracket, cut);
    expect(report.refusals).toEqual([]);
    expect(report.regions).toHaveLength(1);
    const region = report.regions[0]!;
    const analytic = 80 * 40 - 2 * Math.PI * 3 ** 2;
    const areaError = Math.abs(region.area - analytic);

    const drawn = groups(await sectionDxfText(exact, bracket, cut))
      .filter(([group]) => group === 0)
      .map(([, value]) => value);
    const count = (kind: string) =>
      drawn.filter((value) => value === kind).length;
    // The outline is four lines either way; the holes are what differ.
    expect(count('LINE')).toBeGreaterThanOrEqual(4);
    const analyticSection =
      count('CIRCLE') === 2 &&
      count('LINE') === 4 &&
      areaError <= analytic * 1e-6;

    const status = describeSectionOutline(
      sectionOutlineFromReport(report),
      bracket.units
    );
    expect(region.boundary).toBe(analyticSection ? 'exact' : 'approximate');
    expect(status.kind).toBe(analyticSection ? 'exact' : 'approximate');
    // An approximate area is quoted as "about", with no tolerance beside it.
    expect(status.detail.startsWith('About ')).toBe(!analyticSection);
    expect(status.detail).not.toMatch(/±|within/);
  }, 240_000);
});

describe('exportSectionDxf', () => {
  it('writes the cut outline in millimetres with the unit header', async () => {
    const exact = await kernel();
    const text = await sectionDxfText(exact, boredBar(), XY_AT_3);
    const pairs = groups(text);
    expect(pairs[0]).toEqual([0, 'SECTION']);
    expect(pairs[1]).toEqual([2, 'HEADER']);
    expect(pairs).toContainEqual([1, 'AC1009']);
    const unitsAt = pairs.findIndex(([, value]) => value === '$INSUNITS');
    expect(unitsAt).toBeGreaterThan(0);
    // 4 is millimetres, and the drawing carries no other unit claim.
    expect(pairs[unitsAt + 1]).toEqual([70, '4']);
    expect(pairs.at(-1)).toEqual([0, 'EOF']);

    // Group 10 and 20 are entity x and y: the bar is 20 mm by 10 mm.
    expect(extent(text, 10)).toBeCloseTo(20, 6);
    expect(extent(text, 20)).toBeCloseTo(10, 6);
  }, 120_000);

  it('scales an inch document into millimetres', async () => {
    const exact = await kernel();
    const text = await sectionDxfText(exact, boredBar('inch'), XY_AT_3);
    // The document is 20 inches across; the drawing is 508 mm across.
    expect(extent(text, 10)).toBeCloseTo(20 * 25.4, 4);
    expect(extent(text, 20)).toBeCloseTo(10 * 25.4, 4);
  }, 120_000);

  it('draws only the bodies it is given', async () => {
    const exact = await kernel();
    const { document, second } = twoBars();
    const text = await sectionDxfText(exact, document, XY_AT_3, [second]);
    // The small bar alone: 8 mm by 4 mm, with nothing of the 20 mm one.
    expect(extent(text, 10)).toBeCloseTo(8, 6);
    expect(extent(text, 20)).toBeCloseTo(4, 6);
  }, 120_000);

  it('refuses a drawing that would silently lose a named body', async () => {
    const exact = await kernel();
    const { document, first } = twoBars();
    // `sectionOutline` refuses this body by name and draws the rest; a
    // DRAWING may not quietly lose it, so the export fails closed. The rail's
    // export gate is shut in that state, which is what keeps a user from
    // ever seeing this message.
    await expect(
      exact.exportSectionDxf(document, XY_AT_3, [
        first,
        toBodyId('body_preview_only')
      ])
    ).rejects.toThrow(/body_preview_only has no exact geometry in this model/);
  }, 120_000);

  it('refuses to write a drawing for a plane that cuts nothing', async () => {
    const exact = await kernel();
    await expect(
      exact.exportSectionDxf(boredBar(), {
        origin: [0, 0, 40],
        normal: [0, 0, 1]
      })
    ).rejects.toThrow(/does not cut any body/);
  }, 120_000);

  it('refuses to write a drawing the kernel cannot section correctly', async () => {
    const exact = await kernel();
    // A 30 x 10 x 10 block with a slot through it from z = 4 to 10, cut at
    // z = 7: two prongs, one plane, two disjoint regions, which the kernel
    // declines to assemble (as in exact-section.test.ts).
    let fork = createProjectDocument('Fork', toUserId('user_section'));
    fork = addPrimitiveFeature(fork, {
      name: 'base',
      primitiveKind: 'box',
      dimensions: { width: 30, height: 10, depth: 10 }
    });
    const baseId = fork.bodyOrder.at(-1)!;
    fork = addPrimitiveFeature(fork, {
      name: 'slot',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 12, depth: 6 }
    });
    const slotId = fork.bodyOrder.at(-1)!;
    fork = transformBody(fork, {
      name: 'Place slot',
      targetBodyId: slotId,
      translation: { x: 10, y: -1, z: 4 }
    }).document;
    fork = booleanBodies(fork, {
      name: 'Slot',
      operation: 'subtract',
      targetBodyIds: [baseId, slotId]
    }).document;
    await expect(
      exact.exportSectionDxf(fork, { origin: [0, 0, 7], normal: [0, 0, 1] })
    ).rejects.toThrow(/could not section this body/);
  }, 120_000);

  it('draws the section down the bore as two rectangles either side of it', async () => {
    const exact = await kernel();
    // Refused through Remus 8d9ff1a ("cylindrical section parallel to axis
    // requires authoritative cap clipping"); cut exactly from 2b99337. The
    // bar's 20 x 6 section at y = 5 less the bore's 4 mm slot: two 8 x 6
    // rectangles, eight lines, at 0, 8, 12 and 20 mm across.
    const text = await sectionDxfText(exact, boredBar(), {
      origin: [0, 5, 0],
      normal: [0, 1, 0]
    });
    expect(extent(text, 10)).toBeCloseTo(20, 6);
    expect(extent(text, 20)).toBeCloseTo(6, 6);
    // Every edge of both rectangles once, as unordered endpoint pairs, read
    // from the drawing's own corner (its frame may mirror the bar's x).
    const lines: number[][] = [];
    let entity: Map<number, number> | null = null;
    const flush = () => {
      if (entity)
        lines.push([10, 20, 11, 21].map((code) => entity!.get(code)!));
    };
    for (const [code, value] of groups(text)) {
      if (code === 0) {
        flush();
        entity = value === 'LINE' ? new Map() : null;
      } else if (entity) {
        entity.set(code, Number(value));
      }
    }
    flush();
    expect(lines).toHaveLength(8);
    const u0 = Math.min(...lines.flatMap(([u1, , u2]) => [u1!, u2!]));
    const v0 = Math.min(...lines.flatMap(([, v1, , v2]) => [v1!, v2!]));
    const point = (u: number, v: number) =>
      `${Math.round(Math.abs(u - u0) * 1e6) / 1e6},${Math.round((v - v0) * 1e6) / 1e6}`;
    const segment = ([u1, v1, u2, v2]: number[]) =>
      [point(u1!, v1!), point(u2!, v2!)].sort().join(' ');
    const rectangle = (a: number, b: number) => [
      `${a},0 ${b},0`,
      `${b},0 ${b},6`,
      `${a},6 ${b},6`,
      `${a},0 ${a},6`
    ];
    expect(lines.map(segment).sort()).toEqual(
      [...rectangle(0, 8), ...rectangle(12, 20)]
        .map((pair) => pair.split(' ').sort().join(' '))
        .sort()
    );
  }, 120_000);
});

describe('an exact section the drawing can only hold as chords (#2349)', () => {
  /**
   * A 2.5 mm by 7 mm cylinder tilted about X by asin(48/65) from +Z, so its
   * axis has |axis · Y| = 48/65, turned about its own midpoint. The Front
   * (XZ) plane through that midpoint cuts the wall alone, both caps clear
   * of it: an ellipse with semi-axes 2.5 and 2.5 * 65/48, of area
   * pi * 2.5 * 2.5 * 65/48 = 26.589 mm². The kernel's cut is exact, and R12
   * has no ellipse entity, so the file can only hold it as a polyline.
   */
  const TILT_DEG = (Math.asin(48 / 65) * 180) / Math.PI;
  const ELLIPSE_AREA = (Math.PI * 2.5 * 2.5 * 65) / 48;
  const FRONT = sectionPlaneSpec({ plane: 'XZ', offset: 0 });

  function tiltedCylinder(): ProjectDocument {
    let doc = createProjectDocument('Ellipse', toUserId('user_section'));
    doc = addPrimitiveFeature(doc, {
      name: 'rod',
      primitiveKind: 'cylinder',
      dimensions: { radius: 2.5, height: 7 }
    });
    return transformBody(doc, {
      name: 'Tilt rod',
      targetBodyId: doc.bodyOrder.at(-1)!,
      translation: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: TILT_DEG, y: 0, z: 0 },
      pivot: { x: 0, y: 0, z: 3.5 }
    }).document;
  }

  it('reports the cut exact, writes one closed polyline, and counts it', async () => {
    const exact = await kernel();
    const document = tiltedCylinder();
    const report = await exact.sectionOutline(document, FRONT);
    expect(report.refusals).toEqual([]);
    expect(report.regions).toHaveLength(1);
    const region = report.regions[0]!;
    // The badge stays exact: the cut is the kernel's ellipse.
    expect(region.boundary).toBe('exact');
    expect(region.area).toBeCloseTo(ELLIPSE_AREA, 4);
    const outline = sectionOutlineFromReport(report);
    expect(describeSectionOutline(outline, document.units).kind).toBe('exact');

    const written = await exact.exportSectionDxf(document, FRONT);
    const kinds = groups(written.text)
      .filter(([group]) => group === 0)
      .map(([, value]) => value);
    expect(kinds.filter((kind) => kind === 'POLYLINE')).toHaveLength(1);
    expect(kinds).not.toContain('LINE');
    expect(kinds).not.toContain('ARC');
    expect(kinds).not.toContain('CIRCLE');
    // Group 70 bit 1 on the POLYLINE header: the ellipse is closed.
    const pairs = groups(written.text);
    const header = pairs.findIndex(([, value]) => value === 'POLYLINE');
    const flags = pairs
      .slice(header + 1)
      .find(([group]) => group === 70 || group === 0)!;
    expect(flags[0]).toBe(70);
    expect(Number(flags[1]) & 1).toBe(1);
    expect(written.sampledCurves).toBe(1);

    // What the user reads: the export says the curve is now chords, though
    // the section on screen is exact. The worker hands the adapter's count
    // straight through on its reply, as here.
    const announced: string[] = [];
    let saved = '';
    await writeSectionDxf(
      {
        exportModel: async (_format, drawn, bodyIds, options) => {
          const result = await exact.exportSectionDxf(
            drawn,
            options!.section!,
            bodyIds,
            { units: options!.units ?? 'mm' }
          );
          return {
            type: 'export',
            ok: true,
            requestId: 'test',
            format: 'dxf',
            warnings: [],
            ...result
          };
        }
      },
      {
        document,
        bodies: document.bodyOrder.map(
          (bodyId) => ({ bodyId }) as BodyRepresentation
        ),
        standIns: null,
        drawnElsewhere: []
      },
      { plane: 'XZ', offset: 0 },
      outline,
      async (_name, _format, text) => {
        saved = text;
        return true;
      },
      'rod',
      (message) => announced.push(message)
    );
    expect(saved).toBe(written.text);
    expect(announced.at(-1)).toBe(
      'Exported the XZ section to rod-section.dxf. Curved edges are written as straight segments.'
    );
  }, 120_000);

  it('adds nothing for a section written as lines and circles', async () => {
    const exact = await kernel();
    const written = await exact.exportSectionDxf(boredBar(), XY_AT_3);
    const kinds = groups(written.text)
      .filter(([group]) => group === 0)
      .map(([, value]) => value);
    expect(kinds).not.toContain('POLYLINE');
    expect(written.sampledCurves).toBe(0);
  }, 120_000);
});

describe('a section plane at 45 degrees', () => {
  /**
   * The 20 x 10 x 6 bar cut on y + z = 8: a plane leaning 45 degrees
   * between Y and Z, given the way the section view will give it, as an
   * origin, a normal and an offset along it. The cut runs from (y 8, z 0)
   * to (y 2, z 6), so the true section is 20 by 6 sqrt 2.
   */
  function solidBar(): ProjectDocument {
    return addPrimitiveFeature(
      createProjectDocument('Lean', toUserId('user_section')),
      {
        name: 'bar',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 6 }
      }
    );
  }
  const geometry = sectionPlaneThrough([10, 5, 0], [0, 1, 1]);
  // 1.5 sqrt 2 along the normal from (10, 5, 0) lands on (10, 6.5, 1.5).
  const LEANING = sectionPlaneSpecFor(geometry, 1.5 * Math.SQRT2);

  it('asks the kernel about the plane at origin + offset * normal', () => {
    expect(LEANING.normal[0]).toBe(0);
    expect(LEANING.normal[1]).toBeCloseTo(Math.SQRT1_2, 15);
    expect(LEANING.normal[2]).toBeCloseTo(Math.SQRT1_2, 15);
    expect(LEANING.origin[0]).toBe(10);
    expect(LEANING.origin[1]).toBeCloseTo(6.5, 12);
    expect(LEANING.origin[2]).toBeCloseTo(1.5, 12);
    // The axis planes still ask about the axis times the offset.
    expect(sectionPlaneSpec({ plane: 'XY', offset: 3 })).toEqual(XY_AT_3);
    expect(sectionPlaneSpec({ plane: 'XZ', offset: -2 })).toEqual({
      origin: [0 * -2, -2, 0 * -2],
      normal: [0, 1, 0]
    });
  });

  it('returns the exact leaning section in document space', async () => {
    const exact = await kernel();
    const report = await exact.sectionOutline(solidBar(), LEANING);
    expect(report.refusals).toEqual([]);
    expect(report.regions).toHaveLength(1);
    const region = report.regions[0]!;
    expect(Math.abs(region.area - 120 * Math.SQRT2)).toBeLessThan(1e-9);
    expect(region.boundary).toBe('exact');
    expect(region.loops.map((loop) => loop.kind)).toEqual(['outer']);
    for (const point of region.loops[0]!.points) {
      expect(point[1] + point[2]).toBeCloseTo(8, 9);
    }
  }, 120_000);

  it('draws it in the plane frame: X running left, the slope up the page', async () => {
    // Up is world Z where the plane allows it: v = (0, -1, 1) / sqrt 2,
    // and u = v x n = -X, so the drawing looks at the cut from its front.
    const frame = sectionPlaneFrame(LEANING);
    expect(frame.u[0]).toBeCloseTo(-1, 15);
    expect(frame.u[1]).toBeCloseTo(0, 15);
    expect(frame.u[2]).toBeCloseTo(0, 15);
    expect(frame.v[0]).toBeCloseTo(0, 15);
    expect(frame.v[1]).toBeCloseTo(-Math.SQRT1_2, 15);
    expect(frame.v[2]).toBeCloseTo(Math.SQRT1_2, 15);

    const exact = await kernel();
    const text = await sectionDxfText(exact, solidBar(), LEANING);
    // Measured from the cut point (10, 6.5, 1.5): x from -10 to 10, and
    // the slope from (y 8, z 0) at -1.5 sqrt 2 to (y 2, z 6) at 4.5 sqrt 2.
    const xs = values(text, 10);
    const ys = values(text, 20);
    expect(Math.min(...xs)).toBeCloseTo(-10, 6);
    expect(Math.max(...xs)).toBeCloseTo(10, 6);
    expect(Math.min(...ys)).toBeCloseTo(-1.5 * Math.SQRT2, 6);
    expect(Math.max(...ys)).toBeCloseTo(4.5 * Math.SQRT2, 6);
  }, 120_000);
});

/**
 * A release of the section slider on a large model: the witness meshes are
 * kept for the build, the boundary check can follow the outline, and a
 * newer release stops an older one.
 */
describe('sectionOutline on release', () => {
  /** {@link boredBar} with its bore at `x`: moving it rebuilds the body. */
  function barBoredAt(x: number): ProjectDocument {
    let doc = createProjectDocument('Release', toUserId('user_section'));
    doc = addPrimitiveFeature(doc, {
      name: 'bar',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 6 }
    });
    doc = addPrimitiveFeature(doc, {
      name: 'bore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 2, height: 20 }
    });
    const barId = doc.bodyOrder[0]!;
    const boreId = doc.bodyOrder.at(-1)!;
    doc = transformBody(doc, {
      name: 'Place bore',
      targetBodyId: boreId,
      translation: { x, y: 5, z: -5 }
    }).document;
    return booleanBodies(doc, {
      name: 'Bore',
      operation: 'subtract',
      targetBodyIds: [barId, boreId]
    }).document;
  }

  const at = (z: number) => ({ origin: [0, 0, z], normal: [0, 0, 1] }) as const;

  it('meshes the witness once per build, and again after a rebuild', async () => {
    const exact = await createExactKernelAdapter();
    const tessellate = vi.spyOn(RemusKernel.prototype, 'tessellateSolid');
    try {
      const document = barBoredAt(10);
      await exact.syncDocument(document);
      tessellate.mockClear();
      const first = await exact.sectionOutline(document, at(3));
      expect(tessellate).toHaveBeenCalledTimes(1);
      // Released again, elsewhere and off the body: no new mesh.
      const second = await exact.sectionOutline(document, at(2));
      const missed = await exact.sectionOutline(document, at(40));
      expect(tessellate).toHaveBeenCalledTimes(1);
      expect(second.regions[0]!.area).toBeCloseTo(first.regions[0]!.area, 9);
      expect(missed.refusals.map((refusal) => refusal.reason)).toEqual([
        'plane-misses-body'
      ]);
      // The bore moved: a new body, meshed afresh, and cut where it is now.
      const moved = barBoredAt(6);
      await exact.syncDocument(moved);
      tessellate.mockClear();
      const after = await exact.sectionOutline(moved, at(3));
      expect(tessellate).toHaveBeenCalledTimes(1);
      const hole = after.regions[0]!.loops.find(
        (loop) => loop.kind === 'inner'
      )!;
      const centre =
        hole.points.reduce((sum, point) => sum + point[0], 0) /
        hole.points.length;
      expect(centre).toBeCloseTo(6, 3);
    } finally {
      tessellate.mockRestore();
      exact.dispose();
    }
  }, 180_000);

  it('defers the boundary check and settles it to the immediate verdict', async () => {
    const exact = await kernel();
    const document = barBoredAt(10);
    const immediate = await exact.sectionOutline(document, at(3));
    const distance = vi.spyOn(RemusKernel.prototype, 'pointToSolidDistance');
    let deferred: Awaited<ReturnType<typeof exact.sectionOutline>>;
    try {
      deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      expect(distance).not.toHaveBeenCalled();
    } finally {
      distance.mockRestore();
    }
    expect(deferred.regions[0]).toMatchObject({
      boundary: 'approximate',
      boundaryPending: true
    });
    expect(deferred.regions[0]!.area).toBe(immediate.regions[0]!.area);
    const token = deferred.boundaryCheck!.token;
    expect(await exact.checkSectionBoundary(document, token)).toEqual(
      immediate.regions.map((region) => region.boundary)
    );
    // Settled once: the same token answers nothing the second time.
    expect(await exact.checkSectionBoundary(document, token)).toBeNull();
    // A body with no curved face needs no check at all.
    const box = addPrimitiveFeature(
      createProjectDocument('Plain', toUserId('user_section')),
      {
        name: 'bar',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 6 }
      }
    );
    const plain = await exact.sectionOutline(box, at(3), undefined, {
      deferBoundaryCheck: true
    });
    expect(plain.regions[0]!.boundary).toBe('exact');
    expect(plain.regions[0]!.boundaryPending).toBeUndefined();
    expect(plain.boundaryCheck).toBeUndefined();
  }, 180_000);

  it('never settles a check for a superseded section or a changed model', async () => {
    const exact = await kernel();
    const document = barBoredAt(10);
    const older = await exact.sectionOutline(document, at(3), undefined, {
      deferBoundaryCheck: true
    });
    const newer = await exact.sectionOutline(document, at(2), undefined, {
      deferBoundaryCheck: true
    });
    expect(
      await exact.checkSectionBoundary(document, older.boundaryCheck!.token)
    ).toBeNull();
    // The model changed under the newer one: its solids are gone.
    expect(
      await exact.checkSectionBoundary(
        barBoredAt(6),
        newer.boundaryCheck!.token
      )
    ).toBeNull();
  }, 180_000);

  it('stops between solids once cancelled, and leaves the next release whole', async () => {
    const exact = await kernel();
    const { document } = twoBars();
    const before = await exact.sectionOutline(document, XY_AT_3);
    expect(before.regions).toHaveLength(2);
    // Already withdrawn: nothing is built.
    await expect(
      exact.sectionOutline(document, XY_AT_3, undefined, {
        cancellation: { isCancelled: () => true }
      })
    ).rejects.toSatisfy(
      (error: unknown) => kernelRefusalCategoryOf(error) === 'cancelled'
    );
    // Withdrawn while it runs: the newer release arrives at the first
    // yield, and the second solid is never cut.
    let cancelled = false;
    const section = vi.spyOn(RemusKernel.prototype, 'section');
    try {
      await expect(
        exact.sectionOutline(document, XY_AT_3, undefined, {
          cancellation: { isCancelled: () => cancelled },
          yieldControl: () => {
            if (section.mock.calls.length > 0) cancelled = true;
          }
        })
      ).rejects.toSatisfy(
        (error: unknown) => kernelRefusalCategoryOf(error) === 'cancelled'
      );
      expect(section).toHaveBeenCalledTimes(1);
    } finally {
      section.mockRestore();
    }
    const after = await exact.sectionOutline(document, XY_AT_3);
    expect(after.regions.map((region) => region.area)).toEqual(
      before.regions.map((region) => region.area)
    );
  }, 180_000);

  /** A referenced import of a 10-cube's STEP text, which `resolve` serves. */
  async function referencedCube(): Promise<{
    ref: ImportedSourceReference;
    bytes: Uint8Array;
  }> {
    const exact = await kernel();
    const cube = addPrimitiveFeature(
      createProjectDocument('Cube', toUserId('user_section')),
      {
        name: 'cube',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const bytes = new TextEncoder().encode(
      await exact.exportStep(cube, cube.bodyOrder)
    );
    return {
      bytes,
      ref: {
        marker: 'openzcad-source-ref',
        version: 1,
        hashAlgorithm: 'sha256',
        checksumSha256: createHash('sha256').update(bytes).digest('hex'),
        logicalBytes: bytes.byteLength
      }
    };
  }

  /** `cylinders` upright r = 2 cylinders in a row, then (optionally) an import. */
  function withCylinders(
    doc: ProjectDocument,
    xs: readonly number[]
  ): ProjectDocument {
    for (const x of xs) {
      doc = addPrimitiveFeature(doc, {
        name: `pin ${x}`,
        primitiveKind: 'cylinder',
        dimensions: { radius: 2, height: 10 }
      });
      doc = transformBody(doc, {
        name: `Place pin ${x}`,
        targetBodyId: doc.bodyOrder.at(-1)!,
        translation: { x, y: 0, z: 0 }
      }).document;
    }
    return doc;
  }

  function importing(
    doc: ProjectDocument,
    ref: ImportedSourceReference
  ): ProjectDocument {
    return importStepBody(doc, {
      name: 'Imported',
      artifactId: 'artifact_release_cube',
      sourceName: 'cube.step',
      stepSourceRef: ref
    }).document;
  }

  /** Rejects when `promise` has not settled within `ms`. */
  function within<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`still blocked after ${ms} ms`)),
          ms
        );
      })
    ]).finally(() => clearTimeout(timer));
  }

  const cancelled = (error: unknown) =>
    kernelRefusalCategoryOf(error) === 'cancelled';

  it('stops a withdrawn section at a stalled source read, and the queued sync runs', async () => {
    const { ref, bytes } = await referencedCube();
    const document = withCylinders(
      importing(createProjectDocument('Stall', toUserId('user_section')), ref),
      [30]
    );
    let stalling = true;
    let release: (() => void) | undefined;
    let reads = 0;
    const exact = await createExactKernelAdapter({
      resolveSourceBytes: async () => {
        reads += 1;
        if (stalling) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return bytes;
      }
    });
    try {
      let withdrawn = false;
      const section = exact.sectionOutline(document, at(3), undefined, {
        cancellation: { isCancelled: () => withdrawn }
      });
      await vi.waitFor(() => expect(reads).toBe(1));
      // Withdrawn while its source read is stalled; an edit queues behind.
      withdrawn = true;
      stalling = false;
      const synced = exact.syncDocument(document);
      await expect(within(section, 10_000)).rejects.toSatisfy(cancelled);
      const derived = await within(synced, 60_000);
      expect(Object.keys(derived.bodyRepresentations)).toHaveLength(2);
      // The history is whole: the same cut as an adapter that never stalled.
      const after = await exact.sectionOutline(document, at(3));
      const fresh = await createExactKernelAdapter({
        resolveSourceBytes: async () => bytes
      });
      try {
        const expected = await fresh.sectionOutline(document, at(3));
        expect(after.regions.map((region) => region.area)).toEqual(
          expected.regions.map((region) => region.area)
        );
        expect(after.regions).toHaveLength(2);
      } finally {
        fresh.dispose();
      }
    } finally {
      release?.();
      exact.dispose();
    }
  }, 180_000);

  it('stops a withdrawn section between features of its replay', async () => {
    const exact = await createExactKernelAdapter();
    try {
      const { document } = twoBars();
      let withdrawn = false;
      let turns = 0;
      // The cut itself: never reached when the replay before it stops.
      const section = vi.spyOn(
        exact as unknown as { sectionBuild: () => unknown },
        'sectionBuild'
      );
      try {
        // Nothing is cached yet: the whole history replays first.
        await expect(
          exact.sectionOutline(document, XY_AT_3, undefined, {
            cancellation: { isCancelled: () => withdrawn },
            yieldControl: () => {
              turns += 1;
              withdrawn = true;
            }
          })
        ).rejects.toSatisfy(cancelled);
        expect(turns).toBeGreaterThan(0);
        expect(section).not.toHaveBeenCalled();
      } finally {
        section.mockRestore();
      }
      const derived = await exact.syncDocument(document);
      expect(Object.keys(derived.bodyRepresentations)).toHaveLength(2);
      const after = await exact.sectionOutline(document, XY_AT_3);
      const expected = await (await kernel()).sectionOutline(document, XY_AT_3);
      expect(after.regions.map((region) => region.area)).toEqual(
        expected.regions.map((region) => region.area)
      );
    } finally {
      exact.dispose();
    }
  }, 180_000);

  /** The verdicts a deferred section settles to, as the app reads them. */
  async function settledBoundaries(
    exact: ExactKernelAdapter,
    document: ProjectDocument,
    plane: ReturnType<typeof at>
  ): Promise<ReadonlyArray<'exact' | 'approximate'> | null> {
    const deferred = await exact.sectionOutline(document, plane, undefined, {
      deferBoundaryCheck: true
    });
    if (!deferred.boundaryCheck) {
      return deferred.regions.map((region) => region.boundary);
    }
    return exact.checkSectionBoundary(document, deferred.boundaryCheck.token);
  }

  it('settles to the immediate verdict past a source that is not available yet', async () => {
    const { ref } = await referencedCube();
    const exact = await createExactKernelAdapter({
      resolveSourceBytes: async () => {
        throw new Error('The source could not be fetched.');
      }
    });
    try {
      // A cylinder the import does not touch, after it and before it.
      for (const document of [
        withCylinders(
          importing(
            createProjectDocument('After', toUserId('user_section')),
            ref
          ),
          [30]
        ),
        withCylinders(
          importing(
            withCylinders(
              createProjectDocument('Around', toUserId('user_section')),
              [30]
            ),
            ref
          ),
          [40]
        )
      ]) {
        await exact.syncDocument(document);
        const immediate = await exact.sectionOutline(document, at(3));
        expect(immediate.regions.length).toBeGreaterThan(0);
        expect(immediate.regions.map((region) => region.boundary)).toEqual(
          immediate.regions.map(() => 'exact')
        );
        expect(await settledBoundaries(exact, document, at(3))).toEqual(
          immediate.regions.map((region) => region.boundary)
        );
      }
    } finally {
      exact.dispose();
    }
  }, 180_000);

  /** The adapter's private kernel-lifetime state, for the recycle cases. */
  const lifetime = (exact: ExactKernelAdapter) =>
    exact as unknown as {
      historyReplayWork: number;
      historyArenaWear: 'fresh' | 'worn' | 'exhausted';
    };

  /** An adapter whose import source never arrives. */
  const withoutSources = () =>
    createExactKernelAdapter({
      resolveSourceBytes: async () => {
        throw new Error('The source could not be fetched.');
      }
    });

  /** Checkpointed cylinders at `xs`, then an import every build replays. */
  const pinsBeforeImport = (
    xs: readonly number[],
    ref: ImportedSourceReference
  ) =>
    importing(
      withCylinders(
        createProjectDocument('Budget', toUserId('user_section')),
        xs
      ),
      ref
    );

  it('settles to the immediate verdict when its build spends the replay budget', async () => {
    const { ref } = await referencedCube();
    const exact = await withoutSources();
    try {
      const document = pinsBeforeImport([30], ref);
      await exact.syncDocument(document);
      const immediate = await exact.sectionOutline(document, at(3));
      expect(immediate.regions.map((region) => region.boundary)).toEqual([
        'exact'
      ]);
      // One replay short of the budget: the outline's own replay of the
      // import spends it, so the check's build recycles the kernel.
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK - 1;
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      expect(lifetime(exact).historyReplayWork).toBeGreaterThanOrEqual(
        MAX_HISTORY_REPLAY_WORK
      );
      expect(
        await exact.checkSectionBoundary(
          document,
          deferred.boundaryCheck!.token
        )
      ).toEqual(immediate.regions.map((region) => region.boundary));
      // The check's build did start a fresh kernel.
      expect(lifetime(exact).historyReplayWork).toBeLessThan(
        MAX_HISTORY_REPLAY_WORK
      );
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('settles to the immediate verdict when another job spends the budget first', async () => {
    const { ref } = await referencedCube();
    const exact = await withoutSources();
    try {
      const document = pinsBeforeImport([30], ref);
      await exact.syncDocument(document);
      const immediate = await exact.sectionOutline(document, at(3));
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK - 2;
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      // Not spent by the outline: a sync of the same model, between the
      // outline and its check, spends it.
      expect(lifetime(exact).historyReplayWork).toBe(
        MAX_HISTORY_REPLAY_WORK - 1
      );
      await exact.syncDocument(document);
      expect(lifetime(exact).historyReplayWork).toBeGreaterThanOrEqual(
        MAX_HISTORY_REPLAY_WORK
      );
      expect(
        await exact.checkSectionBoundary(
          document,
          deferred.boundaryCheck!.token
        )
      ).toEqual(immediate.regions.map((region) => region.boundary));
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('stops a withdrawn check between the probes a recycle measures', async () => {
    const { ref } = await referencedCube();
    const exact = await withoutSources();
    try {
      const document = pinsBeforeImport([30, 40], ref);
      await exact.syncDocument(document);
      const immediate = await exact.sectionOutline(document, at(3));
      expect(immediate.regions.map((region) => region.boundary)).toEqual([
        'exact',
        'exact'
      ]);
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK - 1;
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      const token = deferred.boundaryCheck!.token;
      let withdrawn = false;
      const distance = vi.spyOn(RemusKernel.prototype, 'pointToSolidDistance');
      try {
        await expect(
          exact.checkSectionBoundary(document, token, {
            cancellation: { isCancelled: () => withdrawn },
            yieldControl: () => {
              if (distance.mock.calls.length > 0) withdrawn = true;
            }
          })
        ).rejects.toSatisfy(cancelled);
        expect(distance).toHaveBeenCalledTimes(1);
        // Stopped before the recycle: the kernel and the check are kept.
        expect(lifetime(exact).historyReplayWork).toBeGreaterThanOrEqual(
          MAX_HISTORY_REPLAY_WORK
        );
        expect(await exact.checkSectionBoundary(document, token)).toEqual(
          immediate.regions.map((region) => region.boundary)
        );
        // The probe measured before the withdrawal is not measured again.
        expect(distance).toHaveBeenCalledTimes(2);
      } finally {
        distance.mockRestore();
      }
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('measures nothing for an edit that recycles the kernel under a pending check', async () => {
    const { ref } = await referencedCube();
    const exact = await withoutSources();
    try {
      const document = pinsBeforeImport([30], ref);
      await exact.syncDocument(document);
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK;
      const edited = withCylinders(document, [50]);
      const distance = vi.spyOn(RemusKernel.prototype, 'pointToSolidDistance');
      try {
        await exact.syncDocument(edited);
        expect(distance).not.toHaveBeenCalled();
      } finally {
        distance.mockRestore();
      }
      expect(
        await exact.checkSectionBoundary(
          document,
          deferred.boundaryCheck!.token
        )
      ).toBeNull();
    } finally {
      exact.dispose();
    }
  }, 180_000);

  /**
   * A pin at the origin, then the imported cube, subtracted from the pin:
   * the cube takes the pin's (+x, +y) quarter once its source arrives.
   */
  const pinCutByImport = (ref: ImportedSourceReference) => {
    const pinned = withCylinders(
      createProjectDocument('Arrival', toUserId('user_section')),
      [0]
    );
    const withImport = importing(pinned, ref);
    return booleanBodies(withImport, {
      name: 'Cut pin',
      operation: 'subtract',
      targetBodyIds: [pinned.bodyOrder.at(-1)!, withImport.bodyOrder.at(-1)!]
    }).document;
  };

  /** An adapter whose import source arrives only once `source.bytes` is set. */
  const withLateSource = async () => {
    const source: { bytes: Uint8Array | null } = { bytes: null };
    const exact = await createExactKernelAdapter({
      resolveSourceBytes: async () => {
        if (!source.bytes) throw new Error('The source could not be fetched.');
        return source.bytes;
      }
    });
    return { exact, source };
  };

  it('settles nothing for a cut whose build lacked a source that has since arrived', async () => {
    const { ref, bytes } = await referencedCube();
    const { exact, source } = await withLateSource();
    try {
      const document = pinCutByImport(ref);
      await exact.syncDocument(document);
      // The outline cuts the whole pin (the cube is still to come) and
      // spends the budget, so the check's build recycles the kernel.
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK - 1;
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      expect(deferred.boundaryCheck).toBeDefined();
      expect(deferred.regions[0]!.area).toBeCloseTo(Math.PI * 4, 1);
      expect(lifetime(exact).historyReplayWork).toBeGreaterThanOrEqual(
        MAX_HISTORY_REPLAY_WORK
      );
      // The source arrives: the same model now builds the cut pin.
      source.bytes = bytes;
      const distance = vi.spyOn(RemusKernel.prototype, 'pointToSolidDistance');
      try {
        expect(
          await exact.checkSectionBoundary(
            document,
            deferred.boundaryCheck!.token
          )
        ).toBeNull();
        // The stale cut is not measured on its way out either.
        expect(distance).not.toHaveBeenCalled();
      } finally {
        distance.mockRestore();
      }
      // The model as it builds now no longer holds the whole pin.
      const current = await exact.sectionOutline(document, at(3));
      expect(
        current.regions.filter(
          (region) => Math.abs(region.area - Math.PI * 4) < 0.1
        )
      ).toEqual([]);
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('settles nothing for a cut whose build had a source that has since gone', async () => {
    const { ref, bytes } = await referencedCube();
    const { exact, source } = await withLateSource();
    try {
      source.bytes = bytes;
      const document = pinsBeforeImport([30], ref);
      await exact.syncDocument(document);
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      // Both the pin and the cube are cut, from checkpointed solids left to
      // the check.
      expect(deferred.regions).toHaveLength(2);
      expect(deferred.boundaryCheck).toBeDefined();
      // The check's build recycles the kernel.
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK;
      // Evicted: the next build's prefetch must read the source again.
      (
        exact as unknown as { importedSteps: { clear(): void } }
      ).importedSteps.clear();
      source.bytes = null;
      expect(
        await exact.checkSectionBoundary(
          document,
          deferred.boundaryCheck!.token
        )
      ).toBeNull();
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('lets go of a settled check when it is disposed', async () => {
    const { ref, bytes } = await referencedCube();
    const { exact, source } = await withLateSource();
    const slot = () =>
      (exact as unknown as { pendingSectionBoundary: unknown })
        .pendingSectionBoundary;
    try {
      source.bytes = bytes;
      const document = pinsBeforeImport([30], ref);
      await exact.syncDocument(document);
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      expect(deferred.boundaryCheck).toBeDefined();
      // A sync of the same model recycles the kernel and settles the slot.
      lifetime(exact).historyReplayWork = MAX_HISTORY_REPLAY_WORK;
      await exact.syncDocument(document);
      expect(lifetime(exact).historyReplayWork).toBeLessThan(
        MAX_HISTORY_REPLAY_WORK
      );
      expect(slot()).not.toBeNull();
    } finally {
      exact.dispose();
    }
    expect(slot()).toBeNull();
  }, 180_000);

  it('settles to the immediate verdict when its job wears the arena out', async () => {
    const exact = await createExactKernelAdapter();
    const native = RemusKernel.prototype.checkpointMemoryStats;
    let worn = false;
    const stats = vi
      .spyOn(RemusKernel.prototype, 'checkpointMemoryStats')
      .mockImplementation(function (this: RemusKernel) {
        const real = JSON.parse(native.call(this)) as Record<string, number>;
        // Past the recycle threshold from the moment the cut starts: the
        // read when the job retires its scratch finds the arena exhausted.
        return JSON.stringify(
          worn
            ? {
                ...real,
                allocatedSlots: HISTORY_ARENA_RECYCLE_RETIRED_SLOTS + 1,
                retiredSlots: HISTORY_ARENA_RECYCLE_RETIRED_SLOTS
              }
            : real
        );
      });
    try {
      const document = withCylinders(
        createProjectDocument('Worn', toUserId('user_section')),
        [0, 10]
      );
      await exact.syncDocument(document);
      const immediate = await exact.sectionOutline(document, at(3));
      expect(lifetime(exact).historyArenaWear).toBe('fresh');
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true,
        yieldControl: () => {
          worn = true;
        }
      });
      expect(lifetime(exact).historyArenaWear).toBe('exhausted');
      worn = false;
      expect(
        await exact.checkSectionBoundary(
          document,
          deferred.boundaryCheck!.token
        )
      ).toEqual(immediate.regions.map((region) => region.boundary));
      expect(lifetime(exact).historyArenaWear).toBe('fresh');
    } finally {
      stats.mockRestore();
      exact.dispose();
    }
  }, 180_000);

  it('gives a turn between probes, and a withdrawn check stops there', async () => {
    const exact = await createExactKernelAdapter();
    try {
      const document = withCylinders(
        createProjectDocument('Pins', toUserId('user_section')),
        [0, 10, 20, 30]
      );
      await exact.syncDocument(document);
      const immediate = await exact.sectionOutline(document, at(3));
      const deferred = await exact.sectionOutline(document, at(3), undefined, {
        deferBoundaryCheck: true
      });
      const token = deferred.boundaryCheck!.token;
      let withdrawn = false;
      const distance = vi.spyOn(RemusKernel.prototype, 'pointToSolidDistance');
      try {
        await expect(
          exact.checkSectionBoundary(document, token, {
            cancellation: { isCancelled: () => withdrawn },
            yieldControl: () => {
              // The message that withdraws it is read during the first turn
              // after a probe.
              if (distance.mock.calls.length > 0) withdrawn = true;
            }
          })
        ).rejects.toSatisfy(cancelled);
        expect(distance).toHaveBeenCalledTimes(1);
      } finally {
        distance.mockRestore();
      }
      // Stopped, not settled: asked again, it reaches the immediate verdict.
      expect(await exact.checkSectionBoundary(document, token)).toEqual(
        immediate.regions.map((region) => region.boundary)
      );
    } finally {
      exact.dispose();
    }
  }, 180_000);

  it('releases the witness meshes of replaced solids when the model rebuilds', async () => {
    const exact = await createExactKernelAdapter();
    const witnesses = () =>
      (
        exact as unknown as {
          sectionWitnessMeshes: { size: number } | null;
        }
      ).sectionWitnessMeshes?.size ?? 0;
    try {
      const document = barBoredAt(10);
      await exact.syncDocument(document);
      const { regions } = await exact.sectionOutline(document, at(3));
      expect(witnesses()).toBe(1);
      // An unchanged rebuild keeps it; Section off, the bar moves in the
      // same project: no section is asked for again, and the old bar's
      // mesh is let go.
      await exact.syncDocument(document);
      expect(witnesses()).toBe(1);
      const moved = transformBody(document, {
        name: 'Shift bar',
        targetBodyId: toBodyId(regions[0]!.bodyId),
        translation: { x: 1, y: 0, z: 0 }
      }).document;
      expect(moved.projectId).toBe(document.projectId);
      await exact.syncDocument(moved);
      expect(witnesses()).toBe(0);
    } finally {
      exact.dispose();
    }
  }, 180_000);
});
