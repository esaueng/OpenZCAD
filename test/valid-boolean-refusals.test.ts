import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  importStepBody,
  transformBody
} from '@openzcad/document-core';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureWarning,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  BOOLEAN_COINCIDENT_FACES,
  BOOLEAN_FREEFORM_FACE_CROSSED,
  plainRefusalSentence
} from '../apps/web/src/lib/refusalLanguage';
import {
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from '../packages/kernel-adapter/src/boolean-result-validation';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

/**
 * Issues #2333, #2075, #2161 and #2175 through the document: exact Subtracts
 * of valid geometry that were refused with no cause, or with one that was
 * not theirs.
 *
 * Each must build the correct body or refuse with a typed cause and a
 * sentence that names it. Remus 2026.1.173 could not build the four as
 * filed, so each case that still refuses pins its typed refusal and the
 * sentence a person reads; the kernel-level twin
 * (`packages/kernel-adapter/src/valid-boolean-refusals.test.ts`) carries the
 * body each should build and fails the moment a kernel update builds one.
 * The controls and the neighbours that do build are held to closed-form
 * volume, bounds, a closed mesh and a STEP round trip. From Remus 2b99337
 * the kernel builds the #2075 side-opening groove, and from Remus c1aa1cd
 * (esaueng/remus#2319) the #2333 torus inside a torus; both are held to the
 * same.
 */

const user = toUserId('user_valid_boolean');
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

type Vec = { x: number; y: number; z: number };

const blocking = (derived: DerivedState): FeatureWarning[] =>
  (derived.featureWarnings ?? []).filter(
    (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
  );

interface Built {
  volume: number;
  min: Vec;
  max: Vec;
}

/** Build `document` with no refusal, and read one exact closed body. */
async function built(
  document: ProjectDocument,
  bodyId: BodyId
): Promise<Built> {
  const derived = await adapter.syncDocument(document);
  expect(
    blocking(derived).map((warning) => warning.message),
    'no refusal'
  ).toEqual([]);
  const body = derived.bodyRepresentations[bodyId];
  expect(body, `body ${bodyId}`).toBeDefined();
  expect(body!.exportableStep, 'exact').toBe(true);
  expect(
    isClosedConsistentlyOrientedMesh(
      inspectTriangleMeshClosure(body!.mesh.vertices, body!.mesh.indices)
    ),
    'closed mesh'
  ).toBe(true);
  return { volume: body!.volume, min: body!.bbox.min, max: body!.bbox.max };
}

type Point = [number, number, number];

/**
 * Where `points` fall in `bodyId`: its exact STEP export read back into a
 * kernel of its own and asked by the point classifier, so a body with the
 * right volume, bounds and shells but its features in the wrong place fails.
 */
async function sidesOf(
  document: ProjectDocument,
  bodyId: BodyId,
  points: readonly Point[]
): Promise<string[]> {
  const io = await loadRemusTranslators();
  const stepText = await adapter.exportStep(document, [bodyId]);
  const kernel = new RemusKernel();
  try {
    const solids = kernel.deserializeSolids(
      io.importStep(new TextEncoder().encode(stepText))
    );
    expect(solids.length, 'one solid').toBe(1);
    return points.map((point) =>
      kernel.classifyPoint(solids[0]!, ...point, 1e-7)
    );
  } finally {
    kernel.free();
  }
}

function expectBounds(body: Built, min: Vec, max: Vec): void {
  for (const axis of ['x', 'y', 'z'] as const) {
    expect(body.min[axis], `min ${axis}`).toBeCloseTo(min[axis], 5);
    expect(body.max[axis], `max ${axis}`).toBeCloseTo(max[axis], 5);
  }
}

/**
 * Export `bodyId` as STEP, import the file into a new document, and read the
 * body it builds there, with the solids the file declares by kind.
 */
async function roundTrip(
  document: ProjectDocument,
  bodyId: BodyId
): Promise<{ body: Built; plain: number; withVoids: number }> {
  const stepText = await adapter.exportStep(document, [bodyId]);
  const imported = importStepBody(createProjectDocument('Round trip', user), {
    name: 'Round trip',
    artifactId: `valid-boolean-${bodyId}`,
    sourceName: 'round-trip.step',
    stepText
  });
  return {
    body: await built(imported.document, imported.bodyId),
    plain: [...stepText.matchAll(/=\s*MANIFOLD_SOLID_BREP\s*\(/g)].length,
    withVoids: [...stepText.matchAll(/=\s*BREP_WITH_VOIDS\s*\(/g)].length
  };
}

/**
 * Sync `document`, expecting exactly one refusal: its typed record and the
 * sentence a person reads for it.
 */
async function refused(
  document: ProjectDocument,
  featureName: string,
  record: NonNullable<FeatureWarning['kernelRefusal']>,
  sentence: string
): Promise<{ derived: DerivedState; message: string }> {
  const derived = await adapter.syncDocument(document);
  const warnings = blocking(derived);
  expect(
    warnings.map((warning) => warning.kernelRefusal),
    warnings.map((warning) => warning.message).join(' | ')
  ).toEqual([record]);
  expect(
    plainRefusalSentence(
      warnings[0]!.message,
      warnings[0]!.kernelRefusal,
      'mm',
      featureName
    )
  ).toBe(sentence);
  return { derived, message: warnings[0]!.message };
}

const EXACT_ONLY = (reason?: string) => ({
  family: 'boolean' as const,
  operation: 'cut',
  category: 'quality_refused',
  code: 'exact_only_unattainable',
  ...(reason ? { reason } : {})
});

function placed(
  document: ProjectDocument,
  name: string,
  primitive:
    | {
        primitiveKind: 'box';
        dimensions: { width: number; height: number; depth: number };
      }
    | {
        primitiveKind: 'cylinder';
        dimensions: { radius: number; height: number };
      }
    | {
        primitiveKind: 'sphere';
        dimensions: { radius: number };
      }
    | {
        primitiveKind: 'torus';
        dimensions: { majorRadius: number; minorRadius: number };
      },
  at: Vec = { x: 0, y: 0, z: 0 },
  rotationDeg?: Vec
): { document: ProjectDocument; bodyId: BodyId } {
  const added = addPrimitiveFeature(document, { name, ...primitive });
  const bodyId = last(added);
  if (!rotationDeg && at.x === 0 && at.y === 0 && at.z === 0) {
    return { document: added, bodyId };
  }
  return {
    document: transformBody(added, {
      name: `Place ${name}`,
      targetBodyId: bodyId,
      translation: at,
      ...(rotationDeg ? { rotationDeg } : {})
    }).document,
    bodyId
  };
}

/** An extruded pad with a cut extruded down from a sketch on its top. */
function padWithCut(
  profile: SketchObjectData[],
  cutters: SketchObjectData[]
): { document: ProjectDocument; padId: BodyId; cutId: BodyId } {
  const all = (document: ProjectDocument, sketchId: string) => [
    {
      all: true as const,
      sourceEntityIds: [...findSketch(document, sketchId as never)!.objectIds]
    }
  ];
  const pad = addSketchFeature(createProjectDocument('Pad', user), {
    name: 'Pad',
    objects: profile
  });
  const extruded = extrudeSketch(pad.document, {
    name: 'Pad',
    sketchId: pad.sketchId,
    distance: 8,
    profiles: all(pad.document, pad.sketchId)
  });
  const tool = addSketchFeature(extruded.document, {
    name: 'Cutters',
    planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
    objects: cutters
  });
  const cut = extrudeSketch(tool.document, {
    name: 'Cut',
    sketchId: tool.sketchId,
    distance: -9,
    operation: 'cut',
    targetBodyId: extruded.bodyId,
    profiles: all(tool.document, tool.sketchId)
  });
  return { document: cut.document, padId: extruded.bodyId, cutId: cut.bodyId };
}

/** Composite Simpson over [`from`, `to`]; `steps` is even. */
function integrate(
  f: (x: number) => number,
  from: number,
  to: number,
  steps = 2_000
): number {
  const h = (to - from) / steps;
  let sum = f(from) + f(to);
  for (let index = 1; index < steps; index += 1) {
    sum += f(from + index * h) * (index % 2 === 1 ? 4 : 2);
  }
  return (sum * h) / 3;
}

describe('#2333: Subtract of a tool wholly inside its target', () => {
  const TORUS = (minor: number) => 2 * Math.PI ** 2 * 20 * minor ** 2;

  it('builds the toroidal cavity: one solid with one void, through STEP', async () => {
    // Refused as `creates_sealed_cavity` through Remus 2026.1.210. Remus
    // c1aa1cd (esaueng/remus#2319) keeps the whole inner torus as a void.
    const outer = placed(createProjectDocument('Tori', user), 'Outer', {
      primitiveKind: 'torus',
      dimensions: { majorRadius: 20, minorRadius: 3 }
    });
    const inner = placed(outer.document, 'Inner', {
      primitiveKind: 'torus',
      dimensions: { majorRadius: 20, minorRadius: 1.8 }
    });
    const subtract = booleanBodies(inner.document, {
      name: 'Hollow',
      operation: 'subtract',
      targetBodyIds: [outer.bodyId, inner.bodyId]
    });
    const body = await built(subtract.document, subtract.bodyId);
    expect(body.volume).toBeCloseTo(TORUS(3) - TORUS(1.8), 3);
    expectBounds(body, { x: -23, y: -23, z: -3 }, { x: 23, y: 23, z: 3 });
    // The void is the r1.8 tube about the R20 ring and the material the
    // shell between r1.8 and r3: a cavity shifted or resized inside the
    // tube keeps the measures above but moves these points.
    expect(
      await sidesOf(subtract.document, subtract.bodyId, [
        [20, 0, -1.6],
        [20, 0, 1.6],
        [21.6, 0, 0],
        [20, 0, 2.4],
        [20, 0, -2.4],
        [17.6, 0, 0],
        [20, 0, 3.4]
      ])
    ).toEqual([
      'outside',
      'outside',
      'outside',
      'inside',
      'inside',
      'inside',
      'outside'
    ]);
    const again = await roundTrip(subtract.document, subtract.bodyId);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 0,
      withVoids: 1
    });
    expect(again.body.volume).toBeCloseTo(TORUS(3) - TORUS(1.8), 3);
  }, 300_000);

  it('builds the spherical cavity: one solid with one void, through STEP', async () => {
    // Refused as `creates_sealed_cavity` through Remus 2026.3.8; Remus
    // 2026.3.25 keeps the whole inner sphere as a void.
    const SHELL = (4 / 3) * Math.PI * (10 ** 3 - 5 ** 3);
    const outer = placed(createProjectDocument('Spheres', user), 'Outer', {
      primitiveKind: 'sphere',
      dimensions: { radius: 10 }
    });
    const inner = placed(outer.document, 'Inner', {
      primitiveKind: 'sphere',
      dimensions: { radius: 5 }
    });
    const subtract = booleanBodies(inner.document, {
      name: 'Hollow',
      operation: 'subtract',
      targetBodyIds: [outer.bodyId, inner.bodyId]
    });
    const body = await built(subtract.document, subtract.bodyId);
    expect(body.volume).toBeCloseTo(SHELL, 3);
    expectBounds(body, { x: -10, y: -10, z: -10 }, { x: 10, y: 10, z: 10 });
    // Void inside r5, material between r5 and r10: a cavity shifted or
    // resized keeps the volume but moves these points.
    expect(
      await sidesOf(subtract.document, subtract.bodyId, [
        [0, 0, 0],
        [4, 0, 0],
        [0, 0, -4],
        [7.5, 0, 0],
        [0, -7.5, 0],
        [0, 0, 7.5],
        [10.5, 0, 0]
      ])
    ).toEqual([
      'outside',
      'outside',
      'outside',
      'inside',
      'inside',
      'inside',
      'outside'
    ]);
    const again = await roundTrip(subtract.document, subtract.bodyId);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 0,
      withVoids: 1
    });
    expect(again.body.volume).toBeCloseTo(SHELL, 3);
  }, 300_000);

  it('builds the same toroidal cavity in a box: one solid with one void, through STEP', async () => {
    const stock = placed(
      createProjectDocument('Box', user),
      'Stock',
      {
        primitiveKind: 'box',
        dimensions: { width: 60, height: 60, depth: 10 }
      },
      { x: -30, y: -30, z: -5 }
    );
    const inner = placed(stock.document, 'Inner', {
      primitiveKind: 'torus',
      dimensions: { majorRadius: 20, minorRadius: 1.8 }
    });
    const subtract = booleanBodies(inner.document, {
      name: 'Hollow',
      operation: 'subtract',
      targetBodyIds: [stock.bodyId, inner.bodyId]
    });
    const body = await built(subtract.document, subtract.bodyId);
    expect(body.volume).toBeCloseTo(60 * 60 * 10 - TORUS(1.8), 3);
    expectBounds(body, { x: -30, y: -30, z: -5 }, { x: 30, y: 30, z: 5 });
    const again = await roundTrip(subtract.document, subtract.bodyId);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 0,
      withVoids: 1
    });
    expect(again.body.volume).toBeCloseTo(60 * 60 * 10 - TORUS(1.8), 3);
  }, 300_000);
});

