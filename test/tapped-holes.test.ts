import { beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  assertDocumentContentSchema,
  createProjectDocument,
  extrudeSketch,
  featureReadsPrintClearance,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  patternBody,
  setPrintClearance,
  threadBody,
  updateFeature,
  type HoleInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureData,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';

/**
 * M01 tapped holes (schema v66): a hole sized as a standard tap drill is
 * tapped with its standard's thread by the M15 thread generator, and reads
 * the L09 document print clearance where it sets none. Each tapped hole is
 * checked against an M15 Thread cut into the same tap-drill bore: the same
 * thread data, so the same solid, to the volume.
 */

const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

function plate(units: UnitSystem, size: number, depth: number) {
  return addPrimitiveFeature(
    createProjectDocument('Plate', toUserId('user_m01'), units),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: size, height: size, depth }
    }
  );
}

function topFace(derived: DerivedState, bodyId: BodyId) {
  const body = derived.bodyRepresentations[bodyId]!;
  return body.topology!.faces.find(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.z ?? 0) > 0.999 &&
      Math.abs(
        (face.geometry.centroid ?? face.geometry.center).z - body.bbox.max.z
      ) < 1e-6
  )!;
}

/** Everything the build said but its print advice. */
function failures(derived: DerivedState): string {
  const advice = (derived.featureWarnings ?? [])
    .filter((warning) => warning.kind === 'advisory')
    .map((warning) => warning.message);
  return [
    ...derived.warnings.filter(
      (warning) => !advice.some((message) => warning.includes(message))
    ),
    ...(derived.featureWarnings ?? [])
      .filter((warning) => warning.kind !== 'advisory')
      .map((warning) => warning.message)
  ].join('\n');
}

const M6_TAP: HoleInput['standard'] = {
  system: 'iso',
  size: 'M6',
  kind: 'tap-drill'
};

describe('M01 tapped holes: document contract', () => {
  const input = (document: ProjectDocument): HoleInput => ({
    name: 'Hole',
    targetBodyId: last(document),
    faceHash: 1,
    style: 'simple',
    diameter: 5,
    depthMode: 'through',
    position: { u: 0, v: 0 },
    standard: M6_TAP,
    tapped: {}
  });

  it('stores the tapping at schema v66, and reads the print clearance', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(66);
    const document = plate('mm', 40, 10);
    const holed = holeBody(document, input(document)).document;
    const data = listFeaturesInOrder(holed).at(-1)!.data;
    expect(data).toMatchObject({ tapped: {} });
    expect(() => assertDocumentContentSchema(holed)).not.toThrow();
    // Like a Thread: without its own clearance it builds from the document's.
    expect(featureReadsPrintClearance(data)).toBe(true);
    expect(
      featureReadsPrintClearance({
        ...data,
        tapped: { clearance: 0 }
      } as FeatureData)
    ).toBe(false);
  });

  it.each([
    ['no standard', { standard: undefined }],
    [
      'a clearance hole',
      { standard: { system: 'iso', size: 'M6', kind: 'clearance' } }
    ],
    ['a hand that is neither', { tapped: { hand: 'up' } }]
  ] as const)('refuses tapping %s', (_label, patch) => {
    const document = plate('mm', 40, 10);
    expect(() =>
      holeBody(document, {
        ...input(document),
        ...(patch as Partial<HoleInput>)
      })
    ).toThrow(/tap drill can be tapped|right- or left-handed/);
  });

  it('refuses a tapped hole on a document that declares schema v65', () => {
    const document = plate('mm', 40, 10);
    const old = {
      ...document,
      schemaVersion: 65
    } as unknown as ProjectDocument;
    expect(() => holeBody(old, input(document))).toThrow(
      /Tapped holes require project schema v66/
    );
  });
});

