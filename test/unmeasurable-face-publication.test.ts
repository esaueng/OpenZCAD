import { readFileSync } from 'node:fs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createBodyFeatureIds,
  createProjectDocument,
  importStepBody,
  transformBody,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import { cancelledBuildRefusal } from '../packages/kernel-adapter/src/exact-cancellation';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';

/**
 * Remus refuses to measure a torus face whose hole winds a whole turn of the
 * tube or the ring ("unresolved torus band: a hole winds a period",
 * esaueng/remus#2854). It used to publish a wrong area there. One such face
 * made the whole document fail to open. It is now published without
 * geometry, and everything else in the document as before.
 *
 * Areas and volumes asserted here are closed forms, not kernel readings. The
 * two unmeasured torus faces have the areas 369.464 (the issue-1244 pair,
 * the sum of its two parts) and 414.523 less the boss's footprint (half the
 * ring): a kernel that measures them should be held to those here.
 */

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/issue-1244/${name}`, import.meta.url),
    'utf8'
  );
/** Closed-form torus ∩ holed block (test/fixtures/issue-1244/README.md). */
const INTERSECTION_VOLUME = 570.78893;
/** 4π²Rr of the whole R 7, r 3 torus. */
const TORUS_AREA = 4 * Math.PI ** 2 * 7 * 3;

let adapter: ExactKernelAdapter;
beforeAll(() => {
  // Load the module outside the first test's time.
  return createExactKernelAdapter().then((first) => first.dispose());
});
beforeEach(async () => {
  adapter = await createExactKernelAdapter();
});
afterEach(() => {
  vi.restoreAllMocks();
  adapter.dispose();
});

type PrimitiveInput = Parameters<typeof addPrimitiveFeature>[1];

function primitive(
  document: ProjectDocument,
  input: Pick<PrimitiveInput, 'name' | 'primitiveKind' | 'dimensions'>,
  translation?: { x: number; y: number; z: number }
): { document: ProjectDocument; bodyId: BodyId } {
  const ids = createBodyFeatureIds();
  const added = addPrimitiveFeature(document, { ...input, ids });
  return translation
    ? transformBody(added, {
        name: `Move ${input.name}`,
        targetBodyId: ids.bodyId,
        translation
      })
    : { document: added, bodyId: ids.bodyId };
}

/** A 5 mm box standing clear of everything else. */
function withBystander(name: string) {
  return primitive(
    createProjectDocument(name, toUserId('user_unmeasurable_face')),
    {
      name: 'Bystander',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 5 }
    },
    { x: 40, y: 0, z: 0 }
  );
}

/** The issue-1244 pair, before and after the Intersect that merges it. */
function torusInBlock() {
  const bystander = withBystander('Torus in block');
  const torus = importStepBody(bystander.document, {
    name: 'Torus',
    artifactId: 'torus',
    sourceName: 'torus.step',
    stepText: fixture('torus.step')
  });
  const block = importStepBody(torus.document, {
    name: 'Block',
    artifactId: 'block',
    sourceName: 'holed-block.step',
    stepText: fixture('holed-block.step')
  });
  const common = booleanBodies(block.document, {
    name: 'Common',
    operation: 'intersect',
    targetBodyIds: [torus.bodyId, block.bodyId]
  });
  return {
    boxId: bystander.bodyId,
    torusId: torus.bodyId,
    before: block.document,
    after: common.document,
    bodyId: common.bodyId
  };
}

/** Half a ring with a round boss (r 1, top at z 11) standing on it. */
function halfRingWithBoss() {
  const bystander = withBystander('Half ring with boss');
  const ring = primitive(bystander.document, {
    name: 'Ring',
    primitiveKind: 'torus',
    dimensions: { majorRadius: 7, minorRadius: 3 }
  });
  const space = primitive(
    ring.document,
    {
      name: 'Half space',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 40, depth: 10 }
    },
    { x: 0, y: -20, z: -5 }
  );
  const half = booleanBodies(space.document, {
    name: 'Half ring',
    operation: 'intersect',
    targetBodyIds: [ring.bodyId, space.bodyId]
  });
  const boss = primitive(
    half.document,
    {
      name: 'Boss',
      primitiveKind: 'cylinder',
      dimensions: { radius: 1, height: 10 }
    },
    { x: 6.5, y: 2, z: 1 }
  );
  const joined = booleanBodies(boss.document, {
    name: 'Boss union',
    operation: 'union',
    targetBodyIds: [half.bodyId, boss.bodyId]
  });
  return {
    boxId: bystander.bodyId,
    document: joined.document,
    bodyId: joined.bodyId
  };
}

const facesOf = (body: BodyRepresentation | undefined): FaceTopology[] =>
  body?.topology?.faces ?? [];
const areasOf = (body: BodyRepresentation | undefined, surfaceType: string) =>
  facesOf(body)
    .filter((face) => face.geometry?.surfaceType === surfaceType)
    .map((face) => face.geometry!.area)
    .sort((a, b) => a - b);

function expectWholeBox(body: BodyRepresentation | undefined) {
  expect(body?.volume).toBeCloseTo(125, 9);
  expect(body?.volumeUnavailable).toBeUndefined();
  const areas = areasOf(body, 'plane');
  expect(areas).toHaveLength(6);
  for (const area of areas) expect(area).toBeCloseTo(25, 9);
}

/** Exactly one face has no geometry, and it is still drawn and named. */
function expectOneUnmeasured(
  body: BodyRepresentation | undefined,
  faces: number
) {
  expect(facesOf(body)).toHaveLength(faces);
  const unmeasured = facesOf(body).filter((face) => !face.geometry);
  expect(unmeasured).toHaveLength(1);
  expect(unmeasured[0]!.triangleCount).toBeGreaterThan(0);
  expect(unmeasured[0]!.hash).toBeGreaterThan(0);
  for (const face of facesOf(body))
    if (face.geometry) {
      expect(face.geometry.surfaceType).not.toBe('torus');
      expect(face.geometry.area).toBeGreaterThan(0);
    }
}

function expectTorusInBlock(
  derived: {
    bodyRepresentations: Record<BodyId, BodyRepresentation>;
    warnings: string[];
  },
  model: ReturnType<typeof torusInBlock>
) {
  expect(derived.warnings).toEqual([]);
  expectWholeBox(derived.bodyRepresentations[model.boxId]);
  const body = derived.bodyRepresentations[model.bodyId];
  expectOneUnmeasured(body, 6);
  expect(areasOf(body, 'plane')).toHaveLength(4);
  expect(areasOf(body, 'cylinder')).toHaveLength(1);
  // The kernel does measure this solid, so its volume is published as usual.
  expect(body?.volumeUnavailable).toBeUndefined();
  expect(
    Math.abs(body!.volume - INTERSECTION_VOLUME) / INTERSECTION_VOLUME
  ).toBeLessThan(2e-4);
}

describe('a face the kernel refuses to measure', () => {
  it('is published without geometry, on a fresh sync and a cold reload', async () => {
    const model = torusInBlock();
    expectTorusInBlock(await adapter.syncDocument(model.after), model);

    const reloaded = await createExactKernelAdapter();
    try {
      const saved = JSON.parse(
        JSON.stringify(withoutDerivedProjection(model.after))
      ) as ProjectDocument;
      expectTorusInBlock(await reloaded.syncDocument(saved), model);
    } finally {
      reloaded.dispose();
    }
  }, 60_000);

  it('survives a session restored from its snapshot', async () => {
    const model = torusInBlock();
    const options = { lineageDemand: [] as BodyId[] };
    const sync = (target: ExactKernelAdapter, extra = {}) =>
      target.syncDocument(model.after, undefined, undefined, undefined, {
        ...options,
        ...extra
      });
    await sync(adapter);
    const session = await adapter.captureHistorySession!(model.after);
    expect(session).not.toBeNull();
    const restores: (string | null | undefined)[] = [];
    const reopened = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => restores.push(event.sessionRestore)
    });
    try {
      expectTorusInBlock(
        await sync(reopened, { persistedSession: structuredClone(session!) }),
        model
      );
      expect(restores[0]).toBe('restored');
    } finally {
      reopened.dispose();
    }
  }, 60_000);

  it('gets its geometry back once the face can be measured', async () => {
    const model = torusInBlock();
    const torusArea = async () => {
      const derived = await adapter.syncDocument(model.before);
      return areasOf(derived.bodyRepresentations[model.torusId], 'torus');
    };
    const [first] = await torusArea();
    expect(first).toBeCloseTo(TORUS_AREA, 6);
    // Unmeasured twice: nothing is remembered as this face's measurement.
    expectTorusInBlock(await adapter.syncDocument(model.after), model);
    expectTorusInBlock(await adapter.syncDocument(model.after), model);
    expect(await torusArea()).toEqual([first]);
  }, 60_000);

  it('is measured by a later rebuild when only the refusal went away', async () => {
    const model = torusInBlock();
    const measure = RemusKernel.prototype.faceArea;
    expectTorusInBlock(await adapter.syncDocument(model.after), model);
    // Stands in for a kernel that learned this face: its area is the
    // independent value, returned only where the kernel still refuses.
    vi.spyOn(RemusKernel.prototype, 'faceArea').mockImplementation(function (
      this: RemusKernel,
      face,
      deflection
    ) {
      try {
        return measure.call(this, face, deflection);
      } catch {
        return 369.464;
      }
    });
    const moved = transformBody(model.after, {
      name: 'Lift',
      targetBodyId: model.bodyId,
      translation: { x: 0, y: 0, z: 1 }
    });
    const derived = await adapter.syncDocument(moved.document);
    const body = derived.bodyRepresentations[moved.bodyId];
    expect(areasOf(body, 'torus')).toEqual([369.464]);
    expect(facesOf(body).every((face) => face.geometry)).toBe(true);
  }, 60_000);

  it('is shown by a geometry preview too', async () => {
    const model = torusInBlock();
    const preview = await adapter.previewGeometry(model.after);
    const faces =
      preview.bodyRepresentations[model.bodyId]?.topology?.faces ?? [];
    expect(faces.filter((face) => !face.geometry)).toHaveLength(1);
    expect(faces).toHaveLength(6);
  }, 60_000);
});

describe('a body the kernel refuses to integrate', () => {
  it('opens with its volume marked unavailable, never estimated', async () => {
    const model = halfRingWithBoss();
    for (const target of [adapter, await createExactKernelAdapter()]) {
      const derived = await target.syncDocument(model.document);
      if (target !== adapter) target.dispose();
      expectWholeBox(derived.bodyRepresentations[model.boxId]);
      const body = derived.bodyRepresentations[model.bodyId];
      expectOneUnmeasured(body, 5);
      // The two cut ends of the ring (πr²), the boss's top and nothing else.
      const planes = areasOf(body, 'plane');
      expect(planes).toHaveLength(3);
      expect(planes[0]).toBeCloseTo(Math.PI, 6);
      expect(planes[1]).toBeCloseTo(9 * Math.PI, 6);
      expect(planes[2]).toBeCloseTo(9 * Math.PI, 6);
      expect(body!.volumeUnavailable).toBe(true);
      expect(body!.volume).toBe(0);
      expect(body!.massProperties).toBeUndefined();
      // The union gate still refuses this result, as it did before.
      expect(derived.featureWarnings).toHaveLength(1);
      expect(derived.featureWarnings![0]!.kind).toBe('refusal');
      expect(derived.featureWarnings![0]!.message).toContain('Boss union');
    }
  }, 60_000);
});

describe('a failure that is not a refusal to measure', () => {
  const failures: [string, () => Error][] = [
    ['a WASM trap', () => new WebAssembly.RuntimeError('unreachable')],
    [
      'a trap that quotes the refusal',
      () =>
        new WebAssembly.RuntimeError(
          'check: integration did not converge: unresolved torus band'
        )
    ],
    ['a cancelled build', () => cancelledBuildRefusal()],
    [
      'an invalid face handle',
      () => new Error('invalid face handle: index 999999 is out of bounds')
    ],
    ['a freed kernel', () => new Error('null pointer passed to rust')]
  ];

  for (const [name, failure] of failures)
    it(`fails the sync from a face or a volume: ${name}`, async () => {
      const { document } = withBystander('Failing kernel');
      for (const method of ['faceArea', 'volume'] as const) {
        const thrown = failure();
        const spy = vi
          .spyOn(RemusKernel.prototype, method)
          .mockImplementation(() => {
            throw thrown;
          });
        const target = await createExactKernelAdapter();
        await expect(target.syncDocument(document)).rejects.toThrow(
          thrown.message
        );
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
        target.dispose();
      }
    });
});