describe('#2161: a bore cut on the semicircular cap of a capsule', () => {
  /** Caps centred (26, 42) and (86, 42), joined by two tangent straights. */
  const capsule = (r: number): SketchObjectData[] => [
    { objectKind: 'line', x1: 26, y1: 42 - r, x2: 86, y2: 42 - r },
    {
      objectKind: 'arc',
      centerX: 86,
      centerY: 42,
      radius: r,
      startAngleDeg: -90,
      endAngleDeg: 90
    },
    { objectKind: 'line', x1: 86, y1: 42 + r, x2: 26, y2: 42 + r },
    {
      objectKind: 'arc',
      centerX: 26,
      centerY: 42,
      radius: r,
      startAngleDeg: 90,
      endAngleDeg: 270
    }
  ];
  const cutter: SketchObjectData[] = [
    { objectKind: 'circle', radius: 4, centerX: 26, centerY: 42 }
  ];
  /**
   * The capsule's area once the R4 cutter has taken the left cap, for a cap
   * radius below 4: the strip between the straights, less the half of the
   * cutter's disc that reaches into it, plus the right cap.
   */
  const notchedArea = (r: number) =>
    60 * 2 * r +
    (Math.PI * r * r) / 2 -
    (r * Math.sqrt(16 - r * r) + 16 * Math.asin(r / 4));

  it('refuses the R4 cutter on the R4 cap by naming the coincident faces', async () => {
    const { document, padId } = padWithCut(capsule(4), cutter);
    const { derived, message } = await refused(
      document,
      'Cut',
      EXACT_ONLY('coincident_curved_faces'),
      BOOLEAN_COINCIDENT_FACES
    );
    expect(message).toContain(
      'a cylindrical face of one lies exactly on a cylindrical face of the other'
    );
    expect(
      requireExactBody(derived.bodyRepresentations[padId]!).volume
    ).toBeCloseTo((60 * 8 + Math.PI * 16) * 8, 3);
  }, 300_000);

  it('builds the breakout 1 µm inside coincidence, which the overlap measure used to refuse', async () => {
    // The kernel subtracts this pair exactly. Until Remus 2026.3.51 it
    // declined both the intersection and the union, and the stored cut was
    // once refused before it ran as "could not measure extrusion overlap".
    const { document, cutId } = padWithCut(capsule(3.999), cutter);
    const body = await built(document, cutId);
    expect(body.volume).toBeCloseTo(notchedArea(3.999) * 8, 3);
    expectBounds(
      body,
      { x: 26 + Math.sqrt(16 - 3.999 ** 2), y: 42 - 3.999, z: 0 },
      { x: 86 + 3.999, y: 42 + 3.999, z: 8 }
    );
    const again = await roundTrip(document, cutId);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 1,
      withVoids: 0
    });
    expect(again.body.volume).toBeCloseTo(notchedArea(3.999) * 8, 3);
  }, 300_000);

  it("refuses a cut handed back with the tool's material still in it, where the overlap is unmeasured", async () => {
    // Both overlap probes are made to refuse this pair, as the kernel itself
    // did until Remus 2026.3.51, so nothing measured says how much the cut
    // should remove. The kernel is also made to hand back the R3 cutter's
    // correct body for the R4 cutter: 4,014.768 mm³ where the R4 cut leaves
    // 3,838.940 mm³. It removed something, and still kept material inside
    // the target and the R4 tool.
    let declined = 0;
    const probes = vi
      .spyOn(RemusKernel.prototype, 'booleanWithQuality')
      .mockImplementation(() => {
        declined += 1;
        throw new Error('exact-only policy: declined by this test');
      });
    // The sync runs its cut through the cancellable entry point.
    const boolean = RemusKernel.prototype.booleanWithCancellation;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    let injected = 0;
    const spy = vi
      .spyOn(RemusKernel.prototype, 'booleanWithCancellation')
      .mockImplementation(function (
        this: RemusKernel,
        operation: string,
        target: number,
        tool: number,
        ...rest: unknown[]
      ) {
        const box = this.boundingBox(tool);
        if (
          operation === 'cut' &&
          near(box[0]!, 22) &&
          near(box[1]!, 38) &&
          near(box[3]!, 30) &&
          near(box[4]!, 46)
        ) {
          injected += 1;
          tool = this.copyAndTransformSolid(
            this.makeCylinder(3, box[5]! - box[2]!),
            Float64Array.of(
              1,
              0,
              0,
              26,
              0,
              1,
              0,
              42,
              0,
              0,
              1,
              box[2]!,
              0,
              0,
              0,
              1
            )
          );
        }
        return (boolean as (...args: unknown[]) => unknown).call(
          this,
          operation,
          target,
          tool,
          ...rest
        );
      } as never);
    const own = await createExactKernelAdapter();
    try {
      const { document, padId } = padWithCut(capsule(3.999), cutter);
      const derived = await own.syncDocument(document);
      expect(
        blocking(derived).map((warning) => warning.kernelRefusal),
        blocking(derived)
          .map((warning) => warning.message)
          .join(' | ')
      ).toEqual([
        {
          family: 'validation',
          category: 'internal',
          code: 'cut_kept_tool_material'
        }
      ]);
      expect(derived.bodyRepresentations[padId]!.volume).toBeCloseTo(
        (60 * 2 * 3.999 + Math.PI * 3.999 ** 2) * 8,
        3
      );
      expect(injected).toBeGreaterThan(0);
      // The intersection and the union: the overlap was really unmeasured.
      expect(declined).toBeGreaterThanOrEqual(2);
    } finally {
      probes.mockRestore();
      spy.mockRestore();
      own.dispose();
    }
  }, 300_000);

  it('builds the R3 breakout and the R6 enclosed bore, the issue controls', async () => {
    const breakout = padWithCut(capsule(3), cutter);
    const open = await built(breakout.document, breakout.cutId);
    expect(open.volume).toBeCloseTo(notchedArea(3) * 8, 3);
    expectBounds(
      open,
      { x: 26 + Math.sqrt(7), y: 39, z: 0 },
      { x: 89, y: 45, z: 8 }
    );
    const enclosed = padWithCut(capsule(6), cutter);
    const bored = await built(enclosed.document, enclosed.cutId);
    expect(bored.volume).toBeCloseTo(
      (60 * 12 + Math.PI * 36 - Math.PI * 16) * 8,
      3
    );
    expectBounds(bored, { x: 20, y: 36, z: 0 }, { x: 92, y: 48, z: 8 });
  }, 300_000);
});