describe('M01 tapped holes: exact build', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  /** A tap-drill hole in `document`'s plate, tapped or not. */
  async function tapDrill(
    document: ProjectDocument,
    extra: Partial<HoleInput>
  ): Promise<ProjectDocument> {
    const derived = await adapter.syncDocument(document);
    const face = topFace(derived, last(document));
    return holeBody(document, {
      name: 'Hole',
      targetBodyId: last(document),
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      diameter: 5,
      depthMode: 'through',
      position: { u: 0, v: 0 },
      positionAnchor: 'centroid',
      standard: M6_TAP,
      ...extra
    }).document;
  }

  /** The untapped hole with an M15 Thread cut into its bore. */
  async function threaded(
    document: ProjectDocument,
    thread: Partial<Extract<FeatureData, { featureKind: 'thread' }>> = {}
  ): Promise<ProjectDocument> {
    const derived = await adapter.syncDocument(document);
    const bore = derived.bodyRepresentations[
      last(document)
    ]!.topology!.faces.filter(
      (face) => face.geometry?.surfaceType === 'cylinder'
    ).sort((a, b) => (a.geometry!.radius ?? 0) - (b.geometry!.radius ?? 0))[0]!;
    return threadBody(document, {
      name: 'Thread',
      targetBodyId: last(document),
      faceHash: bore.hash,
      ...(bore.reference ? { faceReference: bore.reference } : {}),
      profile: 'iso-metric',
      majorDiameter: 6,
      pitch: 1,
      ...thread
    }).document;
  }

  async function volume(document: ProjectDocument): Promise<number> {
    const derived = await adapter.syncDocument(document);
    expect(failures(derived)).toBe('');
    return derived.bodyRepresentations[last(document)]!.volume;
  }

  it('cuts the M6 thread into a through tap drill, as a Thread on that bore does', async () => {
    const base = plate('mm', 40, 10);
    const tapped = await tapDrill(base, { tapped: {} });
    const derived = await adapter.syncDocument(tapped);
    expect(failures(derived)).toBe('');
    // Print advice, said once, as a Thread says it.
    expect(
      (derived.featureWarnings ?? []).filter(
        (warning) => warning.kind === 'advisory'
      ).length
    ).toBeGreaterThan(0);
    const reference = await volume(await threaded(await tapDrill(base, {})));
    const plain = await volume(await tapDrill(base, {}));
    const cut = derived.bodyRepresentations[last(tapped)]!.volume;
    expect(cut).toBeCloseTo(reference, 6);
    // The thread takes material beyond the Ø5 bore.
    expect(cut).toBeLessThan(plain - 1);
  }, 180_000);

  it('stops a blind thread short from the entry end', async () => {
    const base = plate('mm', 40, 10);
    const tapped = await tapDrill(base, {
      depthMode: 'blind',
      depth: 8,
      tapped: { length: 5 }
    });
    const derived = await adapter.syncDocument(tapped);
    expect(failures(derived)).toBe('');
    const body = derived.bodyRepresentations[last(tapped)]!;
    // The thread's faces lie between the entry (z = 10) and 5 below it; the
    // plain bore runs on to the floor at z = 2.
    const threadFaces = body.topology!.faces.filter(
      (face) =>
        face.geometry &&
        face.geometry.surfaceType !== 'plane' &&
        face.geometry.surfaceType !== 'cylinder'
    );
    expect(threadFaces.length).toBeGreaterThan(0);
    for (const face of threadFaces) {
      expect(face.geometry!.center.z).toBeGreaterThan(5 - 1e-6);
    }
    expect(
      body.topology!.faces.some(
        (face) =>
          face.geometry?.surfaceType === 'cylinder' &&
          Math.abs((face.geometry.radius ?? 0) - 2.5) < 1e-6
      )
    ).toBe(true);
    const reference = await volume(
      await threaded(await tapDrill(base, { depthMode: 'blind', depth: 8 }), {
        length: 5
      })
    );
    expect(body.volume).toBeCloseTo(reference, 6);
  }, 180_000);

  it('reads the document print clearance, as a Thread with the Document fit does', async () => {
    const base = setPrintClearance(plate('mm', 40, 10), { value: 0.1 });
    const tapped = await tapDrill(base, { tapped: {} });
    const withGap = await volume(tapped);
    const reference = await volume(await threaded(await tapDrill(base, {})));
    expect(withGap).toBeCloseTo(reference, 6);
    // Its own clearance wins: 0 is the thread without the document's gap.
    const exact = await volume(
      await tapDrill(base, { tapped: { clearance: 0 } })
    );
    expect(exact).toBeGreaterThan(withGap + 1e-3);
  }, 180_000);

  it('taps 1/4-20 UNC in an inch document, as a Thread of that size', async () => {
    const base = plate('inch', 2, 0.5);
    const tap = async (extra: Partial<HoleInput>) => {
      const derived = await adapter.syncDocument(base);
      const face = topFace(derived, last(base));
      return holeBody(base, {
        name: 'Hole',
        targetBodyId: last(base),
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        style: 'simple',
        diameter: 0.201,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid',
        standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' },
        ...extra
      }).document;
    };
    const tapped = await volume(await tap({ tapped: {} }));
    const reference = await volume(
      await threaded(await tap({}), { majorDiameter: 0.25, pitch: 0.05 })
    );
    expect(tapped).toBeCloseTo(reference, 9);
  }, 180_000);

  it('taps every bore on sketch points', async () => {
    const base = plate('mm', 40, 10);
    const sketched = addSketchFeature(base, {
      name: 'Points',
      planeRef: { type: 'canonical', plane: 'XY', offset: 10 },
      objects: [
        { objectKind: 'point', x: 10, y: 10 },
        { objectKind: 'point', x: 30, y: 30 }
      ]
    });
    const pointIds = findSketch(
      sketched.document,
      sketched.sketchId
    )!.objectIds.map(String);
    const both = await volume(
      await tapDrill(sketched.document, {
        points: { sketchId: sketched.sketchId, pointIds },
        tapped: {}
      })
    );
    const one = await volume(
      await tapDrill(sketched.document, {
        points: { sketchId: sketched.sketchId, pointIds: [pointIds[0]!] },
        tapped: {}
      })
    );
    // Two identical tapped bores take twice what one takes.
    expect(40 * 40 * 10 - both).toBeCloseTo(2 * (40 * 40 * 10 - one), 6);
  }, 180_000);

  it('taps the copies a feature pattern makes of a tapped hole (review)', async () => {
    const base = plate('mm', 40, 10);
    const tapped = await tapDrill(base, { tapped: {} });
    const one = 40 * 40 * 10 - (await volume(tapped));
    const holeId = listFeaturesInOrder(tapped).at(-1)!.featureId;
    const row = patternBody(tapped, {
      name: 'Row',
      targetBodyId: last(tapped),
      patternKind: 'linear',
      count: 3,
      axis: 'x',
      spacing: 8,
      sourceFeatureIds: [holeId]
    }).document;
    const derived = await adapter.syncDocument(row);
    expect(failures(derived)).toBe('');
    // Three threaded holes, not one threaded and two plain Ø5 bores. A
    // helical surface's volume is measured on its tessellation, which each
    // copy's phase samples a little differently (0.03% here); a plain copy
    // would take about 35 mm³ less.
    const removed =
      40 * 40 * 10 - derived.bodyRepresentations[last(row)]!.volume;
    expect(Math.abs(removed - 3 * one)).toBeLessThan(0.5);
    const plainBore = Math.PI * 2.5 ** 2 * 10;
    expect(removed - (one + 2 * plainBore)).toBeGreaterThan(50);
  }, 180_000);

  /** A 10 mm plate, 6 mm thick past x = 24 (a pocket from underneath). */
  function steppedPlate(): ProjectDocument {
    const pocket = addSketchFeature(plate('mm', 40, 10), {
      name: 'Pocket',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'rectangle',
          width: 16,
          height: 44,
          centerX: 32,
          centerY: 20
        }
      ]
    });
    return extrudeSketch(pocket.document, {
      name: 'Pocket',
      sketchId: pocket.sketchId,
      distance: 4,
      operation: 'cut',
      targetBodyId: last(pocket.document)
    }).document;
  }

  // #2124: a copy whose thread fails is named as its chip reads, with the
  // point its bore copies, never by an internal id.
  it('refuses a point pattern copy that cannot be tapped by its chip name', async () => {
    const stepped = steppedPlate();
    const sketched = addSketchFeature(stepped, {
      name: 'Points',
      planeRef: { type: 'canonical', plane: 'XY', offset: 10 },
      objects: [
        { objectKind: 'point', x: 10, y: 20 },
        { objectKind: 'point', x: 30, y: 20 }
      ]
    });
    const ids = findSketch(sketched.document, sketched.sketchId)!.objectIds.map(
      String
    );
    const tapped = await tapDrill(sketched.document, {
      points: { sketchId: sketched.sketchId, pointIds: [ids[0]!] },
      tapped: { length: 9 }
    });
    expect(failures(await adapter.syncDocument(tapped))).toBe('');
    const holeId = listFeaturesInOrder(tapped).at(-1)!.featureId;
    const onPoints = patternBody(tapped, {
      name: 'On points',
      targetBodyId: last(tapped),
      patternKind: 'points',
      count: 2,
      axis: 'x',
      points: {
        sketchId: sketched.sketchId,
        pointIds: ids,
        referencePointId: ids[0]!
      },
      sourceFeatureIds: [holeId]
    }).document;
    const text = failures(await adapter.syncDocument(onPoints));
    expect(text).toContain(
      'At copy at Point 1 of Hole (point (10, 20) mm in Points): '
    );
    expect(text).toMatch(/runs past an end/);
    for (const id of ids) expect(text).not.toContain(id);
  }, 180_000);

  it("keeps a positioned hole copy's tap refusal as it was (review)", async () => {
    const tapped = await tapDrill(steppedPlate(), { tapped: { length: 9 } });
    expect(failures(await adapter.syncDocument(tapped))).toBe('');
    const row = patternBody(tapped, {
      name: 'Row',
      targetBodyId: last(tapped),
      patternKind: 'linear',
      count: 2,
      axis: 'x',
      spacing: 10,
      sourceFeatureIds: [listFeaturesInOrder(tapped).at(-1)!.featureId]
    }).document;
    const text = failures(await adapter.syncDocument(row));
    expect(text).toMatch(/runs past an end/);
    expect(text).not.toMatch(/At copy/);
  }, 180_000);

  it('refuses a thread longer than its bore, by the thread generator', async () => {
    const tapped = await tapDrill(plate('mm', 40, 10), {
      depthMode: 'blind',
      depth: 6,
      tapped: { length: 9 }
    });
    expect(failures(await adapter.syncDocument(tapped))).toMatch(
      /runs past an end/
    );
  }, 180_000);

  /**
   * U01 (M01 close-out): the Hole tool's untouched thread arrow reads the
   * whole bore. These pin what Done commits for it: the untouched thread
   * cuts exactly what a thread stored at the bore's length cuts, which for
   * a through bore is the plate, and under a countersink is the bore below
   * its cone (`holeBoreStart` in the in-place tool). A modeled thread under
   * a counterbore is refused by the kernel at any length on the pinned
   * Remus (the thread cut leaves the counterbore floor's inner wire with
   * the wrong winding), so it has no committed length to pin here yet.
   */
  it.each([
    [
      'an M8 tapped through a 20 mm plate threads 20 mm',
      { depthMode: 'through' },
      20
    ],
    [
      'an M8 through a 20 mm plate under a 90° Ø12.8 countersink threads the 17 mm below it',
      {
        depthMode: 'through',
        style: 'countersink',
        countersinkDiameter: 12.8,
        countersinkAngleDeg: 90
      },
      17
    ],
    [
      'a blind M8 under a 90° Ø12.8 countersink threads the 9 mm below it',
      {
        depthMode: 'blind',
        depth: 12,
        style: 'countersink',
        countersinkDiameter: 12.8,
        countersinkAngleDeg: 90
      },
      9
    ]
  ] as const)(
    'untouched, %s (U01)',
    async (_label, shape, whole) => {
      const base = plate('mm', 40, 20);
      const hole = (tapped: HoleInput['tapped']) =>
        tapDrill(base, {
          ...(shape as Partial<HoleInput>),
          diameter: 6.8,
          standard: { system: 'iso', size: 'M8', kind: 'tap-drill' },
          tapped
        });
      const untouched = await volume(await hole({}));
      expect(untouched).toBeCloseTo(
        await volume(await hole({ length: whole })),
        6
      );
      // Not the inactive 10 mm a blind depth would have read.
      expect(
        Math.abs(untouched - (await volume(await hole({ length: whole - 3 }))))
      ).toBeGreaterThan(1);
    },
    300_000
  );

  it('an untouched tapped through-hole follows its plate when the plate is resized (U01)', async () => {
    const base = plate('mm', 40, 20);
    const m8 = {
      diameter: 6.8,
      standard: { system: 'iso', size: 'M8', kind: 'tap-drill' }
    } as const;
    const holed = await tapDrill(base, { ...m8, tapped: {} });
    const plateId = listFeaturesInOrder(holed).find(
      (feature) => feature.data.featureKind === 'primitive'
    )!.featureId;
    // The plate thickened to 30 mm: the stored hole has no length, so it
    // threads the new whole bore, as one drilled on the 30 mm plate does.
    const thicker = updateFeature(holed, {
      featureId: plateId,
      data: {
        featureKind: 'primitive',
        dimensions: { width: 40, height: 40, depth: 30 }
      }
    });
    const resized = await volume(thicker);
    const reference = await volume(
      await tapDrill(plate('mm', 40, 30), { ...m8, tapped: { length: 30 } })
    );
    expect(resized).toBeCloseTo(reference, 6);
  }, 300_000);
});
