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
import {
  formatMeasurement,
  measurementsToCsv,
  measurementsToText,
  refreshMeasurements,
  type Measurement
} from '../apps/web/src/lib/measurements';
import { cancelledBuildRefusal } from '../packages/kernel-adapter/src/exact-cancellation';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';

/**
 * Remus can refuse to measure a face ("unresolved torus band: a hole winds a
 * period", esaueng/remus#2854). One such face made the whole document fail to
 * open. It is now published without geometry, and everything else in the
 * document as before.
 *
 * Since 2026.3.54 Remus measures the torus face that taught us this, so the
 * tests of a refusal stand one in for it ({@link refuseCutTorus}), and its
 * area is held to the integral over the torus of the points inside the block
 * and outside its hole. Areas and volumes asserted here are closed forms or
 * such integrals, not kernel readings.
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
/** Of that, the part inside the block and outside its hole. */
const CUT_TORUS_AREA = 369.464;

/** Refuses the torus face the block cut, in the kernel's own words. */
function refuseCutTorus() {
  const measure = RemusKernel.prototype.faceArea;
  return vi
    .spyOn(RemusKernel.prototype, 'faceArea')
    .mockImplementation(function (this: RemusKernel, face, deflection) {
      const area = measure.call(this, face, deflection);
      if (
        this.getSurfaceType(face) === 'torus' &&
        Math.abs(area - TORUS_AREA) > 1e-3
      ) {
        throw new Error(
          'check: integration did not converge: unresolved torus band: a hole winds a period'
        );
      }
      return area;
    });
}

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

const facesOf = (body: BodyRepresentation | undefined): FaceTopology[] =>
  body?.topology?.faces ?? [];
const areasOf = (body: BodyRepresentation | undefined, surfaceType: string) =>
  facesOf(body)
    .filter((face) => face.geometry?.surfaceType === surfaceType)
    .map((face) => face.geometry!.area)
    .sort((a, b) => a - b);

function expectWholeBox(body: BodyRepresentation | undefined) {
  expect(body?.volume).toBeCloseTo(125, 9);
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
  // The kernel does measure this solid: its volume is published as usual.
  expect(
    Math.abs(body!.volume - INTERSECTION_VOLUME) / INTERSECTION_VOLUME
  ).toBeLessThan(2e-4);
}

it('measures the torus face the block cut', async () => {
  const model = torusInBlock();
  const derived = await adapter.syncDocument(model.after);
  expect(derived.warnings).toEqual([]);
  const body = derived.bodyRepresentations[model.bodyId];
  expect(facesOf(body)).toHaveLength(6);
  expect(facesOf(body).every((face) => face.geometry)).toBe(true);
  const [area, ...others] = areasOf(body, 'torus');
  expect(others).toEqual([]);
  expect(area).toBeCloseTo(CUT_TORUS_AREA, 3);
}, 60_000);

describe('a face the kernel refuses to measure', () => {
  let refusal: ReturnType<typeof refuseCutTorus>;
  beforeEach(() => {
    refusal = refuseCutTorus();
  });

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
    expectTorusInBlock(await adapter.syncDocument(model.after), model);
    refusal.mockRestore();
    const moved = transformBody(model.after, {
      name: 'Lift',
      targetBodyId: model.bodyId,
      translation: { x: 0, y: 0, z: 1 }
    });
    const derived = await adapter.syncDocument(moved.document);
    const body = derived.bodyRepresentations[moved.bodyId];
    const areas = areasOf(body, 'torus');
    expect(areas).toHaveLength(1);
    expect(areas[0]).toBeCloseTo(CUT_TORUS_AREA, 3);
    expect(facesOf(body).every((face) => face.geometry)).toBe(true);
  }, 60_000);

  it('hides an area saved for it under the hash an older kernel gave it', async () => {
    const model = torusInBlock();
    const derived = await adapter.syncDocument(model.after);
    const body = derived.bodyRepresentations[model.bodyId]!;
    // The row Remus 2026.3.33 saved: its hash for this face, its wrong area.
    const hash = 1487550861;
    expect(facesOf(body).map((face) => face.hash)).not.toContain(hash);
    const saved: Measurement = {
      id: 'area:torus',
      kind: 'face-area',
      label: 'Torus face',
      targets: [
        {
          bodyId: model.bodyId,
          bodyName: body.name,
          kind: 'face',
          topologyId: `face:${hash}`,
          hash,
          label: 'Torus face',
          semantic: 'face-center',
          quality: 'exact-kernel'
        }
      ],
      result: { value: 169.18292498432876, dimension: 'area' },
      quality: 'exact-kernel',
      status: 'current',
      sourceRevision: model.after.version,
      sourceUnit: 'mm',
      visible: true
    };
    const [row] = refreshMeasurements([saved], [body], model.after.version, {
      force: true
    });
    expect(row).toMatchObject({
      status: 'unresolved',
      reason: 'not-found',
      result: saved.result
    });
    const display = {
      unit: 'mm',
      precision: 2,
      radialDisplay: 'diameter'
    } as const;
    expect(formatMeasurement(row!, display).value).toBe('Unavailable');
    expect(measurementsToText([row!], display)).not.toContain('169.18');
    expect(measurementsToCsv([row!], display)).not.toContain('169.18');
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
    it(`still fails the sync: ${name}`, async () => {
      const { document } = withBystander('Failing kernel');
      const thrown = failure();
      const spy = vi
        .spyOn(RemusKernel.prototype, 'faceArea')
        .mockImplementation(() => {
          throw thrown;
        });
      await expect(adapter.syncDocument(document)).rejects.toThrow(
        thrown.message
      );
      expect(spy).toHaveBeenCalled();
    });
});