describe('#2175: two bores cut in a plate with a spline wall', () => {
  const CONTROL = (y1: number): [number, number][] => [
    [80, 30],
    [60, y1],
    [24, 45],
    [10, 62],
    [0, 32]
  ];
  const plate = (y1: number): SketchObjectData[] => [
    { objectKind: 'line', x1: 0, y1: 0, x2: 80, y2: 0 },
    { objectKind: 'line', x1: 80, y1: 0, x2: 80, y2: 30 },
    {
      objectKind: 'spline',
      method: 'control',
      degree: 3,
      points: CONTROL(y1).map(([x, y]) => ({ x, y }))
    },
    { objectKind: 'line', x1: 0, y1: 32, x2: 0, y2: 0 }
  ];
  const bores: SketchObjectData[] = [
    { objectKind: 'circle', radius: 5, centerX: 22, centerY: 24 },
    { objectKind: 'circle', radius: 6, centerX: 60, centerY: 24 }
  ];
  /**
   * The plate's area: under a clamped uniform cubic B-spline the integral
   * of y dx is a sum over its two Bézier spans, taken here by quadrature on
   * the de Boor evaluation.
   */
  const KNOTS = [0, 0, 0, 0, 0.5, 1, 1, 1, 1];
  const splineAt = (y1: number, t: number): [number, number] => {
    const control = CONTROL(y1);
    const span = t < 0.5 ? 3 : 4;
    const d = [0, 1, 2, 3].map((j) => [...control[j + span - 3]!]);
    for (let r = 1; r <= 3; r += 1) {
      for (let j = 3; j >= r; j -= 1) {
        const i = j + span - 3;
        const alpha = (t - KNOTS[i]!) / (KNOTS[i + 3 - r + 1]! - KNOTS[i]!);
        d[j] = [
          (1 - alpha) * d[j - 1]![0]! + alpha * d[j]![0]!,
          (1 - alpha) * d[j - 1]![1]! + alpha * d[j]![1]!
        ];
      }
    }
    return [d[3]![0]!, d[3]![1]!];
  };
  const plateArea = (y1: number): number => {
    // Shoelace over the outline with the spline finely sampled.
    const outline: [number, number][] = [
      [0, 0],
      [80, 0]
    ];
    const samples = 200_000;
    for (let index = 0; index <= samples; index += 1) {
      outline.push(splineAt(y1, index / samples));
    }
    let twice = 0;
    for (let index = 0; index < outline.length; index += 1) {
      const [x0, y0] = outline[index]!;
      const [x1, y1b] = outline[(index + 1) % outline.length]!;
      twice += x0 * y1b - x1 * y0;
    }
    return twice / 2;
  };

  it('builds both bores while the R6 one stays 0.026 mm inside the wall', async () => {
    const { document, cutId } = padWithCut(plate(26), bores);
    const body = await built(document, cutId);
    const volume = (plateArea(26) - Math.PI * (25 + 36)) * 8;
    expect(body.volume).toBeCloseTo(volume, 2);
    const again = await roundTrip(document, cutId);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 1,
      withVoids: 0
    });
    expect(again.body.volume).toBeCloseTo(volume, 2);
  }, 300_000);

  it('refuses the breakout by naming the spline face, not the overlap measure', async () => {
    const { document, padId } = padWithCut(plate(24), bores);
    const { derived, message } = await refused(
      document,
      'Cut',
      EXACT_ONLY('freeform_face_crossed'),
      BOOLEAN_FREEFORM_FACE_CROSSED
    );
    expect(message).toContain(
      'where one passes through a free-form (spline) face of the other'
    );
    // What the issue was told: a measurement failure that named no boolean.
    expect(message).not.toMatch(/measure extrusion overlap/i);
    // The edit is refused whole: the plate is as it was before the cut.
    expect(
      requireExactBody(derived.bodyRepresentations[padId]!).volume
    ).toBeCloseTo(plateArea(24) * 8, 2);
  }, 300_000);
});

