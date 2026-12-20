import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSplitFeature,
  booleanBodies,
  createProjectDocument,
  draftBody,
  importMeshBody,
  importStepBody,
  transformBody
} from '@openzcad/document-core';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  BOOLEAN_SEALED_CAVITY,
  DRAFT_SEALED_CAVITY,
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
 * Issues #2383–#2386 through the document: Subtract, Intersect, Split and
 * Draft on a body with a sealed internal cavity.
 *
 * A body with a sealed void is a legitimate solid, and each operation must
 * build the correct body (the void kept, volume = outer − voids, one STEP
 * `BREP_WITH_VOIDS`) or refuse with a typed cause and a sentence that names
 * the cavity. Before this suite the four refused as "try a smaller angle or
 * fewer faces", "does not support this combination of shapes" and
 * "repositioning the overlap sometimes clears it": advice about inputs that
 * play no part.
 *
 * Remus 1c7415d (esaueng/remus#2287) builds all four, so each is held to the
 * body it should build from closed forms: volume, bounds and STEP shell
 * structure. Remus c1aa1cd (esaueng/remus#2319) carries a torus-shaped void
 * as well, so a hole beside one builds. What still refuses for the cavity (a
 * taper that reaches it, a pocket whose floor cuts a torus-shaped void) pins
 * its typed refusal and the sentence a person reads. The kernel-level twin
 * (`packages/kernel-adapter/src/sealed-cavity-refusal.test.ts`) pins the
 * same outcomes on the bare kernel.
 */

const user = toUserId('user_sealed_cavity');
const STOCK = 64 * 42 * 16;
const CYLINDER = Math.PI * 3 ** 2 * 6;
const RECT = 23 * 19 * 4;
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

type Vec = { x: number; y: number; z: number };

const stockDocument = () =>
  addPrimitiveFeature(createProjectDocument('Sealed cavity', user), {
    name: 'Stock',
    primitiveKind: 'box',
    dimensions: { width: 64, height: 42, depth: 16 }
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
        primitiveKind: 'torus';
        dimensions: { majorRadius: number; minorRadius: number };
      },
  at: Vec
): ProjectDocument {
  const added = addPrimitiveFeature(document, { name, ...primitive });
  return transformBody(added, {
    name: `Place ${name}`,
    targetBodyId: last(added),
    translation: at
  }).document;
}

/** The R3 × 6 cylinder standing at (52, 21) from z = 5 to z = 11. */
const withCylinder = (document: ProjectDocument, z = 5) =>
  placed(
    document,
    'Cylinder',
    { primitiveKind: 'cylinder', dimensions: { radius: 3, height: 6 } },
    { x: 52, y: 21, z }
  );
/** The 23 × 19 × 4 box from (18, 10, 6). */
const withRect = (document: ProjectDocument) =>
  placed(
    document,
    'Pocket',
    { primitiveKind: 'box', dimensions: { width: 23, height: 19, depth: 4 } },
    { x: 18, y: 10, z: 6 }
  );
/** An 84 × 62 × 32 box from (−10, −10, `z`). */
const withClip = (document: ProjectDocument, z: number) =>
  placed(
    document,
    'Clip',
    { primitiveKind: 'box', dimensions: { width: 84, height: 62, depth: 32 } },
    { x: -10, y: -10, z }
  );

const boolean = (
  document: ProjectDocument,
  operation: 'subtract' | 'intersect',
  targetBodyIds: BodyId[]
) => booleanBodies(document, { name: 'Boolean', operation, targetBodyIds });

/** The stock with the sealed cylindrical cavity. */
function housing(): { document: ProjectDocument; bodyId: BodyId } {
  const stock = stockDocument();
  const tooled = withCylinder(stock);
  return boolean(tooled, 'subtract', [last(stock), last(tooled)]);
}

const blocking = (derived: DerivedState): FeatureWarning[] =>
  (derived.featureWarnings ?? []).filter(
    (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
  );

interface Built {
  volume: number;
  min: Vec;
  max: Vec;
}

/** Build `document` with no refusal, and read exact closed bodies. */
async function built(
  document: ProjectDocument,
  bodyIds: BodyId[]
): Promise<Built[]> {
  const derived = await adapter.syncDocument(document);
  expect(
    blocking(derived).map((warning) => warning.message),
    'no refusal'
  ).toEqual([]);
  return bodyIds.map((id) => {
    const body = derived.bodyRepresentations[id];
    expect(body, `body ${id}`).toBeDefined();
    expect(body!.exportableStep, `body ${id} exact`).toBe(true);
    expect(
      isClosedConsistentlyOrientedMesh(
        inspectTriangleMeshClosure(body!.mesh.vertices, body!.mesh.indices)
      ),
      `body ${id} closed`
    ).toBe(true);
    return { volume: body!.volume, min: body!.bbox.min, max: body!.bbox.max };
  });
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
 * The solids of a STEP export by shell structure: each `BREP_WITH_VOIDS`
 * with the number of oriented inner shells it lists, and the plain solids.
 */
async function stepShells(
  document: ProjectDocument,
  bodyIds: BodyId[]
): Promise<{ plain: number; voids: number[] }> {
  const step = await adapter.exportStep(document, bodyIds);
  const voids = [...step.matchAll(/BREP_WITH_VOIDS\s*\(([^;]*);/g)].map(
    (match) => {
      const lists = match[1]!.match(/\(([^()]*)\)\s*\)\s*$/);
      expect(lists, 'BREP_WITH_VOIDS lists its voids').not.toBeNull();
      return lists![1]!.split(',').filter((ref) => ref.trim()).length;
    }
  );
  return {
    plain: [...step.matchAll(/=\s*MANIFOLD_SOLID_BREP\s*\(/g)].length,
    voids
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
): Promise<DerivedState> {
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
  return derived;
}

const BOOLEAN_CAVITY = (operation: 'cut' | 'intersect') => ({
  family: 'boolean' as const,
  operation,
  category: 'quality_refused',
  code: 'exact_only_unattainable',
  reason: 'sealed_cavity'
});
const MODELING_CAVITY = (code: string) => ({
  family: 'modeling' as const,
  category: 'unsupported',
  code,
  reason: 'sealed_cavity'
});

describe('the sealed cavity itself', () => {
  it('builds as one solid with one inner shell and survives a STEP round trip', async () => {
    const { document, bodyId } = housing();
    const [body] = await built(document, [bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - CYLINDER, 3);
    expectBounds(body!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(document, [bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });

    const imported = importStepBody(createProjectDocument('Round trip', user), {
      name: 'Housing',
      artifactId: 'sealed-cavity-housing',
      sourceName: 'housing.step',
      stepText: await adapter.exportStep(document, [bodyId])
    });
    const [again] = await built(imported.document, [imported.bodyId]);
    expect(again!.volume).toBeCloseTo(STOCK - CYLINDER, 3);
    expectBounds(again!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(imported.document, [imported.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);
});

describe('#2383: one Subtract with a rectangular and a cylindrical cavity', () => {
  // 41,090.354 mm³, one solid with two inner shells, the same in both tool
  // orders.
  it.each([['box, cylinder'], ['cylinder, box']])(
    'builds %s with an inner shell for each cavity',
    async (order) => {
      const stock = stockDocument();
      const boxed = withRect(stock);
      const rect = last(boxed);
      const tooled = withCylinder(boxed);
      const cylinder = last(tooled);
      const cut = boolean(tooled, 'subtract', [
        last(stock),
        ...(order === 'box, cylinder' ? [rect, cylinder] : [cylinder, rect])
      ]);
      const [body] = await built(cut.document, [cut.bodyId]);
      expect(body!.volume).toBeCloseTo(STOCK - RECT - CYLINDER, 3);
      expectBounds(body!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 16 });
      expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
        plain: 0,
        voids: [2]
      });
    },
    300_000
  );

  it('builds each tool alone, two rectangular cavities, and a cylinder opened through the roof', async () => {
    const stock = stockDocument();
    const target = last(stock);

    const rectDocument = withRect(stock);
    const rectCut = boolean(rectDocument, 'subtract', [
      target,
      last(rectDocument)
    ]);
    expect(
      (await built(rectCut.document, [rectCut.bodyId]))[0]!.volume
    ).toBeCloseTo(STOCK - RECT, 3);
    expect(await stepShells(rectCut.document, [rectCut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });

    // A second, 5 × 5 × 4 pocket 9 mm clear of the first.
    const narrow = placed(
      rectDocument,
      'Second pocket',
      { primitiveKind: 'box', dimensions: { width: 5, height: 5, depth: 4 } },
      { x: 50, y: 18, z: 6 }
    );
    const narrowCut = boolean(narrow, 'subtract', [
      target,
      last(rectDocument),
      last(narrow)
    ]);
    expect(
      (await built(narrowCut.document, [narrowCut.bodyId]))[0]!.volume
    ).toBeCloseTo(STOCK - RECT - 100, 3);
    expect(await stepShells(narrowCut.document, [narrowCut.bodyId])).toEqual({
      plain: 0,
      voids: [2]
    });

    // Raised to z = 11–17 the cylinder opens through the roof: a blind bore
    // in the outer shell beside the one sealed rectangular cavity.
    const roofOpen = withCylinder(rectDocument, 11);
    const roofCut = boolean(roofOpen, 'subtract', [
      target,
      last(rectDocument),
      last(roofOpen)
    ]);
    expect(
      (await built(roofCut.document, [roofCut.bodyId]))[0]!.volume
    ).toBeCloseTo(STOCK - RECT - Math.PI * 3 ** 2 * 5, 3);
    expect(await stepShells(roofCut.document, [roofCut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);
});

describe('#2384: Split of a body with a sealed cavity', () => {
  const plane = (z: number) => ({
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 }
  });

  it('splits at z = 3 into a plate and a body that keeps the cavity', async () => {
    const body = housing();
    const split = addSplitFeature(body.document, {
      name: 'Split',
      targetBodyId: body.bodyId,
      plane: plane(3)
    });
    const ids = [split.bodyId, split.secondBodyId];
    const [first, second] = await built(split.document, ids);
    const upperIndex = first!.min.z > 1 ? 0 : 1;
    const upper = [first!, second!][upperIndex]!;
    const lower = [first!, second!][1 - upperIndex]!;
    expect(upper.volume).toBeCloseTo(64 * 42 * 13 - CYLINDER, 3);
    expectBounds(upper, { x: 0, y: 0, z: 3 }, { x: 64, y: 42, z: 16 });
    expect(lower.volume).toBeCloseTo(64 * 42 * 3, 3);
    expectBounds(lower, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 3 });
    expect(await stepShells(split.document, [ids[upperIndex]!])).toEqual({
      plain: 0,
      voids: [1]
    });
    expect(await stepShells(split.document, [ids[1 - upperIndex]!])).toEqual({
      plain: 1,
      voids: []
    });
  }, 300_000);

  it('splits at z = 8 into two halves that each open the cavity', async () => {
    const body = housing();
    const split = addSplitFeature(body.document, {
      name: 'Split',
      targetBodyId: body.bodyId,
      plane: plane(8)
    });
    const ids = [split.bodyId, split.secondBodyId];
    const halves = (await built(split.document, ids)).sort(
      (a, b) => a.min.z - b.min.z
    );
    for (const half of halves) {
      // Each keeps a 3 mm blind bore of the R3 cavity.
      expect(half.volume).toBeCloseTo(64 * 42 * 8 - Math.PI * 3 ** 2 * 3, 3);
    }
    // One below the plane and one above, each in its own fixed box.
    expectBounds(halves[0]!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 8 });
    expectBounds(halves[1]!, { x: 0, y: 0, z: 8 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(split.document, ids)).toEqual({
      plain: 2,
      voids: []
    });
  }, 300_000);

  it('splits the uncut stock into two 8 mm halves', async () => {
    const stock = stockDocument();
    const split = addSplitFeature(stock, {
      name: 'Split',
      targetBodyId: last(stock),
      plane: plane(8)
    });
    const halves = (
      await built(split.document, [split.bodyId, split.secondBodyId])
    ).sort((a, b) => a.min.z - b.min.z);
    for (const half of halves) {
      expect(half.volume).toBeCloseTo(STOCK / 2, 3);
    }
    expectBounds(halves[0]!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 8 });
    expectBounds(halves[1]!, { x: 0, y: 0, z: 8 }, { x: 64, y: 42, z: 16 });
  }, 300_000);

  it('builds the same upper body when split first and the cavity is cut after', async () => {
    const stock = stockDocument();
    const split = addSplitFeature(stock, {
      name: 'Split',
      targetBodyId: last(stock),
      plane: plane(3)
    });
    const [first, second] = await built(split.document, [
      split.bodyId,
      split.secondBodyId
    ]);
    const upperId = first!.min.z > 1 ? split.bodyId : split.secondBodyId;
    const lower = first!.min.z > 1 ? second! : first!;
    expect(lower.volume).toBeCloseTo(64 * 42 * 3, 3);

    const tooled = withCylinder(split.document);
    const cut = boolean(tooled, 'subtract', [upperId, last(tooled)]);
    const [upper] = await built(cut.document, [cut.bodyId]);
    expect(upper!.volume).toBeCloseTo(64 * 42 * 13 - CYLINDER, 3);
    expectBounds(upper!, { x: 0, y: 0, z: 3 }, { x: 64, y: 42, z: 16 });
    expect(upper!.volume + lower.volume).toBeCloseTo(STOCK - CYLINDER, 3);
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);
});

describe('#2385: trimming a body that keeps its sealed cavity whole', () => {
  // X 0–64, Y 0–42, Z 3–16 with the closed cylindrical inner shell from
  // z = 5 to 11, 34,774.354 mm³, one `BREP_WITH_VOIDS`.
  it.each([
    ['Intersect with the clip 2 mm clear of the cavity', 'intersect', 3],
    ['the equivalent Subtract', 'subtract', -29]
  ] as const)(
    'keeps the cavity whole under %s',
    async (_label, operation, z) => {
      const body = housing();
      const clipped = withClip(body.document, z);
      const trim = boolean(clipped, operation, [body.bodyId, last(clipped)]);
      const [trimmed] = await built(trim.document, [trim.bodyId]);
      expect(trimmed!.volume).toBeCloseTo(64 * 42 * 13 - CYLINDER, 3);
      expectBounds(trimmed!, { x: 0, y: 0, z: 3 }, { x: 64, y: 42, z: 16 });
      expect(await stepShells(trim.document, [trim.bodyId])).toEqual({
        plain: 0,
        voids: [1]
      });
    },
    300_000
  );

  it('clips plain stock, keeps a rectangular cavity and opens a crossed one', async () => {
    const stock = stockDocument();
    const plainClip = withClip(stock, 3);
    const plain = boolean(plainClip, 'intersect', [
      last(stock),
      last(plainClip)
    ]);
    const [slab] = await built(plain.document, [plain.bodyId]);
    expect(slab!.volume).toBeCloseTo(64 * 42 * 13, 3);
    expect(await stepShells(plain.document, [plain.bodyId])).toEqual({
      plain: 1,
      voids: []
    });

    const rectDocument = withRect(stock);
    const pocketed = boolean(rectDocument, 'subtract', [
      last(stock),
      last(rectDocument)
    ]);
    const pocketClip = withClip(pocketed.document, 3);
    const kept = boolean(pocketClip, 'intersect', [
      pocketed.bodyId,
      last(pocketClip)
    ]);
    const [retained] = await built(kept.document, [kept.bodyId]);
    expect(retained!.volume).toBeCloseTo(64 * 42 * 13 - RECT, 3);
    expectBounds(retained!, { x: 0, y: 0, z: 3 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(kept.document, [kept.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });

    // At z = 8 the clip crosses the cylindrical cavity, which opens onto the
    // new face as a 3 mm bore: no inner shell is left to carry.
    const body = housing();
    const crossing = withClip(body.document, 8);
    const opened = boolean(crossing, 'intersect', [
      body.bodyId,
      last(crossing)
    ]);
    const [half] = await built(opened.document, [opened.bodyId]);
    expect(half!.volume).toBeCloseTo(64 * 42 * 8 - Math.PI * 3 ** 2 * 3, 3);
    expect(await stepShells(opened.document, [opened.bodyId])).toEqual({
      plain: 1,
      voids: []
    });
  }, 300_000);

  it('answers a tool wholly inside the void as sharing no volume, not as a cavity', async () => {
    // A 1 mm cube at (52, 21, 7) sits inside the R3 cavity and touches no
    // material, so the intersection is nothing. With the cavity filled the
    // pair overlaps by the whole cube, which must not be read as proof that
    // the cavity is what stopped it.
    const body = housing();
    const cubed = placed(
      body.document,
      'Cube',
      { primitiveKind: 'box', dimensions: { width: 1, height: 1, depth: 1 } },
      { x: 52, y: 21, z: 7 }
    );
    const trim = boolean(cubed, 'intersect', [body.bodyId, last(cubed)]);
    const derived = await adapter.syncDocument(trim.document);
    const warnings = blocking(derived);
    expect(warnings.map((warning) => warning.kernelRefusal)).toEqual([
      {
        family: 'boolean',
        operation: 'intersect',
        category: 'invalid_input',
        code: 'empty_result'
      }
    ]);
    const sentence = plainRefusalSentence(
      warnings[0]!.message,
      warnings[0]!.kernelRefusal,
      'mm',
      'Boolean'
    );
    expect(sentence).not.toBe(BOOLEAN_SEALED_CAVITY);
    expect(sentence).toMatch(/do not overlap, so nothing would be left/);
  }, 300_000);

  it('builds when the trim comes first and the cavity is cut last', async () => {
    const stock = stockDocument();
    const clipped = withClip(stock, 3);
    const trim = boolean(clipped, 'intersect', [last(stock), last(clipped)]);
    const tooled = withCylinder(trim.document);
    const cut = boolean(tooled, 'subtract', [trim.bodyId, last(tooled)]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(64 * 42 * 13 - CYLINDER, 3);
    expectBounds(body!, { x: 0, y: 0, z: 3 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);
});

describe('#2386: Draft of an exterior wall of a body with a sealed cavity', () => {
  /** The +3° taper of the 16 mm wall moves its top edge out by this much. */
  const RUN = 16 * Math.tan((3 * Math.PI) / 180);
  /** The wedge the drafted Y = 0 wall adds: ½ · run · height · length. */
  const WEDGE = 0.5 * RUN * 16 * 64;

  async function draftFront(
    document: ProjectDocument,
    bodyId: BodyId,
    angleDeg: number
  ) {
    const derived = await adapter.syncDocument(document);
    const front = derived.bodyRepresentations[bodyId]!.topology!.faces.filter(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        (face.geometry.normal?.y ?? 0) < -0.99 &&
        // The Y = 0 exterior wall, not a cavity wall that faces the same way.
        Math.abs(face.geometry.center.y) < 1e-6
    );
    expect(front).toHaveLength(1);
    return draftBody(document, {
      name: 'Draft',
      targetBodyId: bodyId,
      faceHashes: front.map((face) => face.hash),
      ...(front.every((face) => face.reference)
        ? { faceReferences: front.map((face) => face.reference!) }
        : {}),
      pullDirection: { x: 0, y: 0, z: 1 },
      neutralPoint: { x: 0, y: 0, z: 0 },
      angleDeg
    });
  }

  // At 3° the Y = 0 wall reaches −0.838524 mm at z = 16, the base fixed,
  // the cylindrical inner shell in place: 43,267.679 mm³.
  it.each([[3], [1]])(
    'drafts the wall %i° and keeps the cavity',
    async (angleDeg) => {
      const run = 16 * Math.tan((angleDeg * Math.PI) / 180);
      const body = housing();
      const draft = await draftFront(body.document, body.bodyId, angleDeg);
      const [drafted] = await built(draft.document, [draft.bodyId]);
      expect(drafted!.volume).toBeCloseTo(
        STOCK + 0.5 * run * 16 * 64 - CYLINDER,
        3
      );
      expectBounds(drafted!, { x: 0, y: -run, z: 0 }, { x: 64, y: 42, z: 16 });
      expect(await stepShells(draft.document, [draft.bodyId])).toEqual({
        plain: 0,
        voids: [1]
      });
    },
    300_000
  );

  it('refuses a taper that reaches the cavity by naming it', async () => {
    // At −60° the wall leans 19 mm in by z = 11, past the cavity at y = 18.
    const body = housing();
    const draft = await draftFront(body.document, body.bodyId, -60);
    const derived = await refused(
      draft.document,
      'Draft',
      MODELING_CAVITY('draft_refused'),
      DRAFT_SEALED_CAVITY
    );
    // The refused Draft leaves the housing and its inner shell as they were.
    expect(
      requireExactBody(derived.bodyRepresentations[body.bodyId]!).volume
    ).toBeCloseTo(STOCK - CYLINDER, 3);
  }, 300_000);

  it('drafts the same way with two rectangular cavities', async () => {
    const stock = stockDocument();
    const rectDocument = withRect(stock);
    const second = placed(
      rectDocument,
      'Second pocket',
      { primitiveKind: 'box', dimensions: { width: 5, height: 5, depth: 4 } },
      { x: 50, y: 18, z: 6 }
    );
    const pocketed = boolean(second, 'subtract', [
      last(stock),
      last(rectDocument),
      last(second)
    ]);
    const draft = await draftFront(pocketed.document, pocketed.bodyId, 3);
    const [drafted] = await built(draft.document, [draft.bodyId]);
    expect(drafted!.volume).toBeCloseTo(STOCK + WEDGE - RECT - 100, 3);
    expect(await stepShells(draft.document, [draft.bodyId])).toEqual({
      plain: 0,
      voids: [2]
    });
  }, 300_000);

  it('drafts the plain stock, moving the top front edge out by 0.838524 mm', async () => {
    const stock = stockDocument();
    const draft = await draftFront(stock, last(stock), 3);
    const [body] = await built(draft.document, [draft.bodyId]);
    expect(RUN).toBeCloseTo(0.838524, 6);
    expect(body!.min.y).toBeCloseTo(-RUN, 5);
    expect(body!.volume).toBeCloseTo(STOCK + WEDGE, 3);
  }, 300_000);

  it('builds the same body when the draft comes first and the cavity is cut after', async () => {
    const stock = stockDocument();
    const draft = await draftFront(stock, last(stock), 3);
    const tooled = withCylinder(draft.document);
    const cut = boolean(tooled, 'subtract', [draft.bodyId, last(tooled)]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK + WEDGE - CYLINDER, 3);
    expect(body!.volume).toBeCloseTo(43267.679, 2);
    expectBounds(body!, { x: 0, y: -RUN, z: 0 }, { x: 64, y: 42, z: 16 });
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);
});

describe('a through hole drilled beside the sealed cavity', () => {
  /** An R2 × 30 cylinder through the stock at (10, 10). */
  const withHole = (document: ProjectDocument) =>
    placed(
      document,
      'Hole',
      { primitiveKind: 'cylinder', dimensions: { radius: 2, height: 30 } },
      { x: 10, y: 10, z: -5 }
    );
  const HOLE = Math.PI * 2 ** 2 * 16;

  /** The housing with the hole drilled after the cavity. */
  function drilled(): { document: ProjectDocument; bodyId: BodyId } {
    const body = housing();
    const tooled = withHole(body.document);
    return boolean(tooled, 'subtract', [body.bodyId, last(tooled)]);
  }

  // The previous pin built this body with its material right but filed the
  // cavity's three faces in the outer shell (PR #2454, esaueng/remus#2031),
  // and the exact writers refused it by name. The pin files the cavity as an
  // inner shell (esaueng/remus#2287): every exact format writes it.
  it('builds at its closed-form volume and writes one BREP_WITH_VOIDS in every exact format', async () => {
    const { document, bodyId } = drilled();
    const [body] = await built(document, [bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - CYLINDER - HOLE, 3);
    expectBounds(body!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 16 });

    expect(await stepShells(document, [bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
    const ap242 = await adapter.exportStepReport(document, [bodyId], {
      protocol: 'ap242'
    });
    expect(ap242.shellWarnings).toEqual([]);
    expect(ap242.text).toMatch(/BREP_WITH_VOIDS/);
    const whole = await adapter.exportStepBodies(document);
    expect(whole.shellWarnings).toEqual([]);
    expect(
      await adapter.exportStep(document, [bodyId], { units: 'inch' })
    ).toMatch(/BREP_WITH_VOIDS/);
    const iges = await adapter.exportIgesReport(document, [bodyId]);
    expect(iges.text).toMatch(/\b186\b/);
    expect(iges.shellWarnings).toEqual([]);
  }, 300_000);

  it('writes the mesh formats too', async () => {
    const { document, bodyId } = drilled();
    const stl = await adapter.exportStl(document, [bodyId], 0.01);
    const facets = [...stl.matchAll(/^\s*facet normal/gm)].length;
    expect(facets).toBeGreaterThan(12);
    const bytes = await adapter.exportMesh(document, [bodyId], {
      format: '3mf',
      deflection: 0.01
    });
    expect(bytes.byteLength).toBeGreaterThan(0);
  }, 300_000);

  it('is the same body in either order of the two cuts', async () => {
    const stock = stockDocument();
    const holed = withHole(stock);
    const drill = boolean(holed, 'subtract', [last(stock), last(holed)]);
    expect(await stepShells(drill.document, [drill.bodyId])).toEqual({
      plain: 1,
      voids: []
    });
    const tooled = withCylinder(drill.document);
    const cut = boolean(tooled, 'subtract', [drill.bodyId, last(tooled)]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - CYLINDER - HOLE, 3);
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);

  /** The stock with an R5 × r2 torus-shaped cavity lying flat at (30, 21, 8). */
  function ringed(): { document: ProjectDocument; bodyId: BodyId } {
    const stock = stockDocument();
    const ringDocument = placed(
      stock,
      'Ring',
      {
        primitiveKind: 'torus',
        dimensions: { majorRadius: 5, minorRadius: 2 }
      },
      { x: 30, y: 21, z: 8 }
    );
    return boolean(ringDocument, 'subtract', [
      last(stock),
      last(ringDocument)
    ]);
  }
  const TORUS = 2 * Math.PI ** 2 * 5 * 2 ** 2;

  it('builds a hole beside a torus-shaped cavity and writes the cavity as a void', async () => {
    // Refused for the cavity through Remus 2026.1.210, where a torus face
    // was outside the shell reading esaueng/remus#2287 added. Remus c1aa1cd
    // (esaueng/remus#2319) keeps the torus as an inner shell of its own.
    const ring = ringed();
    const [hollow] = await built(ring.document, [ring.bodyId]);
    expect(hollow!.volume).toBeCloseTo(STOCK - TORUS, 3);
    const tooled = withHole(ring.document);
    const cut = boolean(tooled, 'subtract', [ring.bodyId, last(tooled)]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - TORUS - HOLE, 3);
    expectBounds(body!, { x: 0, y: 0, z: 0 }, { x: 64, y: 42, z: 16 });
    // The R2 hole about (10, 10) and the cavity's r2 tube about the R5 ring
    // at (30, 21, 8): void 1.5 mm from either axis, material 2.5 mm from
    // the hole's, so a hole or cavity moved off its axis fails here.
    expect(
      await sidesOf(cut.document, cut.bodyId, [
        [8.5, 10, 8],
        [11.5, 10, 8],
        [10, 8.5, 8],
        [7.5, 10, 8],
        [12.5, 10, 8],
        [10, 12.5, 8],
        [35, 21, 8],
        [25, 21, 9.5],
        [35, 21, 10.5],
        [30, 21, 8]
      ])
    ).toEqual([
      'outside',
      'outside',
      'outside',
      'inside',
      'inside',
      'inside',
      'outside',
      'outside',
      'inside',
      'inside'
    ]);
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
  }, 300_000);

  it('names the cavity where a pocket cutting a torus-shaped cavity still refuses', async () => {
    // A 10 × 10 pocket down to z = 9 over a quarter of the ring: its floor
    // cuts the torus face, which the kernel cannot split (it refuses the
    // same pocket on a plain torus), and the same pocket builds in the
    // filled stock, so the cavity is what the engine cannot carry.
    const ring = ringed();
    const tooled = placed(
      ring.document,
      'Pocket',
      { primitiveKind: 'box', dimensions: { width: 10, height: 10, depth: 10 } },
      { x: 30, y: 21, z: 9 }
    );
    const cut = boolean(tooled, 'subtract', [ring.bodyId, last(tooled)]);
    const derived = await refused(
      cut.document,
      'Boolean',
      BOOLEAN_CAVITY('cut'),
      BOOLEAN_SEALED_CAVITY
    );
    // The refused operation leaves the ringed stock as it was.
    expect(
      requireExactBody(derived.bodyRepresentations[ring.bodyId]!).volume
    ).toBeCloseTo(STOCK - TORUS, 3);
  }, 300_000);

  it('still writes the bodies whose shells are whole', async () => {
    // The same hole beside a rectangular cavity, which the kernel files as
    // an inner shell: one BREP_WITH_VOIDS, and an IGES file.
    const stock = stockDocument();
    const rectDocument = withRect(stock);
    const pocketed = boolean(rectDocument, 'subtract', [
      last(stock),
      last(rectDocument)
    ]);
    const tooled = withHole(pocketed.document);
    const cut = boolean(tooled, 'subtract', [pocketed.bodyId, last(tooled)]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - RECT - HOLE, 3);
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
    expect(await adapter.exportIges(cut.document, [cut.bodyId])).toMatch(
      /\b186\b/
    );
    // And the cavity on its own, in IGES as in STEP above.
    const alone = housing();
    expect(await adapter.exportIges(alone.document, [alone.bodyId])).toMatch(
      /\b186\b/
    );
    // None of them has anything said about its shell.
    expect(
      (await adapter.exportStepReport(cut.document, [cut.bodyId])).shellWarnings
    ).toEqual([]);
    expect(
      (await adapter.exportIgesReport(alone.document, [alone.bodyId]))
        .shellWarnings
    ).toEqual([]);
  }, 300_000);

  // Review round 2: the check read single-precision mesh positions, which
  // hold a point 80 km out to 8 mm. 80 km out the body is still sound and
  // both writers emit its void.
  it('writes the same body 80 km from the origin', async () => {
    const body = drilled();
    const far = transformBody(body.document, {
      name: 'Move far',
      targetBodyId: body.bodyId,
      translation: { x: 8e7, y: 8e7, z: 8e7 }
    }).document;
    // Read without `built`: the display mesh is single precision, which
    // is not this test's subject and does not close at this distance.
    const derived = await adapter.syncDocument(far);
    expect(blocking(derived).map((warning) => warning.message)).toEqual([]);
    const moved = derived.bodyRepresentations[body.bodyId]!;
    expect(moved.exportableStep).toBe(true);
    expect(moved.volume).toBeCloseTo(STOCK - CYLINDER - HOLE, 2);
    expectBounds(
      { volume: moved.volume, min: moved.bbox.min, max: moved.bbox.max },
      { x: 8e7, y: 8e7, z: 8e7 },
      { x: 8e7 + 64, y: 8e7 + 42, z: 8e7 + 16 }
    );
    expect(await stepShells(far, [body.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
    const iges = await adapter.exportIgesReport(far, [body.bodyId]);
    expect(iges.text).toMatch(/\b186\b/);
    expect(iges.shellWarnings).toEqual([]);
  }, 300_000);
});

describe('an outer shell in separate parts that holds no sealed cavity', () => {
  type Point = [number, number, number];
  /** The twelve outward triangles of a cube of side `size` at `origin`. */
  function cube(origin: Point, size: number): Point[][] {
    const at = (i: number, j: number, k: number): Point => [
      origin[0] + i * size,
      origin[1] + j * size,
      origin[2] + k * size
    ];
    const quad = (a: Point, b: Point, c: Point, d: Point): Point[][] => [
      [a, b, c],
      [a, c, d]
    ];
    return [
      ...quad(at(0, 0, 0), at(0, 1, 0), at(1, 1, 0), at(1, 0, 0)),
      ...quad(at(0, 0, 1), at(1, 0, 1), at(1, 1, 1), at(0, 1, 1)),
      ...quad(at(0, 0, 0), at(1, 0, 0), at(1, 0, 1), at(0, 0, 1)),
      ...quad(at(0, 1, 0), at(0, 1, 1), at(1, 1, 1), at(1, 1, 0)),
      ...quad(at(0, 0, 0), at(0, 0, 1), at(0, 1, 1), at(0, 1, 0)),
      ...quad(at(1, 0, 0), at(1, 1, 0), at(1, 1, 1), at(1, 0, 1))
    ];
  }
  /** A mesh file's triangles, imported as one body (into `base`). */
  function meshBody(
    name: string,
    triangles: Point[][],
    base: ProjectDocument = createProjectDocument('Mesh shells', user)
  ): { document: ProjectDocument; bodyId: BodyId } {
    return importMeshBody(base, {
      name,
      artifactId: `artifact_${name.toLowerCase().replace(/\W+/g, '_')}`,
      sourceName: `${name}.stl`,
      triangleCount: triangles.length,
      vertices: triangles.flat(2),
      indices: triangles.flatMap((_, index) => [
        index * 3,
        index * 3 + 1,
        index * 3 + 2
      ])
    });
  }
  const WARNING = (format: 'STEP' | 'IGES', name: string) =>
    `"${name}" was written to the ${format} file with an outer surface in separate parts that share no edge, where an exact ${format} solid is expected to hold one connected shell. Some programs may repair or reject it.`;
  const closedShells = (step: string): number =>
    [...step.matchAll(/=\s*CLOSED_SHELL\s*\(/g)].length;

  // Review round 2: a mesh file with two objects becomes one solid whose
  // outer shell is two lumps. It is a sound solid and was exported without
  // a word, as one CLOSED_SHELL in two face sets. It is still written; the
  // export now names the body.
  it('writes two lumps in one shell and warns by naming the body', async () => {
    const { document, bodyId } = meshBody('Twin Cubes', [
      ...cube([0, 0, 0], 1),
      ...cube([5, 5, 5], 1)
    ]);
    const [body] = await built(document, [bodyId]);
    expect(body!.volume).toBeCloseTo(2, 6);

    // The header stamps the export time to the second, so two exports only
    // match byte for byte when they share one fixed timestamp.
    const metadata = { timestamp: '2026-01-01T00:00:00Z' };
    const step = await adapter.exportStepReport(document, [bodyId], metadata);
    expect(closedShells(step.text)).toBe(1);
    expect(step.shellWarnings).toEqual([WARNING('STEP', 'Twin Cubes')]);
    expect(step.warnings).toEqual([]);
    expect(await adapter.exportStep(document, [bodyId], metadata)).toBe(
      step.text
    );

    const whole = await adapter.exportStepBodies(document);
    expect(whole.bodies).toEqual([{ bodyId, solidCount: 1 }]);
    expect(whole.shellWarnings).toEqual([WARNING('STEP', 'Twin Cubes')]);

    const iges = await adapter.exportIgesReport(document, [bodyId]);
    expect(iges.text).toMatch(/\b186\b/);
    expect(iges.shellWarnings).toEqual([WARNING('IGES', 'Twin Cubes')]);
    expect(await adapter.exportIges(document, [bodyId])).toMatch(/\b186\b/);
  }, 300_000);

  // Review round 2: a 20 mm cube with one more facet that touches nothing
  // and faces down. The facet encloses no volume; it was read as a negative
  // one and the body refused as holding a sealed cavity.
  it('does not refuse a cube with a loose facet as a sealed cavity', async () => {
    const { document, bodyId } = meshBody('Scan', [
      ...cube([0, 0, 0], 20),
      [
        [30, 0, 5],
        [30, 5, 5],
        [35, 0, 5]
      ]
    ]);
    const derived = await adapter.syncDocument(document);
    expect(blocking(derived).map((warning) => warning.message)).toEqual([]);
    expect(derived.bodyRepresentations[bodyId]?.exportableStep).toBe(true);

    const step = await adapter.exportStepReport(document, [bodyId]);
    expect(closedShells(step.text)).toBe(1);
    expect(step.shellWarnings).toEqual([WARNING('STEP', 'Scan')]);
    const iges = await adapter.exportIgesReport(document, [bodyId]);
    expect(iges.shellWarnings).toEqual([WARNING('IGES', 'Scan')]);
  }, 300_000);

  /**
   * `triangles` as an exact STEP part imported into `base`: the mesh body's
   * own STEP file read back, so a mesh's lumps become one exact solid.
   */
  async function stepPart(
    name: string,
    triangles: Point[][],
    base: ProjectDocument
  ): Promise<{ document: ProjectDocument; bodyId: BodyId }> {
    const mesh = meshBody(name, triangles);
    return importStepBody(base, {
      name,
      artifactId: `artifact_step_${name.toLowerCase().replace(/\W+/g, '_')}`,
      sourceName: `${name}.step`,
      stepText: await adapter.exportStep(mesh.document, [mesh.bodyId])
    });
  }

  // On the previous pin a STEP part of two cubes in one shell, cut from the
  // stock as one tool while both lie strictly inside it, became ONE inner
  // shell of twelve faces in two sets, listed in STEP as one void
  // CLOSED_SHELL that is not connected. The pin cuts one inner shell per
  // lump of the tool (esaueng/remus#2287): two voids, nothing said.
  it('writes two cavities cut as one tool as two voids', async () => {
    const stock = stockDocument();
    const part = await stepPart(
      'Twin Cubes',
      [...cube([10, 10, 5], 1), ...cube([15, 15, 10], 1)],
      stock
    );
    const cut = boolean(part.document, 'subtract', [last(stock), part.bodyId]);
    const [body] = await built(cut.document, [cut.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - 2, 6);
    expect(await stepShells(cut.document, [cut.bodyId])).toEqual({
      plain: 0,
      voids: [2]
    });
    expect(
      (await adapter.exportStepReport(cut.document, [cut.bodyId])).shellWarnings
    ).toEqual([]);
    expect(
      (await adapter.exportIgesReport(cut.document, [cut.bodyId])).shellWarnings
    ).toEqual([]);

    // The same cubes cut one at a time: two inner shells, nothing said.
    const first = await stepPart('First Cube', cube([10, 10, 5], 1), stock);
    const second = await stepPart(
      'Second Cube',
      cube([15, 15, 10], 1),
      first.document
    );
    const once = boolean(second.document, 'subtract', [
      last(stock),
      first.bodyId,
      second.bodyId
    ]);
    const [apart] = await built(once.document, [once.bodyId]);
    expect(apart!.volume).toBeCloseTo(STOCK - 2, 6);
    expect(await stepShells(once.document, [once.bodyId])).toEqual({
      plain: 0,
      voids: [2]
    });
    expect(
      (await adapter.exportStepReport(once.document, [once.bodyId]))
        .shellWarnings
    ).toEqual([]);
  }, 300_000);

  /**
   * `step` with the void shells of its `BREP_WITH_VOIDS` listed as ONE
   * `CLOSED_SHELL`, as a file from another program may list separate
   * cavities: the first void's shell takes every other void's faces, and the
   * solid lists that void alone.
   */
  function voidsInOneShell(step: string): string {
    const solid =
      /^(#\d+\s*=\s*BREP_WITH_VOIDS\s*\([^,]*,\s*#\d+\s*,\s*\()([^)]*)\)/m.exec(
        step
      );
    expect(solid, 'a solid with voids').not.toBeNull();
    const voids = solid![2]!.split(',').map((ref) => ref.trim());
    expect(voids.length).toBeGreaterThan(1);
    const shellOf = (ref: string): string =>
      new RegExp(
        `^${ref}\\s*=\\s*ORIENTED_CLOSED_SHELL\\s*\\([^,]*,\\s*\\*\\s*,\\s*(#\\d+)`,
        'm'
      ).exec(step)![1]!;
    const listOf = (shell: string) =>
      new RegExp(
        `^(${shell}\\s*=\\s*CLOSED_SHELL\\s*\\([^,]*,\\s*\\()([^)]*)\\)`,
        'm'
      );
    const [first, ...rest] = voids.map(shellOf);
    const faces = rest.map((shell) => listOf(shell).exec(step)![2]!);
    return step
      .replace(
        listOf(first!),
        (_match, head: string, own: string) =>
          `${head}${[own, ...faces].join(', ')})`
      )
      .replace(solid![0], `${solid![1]}${voids[0]})`);
  }

  // A STEP file that lists two cavities as one void shell still reaches the
  // check: the material is right and each part faces into its own void, so
  // the body is written and named.
  it('warns for separate cavities a STEP file lists as one inner shell', async () => {
    const stock = stockDocument();
    const first = placed(
      stock,
      'First Cube',
      { primitiveKind: 'box', dimensions: { width: 1, height: 1, depth: 1 } },
      { x: 10, y: 10, z: 5 }
    );
    const second = placed(
      first,
      'Second Cube',
      { primitiveKind: 'box', dimensions: { width: 1, height: 1, depth: 1 } },
      { x: 15, y: 15, z: 10 }
    );
    const cut = boolean(second, 'subtract', [
      last(stock),
      last(first),
      last(second)
    ]);
    const merged = importStepBody(createProjectDocument('Merged', user), {
      name: 'Housing',
      artifactId: 'sealed-cavity-merged-voids',
      sourceName: 'merged-voids.step',
      stepText: voidsInOneShell(
        await adapter.exportStep(cut.document, [cut.bodyId])
      )
    });
    const [body] = await built(merged.document, [merged.bodyId]);
    expect(body!.volume).toBeCloseTo(STOCK - 2, 6);
    const CAVITY = (format: 'STEP' | 'IGES') =>
      `"Housing" was written to the ${format} file with separate internal cavities recorded as one inner surface whose parts share no edge, where an exact ${format} solid is expected to hold one connected shell per cavity. Some programs may repair or reject it.`;
    const step = await adapter.exportStepReport(merged.document, [
      merged.bodyId
    ]);
    expect(step.shellWarnings).toEqual([CAVITY('STEP')]);
    expect(await stepShells(merged.document, [merged.bodyId])).toEqual({
      plain: 0,
      voids: [1]
    });
    const iges = await adapter.exportIgesReport(merged.document, [
      merged.bodyId
    ]);
    expect(iges.shellWarnings).toEqual([CAVITY('IGES')]);
  }, 300_000);

  it('still refuses a hollow mesh whose void is a closed part of the outer shell', async () => {
    const inward = cube([5, 5, 5], 10).map(([a, b, c]) => [a!, c!, b!]);
    const { document, bodyId } = meshBody('Hollow', [
      ...cube([0, 0, 0], 20),
      ...inward
    ]);
    const [body] = await built(document, [bodyId]);
    expect(body!.volume).toBeCloseTo(20 ** 3 - 10 ** 3, 6);
    // Every exact writer refuses it by name: the selected body, the whole
    // model, AP242, inch units and IGES.
    const REFUSAL = (format: 'STEP' | 'IGES') =>
      `${format} export refused: "Hollow" has a sealed internal cavity that the exact modeling engine recorded as a loose part of the outer surface, which an exact ${format} file cannot describe. Export "Hollow" as a mesh (STL or 3MF) instead, or remove the cavity before exporting.`;
    await expect(adapter.exportStep(document, [bodyId])).rejects.toThrow(
      REFUSAL('STEP')
    );
    await expect(
      adapter.exportStepReport(document, [bodyId], { protocol: 'ap242' })
    ).rejects.toThrow(REFUSAL('STEP'));
    await expect(adapter.exportStepBodies(document)).rejects.toThrow(
      REFUSAL('STEP')
    );
    await expect(
      adapter.exportStep(document, [bodyId], { units: 'inch' })
    ).rejects.toThrow(REFUSAL('STEP'));
    await expect(adapter.exportIges(document, [bodyId])).rejects.toThrow(
      REFUSAL('IGES')
    );
    // The mesh formats the refusal points to are written.
    const stl = await adapter.exportStl(document, [bodyId], 0.01);
    expect([...stl.matchAll(/^\s*facet normal/gm)].length).toBe(24);
    const bytes = await adapter.exportMesh(document, [bodyId], {
      format: '3mf',
      deflection: 0.01
    });
    expect(bytes.byteLength).toBeGreaterThan(0);

    // Review round 2: single-precision positions lost the cavity's sign
    // 80 km out, and both writers emitted the disconnected shell.
    const far = transformBody(document, {
      name: 'Move far',
      targetBodyId: bodyId,
      translation: { x: 8e7, y: 8e7, z: 8e7 }
    }).document;
    const derived = await adapter.syncDocument(far);
    expect(blocking(derived).map((warning) => warning.message)).toEqual([]);
    expect(derived.bodyRepresentations[bodyId]!.volume).toBeCloseTo(
      20 ** 3 - 10 ** 3,
      2
    );
    await expect(adapter.exportStep(far, [bodyId])).rejects.toThrow(
      REFUSAL('STEP')
    );
    await expect(adapter.exportStepBodies(far)).rejects.toThrow(
      REFUSAL('STEP')
    );
    await expect(adapter.exportIges(far, [bodyId])).rejects.toThrow(
      REFUSAL('IGES')
    );
  }, 300_000);
});