describe('#2075: a side-opening groove across a blind bore', () => {
  const STOCK = 96 * 36 * 56;
  const BORE = Math.PI * 16 * 38;
  /** What the Ø8 bore and the Ø12 groove share where their axes meet. */
  const CROSSING = integrate(
    (t) => {
      const u = 4 * Math.sin(t);
      return 4 * (4 * Math.cos(t)) ** 2 * Math.sqrt(36 - u * u);
    },
    -Math.PI / 2,
    Math.PI / 2
  );
  const grooveArea = (y: number) =>
    y >= 6
      ? 36 * Math.PI
      : 36 * Math.PI - 36 * Math.acos(y / 6) + y * Math.sqrt(36 - y * y);
  const expected = (y: number) => STOCK - BORE - 53 * grooveArea(y) + CROSSING;

  /**
   * The issue's steps: the block, a blind Ø8 bore at (12, `y`) from z = -2
   * to 38, then a Ø12 cylinder along +x at (`y`, z = 18) from x = -53.
   * `turn` turns the bore about its own axis before it is cut.
   */
  function model(
    y: number,
    operation: 'subtract' | 'intersect' = 'subtract',
    turn = 0,
    stockY = 36
  ) {
    const stock = placed(createProjectDocument('Groove', user), 'Stock', {
      primitiveKind: 'box',
      dimensions: { width: 96, height: stockY, depth: 56 }
    });
    const bore = placed(
      stock.document,
      'Bore',
      { primitiveKind: 'cylinder', dimensions: { radius: 4, height: 40 } },
      { x: 12, y, z: -2 },
      { x: 0, y: 0, z: turn }
    );
    const bored = booleanBodies(bore.document, {
      name: 'Bore cut',
      operation: 'subtract',
      targetBodyIds: [stock.bodyId, bore.bodyId]
    });
    const groove = placed(
      bored.document,
      'Groove',
      { primitiveKind: 'cylinder', dimensions: { radius: 6, height: 106 } },
      { x: -53, y, z: 18 },
      { x: 0, y: 90, z: 0 }
    );
    const second = booleanBodies(groove.document, {
      name: 'Groove cut',
      operation,
      targetBodyIds: [bored.bodyId, groove.bodyId]
    });
    return {
      document: second.document,
      boredId: bored.bodyId,
      id: second.bodyId
    };
  }

  it('builds the internal crossing at y = 16, the issue control, through STEP', async () => {
    const { document, id } = model(16);
    const body = await built(document, id);
    expect(body.volume).toBeCloseTo(expected(16), 3);
    expectBounds(body, { x: 0, y: 0, z: 0 }, { x: 96, y: 36, z: 56 });
    const again = await roundTrip(document, id);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 1,
      withVoids: 0
    });
    expect(again.body.volume).toBeCloseTo(expected(16), 3);
  }, 300_000);

  /**
   * Build the groove model and hold it to its closed forms, as the issue
   * control is: volume, bounds, a closed exact mesh and a STEP round trip
   * that comes back as one plain solid of the same volume. Every case here
   * was refused up to Remus 8d9ff1a; from 2b99337 the kernel builds it
   * (esaueng/remus#2173). The kernel-level twin checks the same bodies'
   * material point by point.
   */
  async function expectGroove(
    model: { document: ProjectDocument; id: BodyId },
    volume: number,
    min: Vec,
    max: Vec
  ): Promise<void> {
    const body = await built(model.document, model.id);
    expect(body.volume).toBeCloseTo(volume, 3);
    expectBounds(body, min, max);
    const again = await roundTrip(model.document, model.id);
    expect({ plain: again.plain, withVoids: again.withVoids }).toEqual({
      plain: 1,
      withVoids: 0
    });
    expect(again.body.volume).toBeCloseTo(volume, 3);
  }

  it('builds the side-opening groove at y = 5, through STEP', async () => {
    await expectGroove(
      model(5),
      expected(5),
      { x: 0, y: 0, z: 0 },
      { x: 96, y: 36, z: 56 }
    );
  }, 300_000);

  it('builds the side-opening groove once the bore is turned about its axis', async () => {
    // Turning the bore about its own axis moves no point of it. Kernels up
    // to Remus 83f47a4 then reported the subtraction as built, with the bore
    // above the groove filled back in (187,159.389 mm³ for a 186,437.824 mm³
    // body), and the material check refused it; a69a37a to 8d9ff1a refused
    // the cut itself. From 2b99337 it builds the same body as the unturned
    // bore.
    await expectGroove(
      model(5, 'subtract', 90),
      expected(5),
      { x: 0, y: 0, z: 0 },
      { x: 96, y: 36, z: 56 }
    );
  }, 300_000);

  it('builds the same groove in stock 2,100 mm wide', async () => {
    // Only the block's width changes. A search scaled to the whole block
    // once looked past the Ø8 bore and published the 721.565 mm³ excess the
    // kernel returned.
    await expectGroove(
      model(5, 'subtract', 90, 2_100),
      96 * 2_100 * 56 - BORE - 53 * grooveArea(5) + CROSSING,
      { x: 0, y: 0, z: 0 },
      { x: 96, y: 2_100, z: 56 }
    );
  }, 300_000);

  it("refuses a cut handed back in stock that leaves the target's box, though it weighs the same", async () => {
    // A pocket in a 100 × 20 × 10 block. The kernel is made to cut it into
    // the same block moved 1 mm along x: 500 mm³ comes out either way, so
    // the measured overlap accounts for the removal, and the millimetre of
    // added stock is 45 mm from the tool. A subtraction can only remove, so
    // a result past its target's box is refused on that alone.
    const boolean = RemusKernel.prototype.booleanWithCancellation;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    let injected = 0;
    const spy = vi
      .spyOn(RemusKernel.prototype, 'booleanWithCancellation')
      .mockImplementation(function (
        this: RemusKernel,
        operation: string,
        target: number,
        tool: number,
        ...rest: unknown[]
      ) {
        const box = this.boundingBox(tool);
        if (
          operation === 'cut' &&
          near(box[0]!, 45) &&
          near(box[1]!, 5) &&
          near(box[2]!, 5) &&
          near(box[3]!, 55) &&
          near(box[4]!, 15)
        ) {
          injected += 1;
          target = this.copyAndTransformSolid(
            target,
            Float64Array.of(1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
          );
        }
        return (boolean as (...args: unknown[]) => unknown).call(
          this,
          operation,
          target,
          tool,
          ...rest
        );
      } as never);
    const own = await createExactKernelAdapter();
    try {
      const block = placed(createProjectDocument('Pocket', user), 'Block', {
        primitiveKind: 'box',
        dimensions: { width: 100, height: 20, depth: 10 }
      });
      const pocket = placed(
        block.document,
        'Pocket',
        {
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 6 }
        },
        { x: 45, y: 5, z: 5 }
      );
      const cut = booleanBodies(pocket.document, {
        name: 'Pocket cut',
        operation: 'subtract',
        targetBodyIds: [block.bodyId, pocket.bodyId]
      });
      const derived = await own.syncDocument(cut.document);
      const warnings = blocking(derived);
      expect(
        warnings.map((warning) => warning.kernelRefusal),
        warnings.map((warning) => warning.message).join(' | ')
      ).toEqual([
        {
          family: 'validation',
          category: 'internal',
          code: 'cut_gained_material'
        }
      ]);
      expect(warnings[0]!.message.split('\n')[0]).toBe(
        'Feature "Pocket cut": Subtract refused: the exact kernel returned material that lies outside "Block Body". The target and tools were left unchanged.'
      );
      expect(warnings[0]!.message).toContain(
        "1 outside the target's bounding box"
      );
      expect(derived.bodyRepresentations[block.bodyId]!.volume).toBeCloseTo(
        100 * 20 * 10,
        3
      );
      expect(injected).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
      own.dispose();
    }
  }, 300_000);

  /**
   * Sync `document` on a kernel made to run the cut whose tool is boxed
   * `toolBox` (`[minX, minY, maxX, maxY]`) on `handBack`'s body instead of
   * its target, and return what the sync refused.
   */
  async function refusedWithFaultedCut(
    document: ProjectDocument,
    toolBox: readonly [number, number, number, number],
    handBack: (kernel: RemusKernel, target: number) => number
  ): Promise<{ derived: DerivedState; warnings: FeatureWarning[] }> {
    const boolean = RemusKernel.prototype.booleanWithCancellation;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    let injected = 0;
    const spy = vi
      .spyOn(RemusKernel.prototype, 'booleanWithCancellation')
      .mockImplementation(function (
        this: RemusKernel,
        operation: string,
        target: number,
        tool: number,
        ...rest: unknown[]
      ) {
        const box = this.boundingBox(tool);
        if (
          operation === 'cut' &&
          near(box[0]!, toolBox[0]) &&
          near(box[1]!, toolBox[1]) &&
          near(box[3]!, toolBox[2]) &&
          near(box[4]!, toolBox[3])
        ) {
          injected += 1;
          target = handBack(this, target);
        }
        return (boolean as (...args: unknown[]) => unknown).call(
          this,
          operation,
          target,
          tool,
          ...rest
        );
      } as never);
    const own = await createExactKernelAdapter();
    try {
      const derived = await own.syncDocument(document);
      expect(injected, 'the fault was injected').toBeGreaterThan(0);
      return { derived, warnings: blocking(derived) };
    } finally {
      spy.mockRestore();
      own.dispose();
    }
  }
  const moved = (x: number, y: number, z: number) =>
    Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
  const GAINED = {
    family: 'validation',
    category: 'internal',
    code: 'cut_gained_material'
  };

  it('refuses a cut handed back with a pocket filled, though it weighs the same and stays in the box', async () => {
    // A 20 mm cube with a 2 × 1 × 1 pocket in the side a sphere R5 is
    // centred on. The kernel is made to cut the sphere from a cube with the
    // pocket filled (2 mm³) and 0.005 mm off its far end (2 mm³), so the
    // measured overlap accounts for the removal to the last digit. The
    // kernel boxes even the correct body 5 mm past that side, over the
    // trimmed sphere, so the box says nothing: only the search for a point
    // sees the pocket, and it used to be skipped on the matching volumes.
    const block = placed(createProjectDocument('Dimple', user), 'Block', {
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    });
    const pocket = placed(
      block.document,
      'Pocket',
      { primitiveKind: 'box', dimensions: { width: 2, height: 1, depth: 1 } },
      { x: 18, y: 14, z: 14 }
    );
    const pocketed = booleanBodies(pocket.document, {
      name: 'Pocket cut',
      operation: 'subtract',
      targetBodyIds: [block.bodyId, pocket.bodyId]
    });
    const sphere = placed(
      pocketed.document,
      'Sphere',
      { primitiveKind: 'sphere', dimensions: { radius: 5 } },
      { x: 20, y: 10, z: 10 }
    );
    const cut = booleanBodies(sphere.document, {
      name: 'Sphere cut',
      operation: 'subtract',
      targetBodyIds: [pocketed.bodyId, sphere.bodyId]
    });
    const { derived, warnings } = await refusedWithFaultedCut(
      cut.document,
      [15, 5, 25, 15],
      (kernel) =>
        kernel.copyAndTransformSolid(
          kernel.makeBox(19.995, 20, 20),
          moved(0.005, 0, 0)
        )
    );
    expect(
      warnings.map((warning) => warning.kernelRefusal),
      warnings.map((warning) => warning.message).join(' | ')
    ).toEqual([GAINED]);
    expect(warnings[0]!.message.split('\n')[0]).toBe(
      'Feature "Sphere cut": Subtract refused: the exact kernel returned material that lies outside "Block Body". The target and tools were left unchanged.'
    );
    // Found by a point in the pocket, not by the box.
    expect(warnings[0]!.message).toContain(
      'lies inside the result and outside the target'
    );
    expect(
      requireExactBody(derived.bodyRepresentations[pocketed.bodyId]!).volume
    ).toBeCloseTo(20 ** 3 - 2, 3);
    // The same cut, left alone, builds.
    const body = await built(cut.document, cut.bodyId);
    expect(body.volume).toBeCloseTo(20 ** 3 - 2 - (2 / 3) * Math.PI * 125, 3);
  }, 300_000);

  it('refuses a cut handed back in stock 0.04 mm along, which its coarse mesh keeps inside the box', async () => {
    // An R10 × 20 cylinder with its seam turned 0.1 rad and a 4 × 4 × 4
    // pocket in its top. The kernel is made to cut the pocket into the same
    // stock moved 0.04 mm along x: 64 mm³ comes out either way. The body
    // reaches x = 10.04 between two vertices of its 0.08 mm mesh, the
    // farthest of which stands at 9.99004.
    const stock = placed(
      createProjectDocument('Turned stock', user),
      'Stock',
      { primitiveKind: 'cylinder', dimensions: { radius: 10, height: 20 } },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: (0.1 * 180) / Math.PI }
    );
    const pocket = placed(
      stock.document,
      'Pocket',
      { primitiveKind: 'box', dimensions: { width: 4, height: 4, depth: 4 } },
      { x: -2, y: -2, z: 16 }
    );
    const cut = booleanBodies(pocket.document, {
      name: 'Pocket cut',
      operation: 'subtract',
      targetBodyIds: [stock.bodyId, pocket.bodyId]
    });
    const { derived, warnings } = await refusedWithFaultedCut(
      cut.document,
      [-2, -2, 2, 2],
      (kernel, target) =>
        kernel.copyAndTransformSolid(target, moved(0.04, 0, 0))
    );
    expect(
      warnings.map((warning) => warning.kernelRefusal),
      warnings.map((warning) => warning.message).join(' | ')
    ).toEqual([GAINED]);
    expect(warnings[0]!.message).toMatch(
      /0\.03\d* outside the target's bounding box/
    );
    expect(
      requireExactBody(derived.bodyRepresentations[stock.bodyId]!).volume
    ).toBeCloseTo(Math.PI * 100 * 20, 3);
    const body = await built(cut.document, cut.bodyId);
    expect(body.volume).toBeCloseTo(Math.PI * 100 * 20 - 64, 3);
  }, 300_000);

  it('refuses an extruded cut handed back with a notch filled, though it weighs the same', async () => {
    // The same gate reached through an extrusion. A 20 × 20 × 8 pad with a
    // 3 × 1 × 2 notch, then a 6 × 6 × 3 pocket that takes the first
    // millimetre of the notch. The kernel is made to cut the pocket from a
    // pad with the notch filled and 0.025 mm off its end: 4 mm³ gained, 4
    // lost, and the measured overlap of 106 mm³ accounted for.
    const all = (document: ProjectDocument, sketchId: string) => [
      {
        all: true as const,
        sourceEntityIds: [...findSketch(document, sketchId as never)!.objectIds]
      }
    ];
    const rectangle = (
      width: number,
      height: number,
      centerX: number,
      centerY: number
    ): SketchObjectData[] => [
      { objectKind: 'rectangle', width, height, centerX, centerY }
    ];
    const pad = addSketchFeature(createProjectDocument('Pad', user), {
      name: 'Pad',
      objects: rectangle(20, 20, 10, 10)
    });
    const extruded = extrudeSketch(pad.document, {
      name: 'Pad',
      sketchId: pad.sketchId,
      distance: 8,
      profiles: all(pad.document, pad.sketchId)
    });
    const cutFrom = (
      document: ProjectDocument,
      targetBodyId: BodyId,
      name: string,
      objects: SketchObjectData[],
      depth: number
    ) => {
      const sketch = addSketchFeature(document, {
        name,
        planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
        objects
      });
      return extrudeSketch(sketch.document, {
        name,
        sketchId: sketch.sketchId,
        distance: -depth,
        operation: 'cut',
        targetBodyId,
        profiles: all(sketch.document, sketch.sketchId)
      });
    };
    const notched = cutFrom(
      extruded.document,
      extruded.bodyId,
      'Notch',
      rectangle(3, 1, 13.5, 10),
      2
    );
    const pocketed = cutFrom(
      notched.document,
      notched.bodyId,
      'Pocket',
      rectangle(6, 6, 10, 10),
      3
    );
    const { derived, warnings } = await refusedWithFaultedCut(
      pocketed.document,
      [7, 7, 13, 13],
      (kernel) =>
        kernel.copyAndTransformSolid(
          kernel.makeBox(19.975, 20, 8),
          moved(0.025, 0, 0)
        )
    );
    expect(
      warnings.map((warning) => warning.kernelRefusal),
      warnings.map((warning) => warning.message).join(' | ')
    ).toEqual([GAINED]);
    expect(warnings[0]!.message).toContain(
      'Cut refused: the exact kernel returned material that lies outside'
    );
    expect(warnings[0]!.message).toContain(
      'lies inside the result and outside the target'
    );
    expect(
      requireExactBody(derived.bodyRepresentations[notched.bodyId]!).volume
    ).toBeCloseTo(20 * 20 * 8 - 6, 3);
    const body = await built(pocketed.document, pocketed.bodyId);
    expect(body.volume).toBeCloseTo(20 * 20 * 8 - 6 - 106, 3);
  }, 300_000);

  it('builds the Intersect of the same pair, without the bore', async () => {
    // Kernels up to Remus 83f47a4 returned the groove's whole section,
    // 5,755.576 mm³, with the bore's 567.489 mm³ still in it, and the
    // material check refused it; a69a37a to 8d9ff1a refused the
    // intersection itself. From 2b99337 it builds the section less the bore.
    await expectGroove(
      model(5, 'intersect'),
      53 * grooveArea(5) - CROSSING,
      { x: 0, y: 0, z: 12 },
      { x: 53, y: 11, z: 24 }
    );
  }, 300_000);
});
