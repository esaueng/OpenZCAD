import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder,
  shellBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DerivedState,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { expectPassedThrough } from './support/failed-pass-through';

/**
 * Issue #2153: an 84 x 56 x 30 box opened through its top took a 14.9 mm
 * wall and refused 16 mm as "oversized for the target solid's minimum
 * extent".
 *
 * The adapter refused before the kernel was asked, on a rule for a closed
 * body: twice the wall must fit the thinnest extent. With the top open the
 * floor is the only wall along the height, so 16 mm leaves a 52 x 24 pocket
 * 14 mm deep, which is the box less a 52 x 24 x 14 block: 123,648 mm³. The
 * rule now counts a wall only on a side no opened face faces, and the kernel
 * builds the tray. It still refuses a wall that the walls left standing
 * cannot fit: both side walls at 28 mm, or the floor and the top together
 * when a side is opened instead.
 */

const user = toUserId('user_shell_open_face_wall_limit');
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;
const BOX = 84 * 56 * 30;

function planeFacing(
  body: BodyRepresentation,
  axis: 'x' | 'y' | 'z',
  sign: 1 | -1
): FaceTopology {
  const faces = body.topology!.faces.filter(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.[axis] ?? 0) * sign > 0.999
  );
  expect(faces).toHaveLength(1);
  return faces[0]!;
}

function shellWarning(document: ProjectDocument, derived: DerivedState) {
  const shell = listFeaturesInOrder(document).find(
    (feature) => feature.name === 'Shell'
  )!;
  return (derived.featureWarnings ?? []).find(
    (warning) => warning.featureId === shell.featureId
  );
}

describe('#2153 shell wall limit counts only the walls left standing', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  async function shelled(
    openings: readonly (readonly ['x' | 'y' | 'z', 1 | -1])[],
    thickness: number
  ) {
    const box = addPrimitiveFeature(createProjectDocument('Tray', user), {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 84, height: 56, depth: 30 }
    });
    const built = await adapter.syncDocument(box);
    const body = built.bodyRepresentations[last(box)]!;
    expect(body.bbox.max).toMatchObject({ x: 84, y: 56, z: 30 });
    const faces = openings.map(([axis, sign]) => planeFacing(body, axis, sign));
    const document = shellBody(box, {
      name: 'Shell',
      targetBodyId: last(box),
      openingFaceHashes: faces.map((face) => face.hash),
      ...(faces.every((face) => face.reference)
        ? { openingFaceReferences: faces.map((face) => face.reference!) }
        : {}),
      thickness
    }).document;
    const derived = await adapter.syncDocument(document);
    return { box, document, derived };
  }

  /** One closed, valid solid of `volume` after a STEP export and re-import. */
  async function expectStepRoundTrip(
    document: ProjectDocument,
    volume: number
  ) {
    const step = await adapter.exportStep(document, [last(document)]);
    const io = await loadRemusTranslators();
    const kernel = new RemusKernel();
    try {
      const solids = kernel.deserializeSolids(
        io.importStep(
          typeof step === 'string' ? new TextEncoder().encode(step) : step
        )
      );
      expect(solids).toHaveLength(1);
      expect(kernel.validateSolid(solids[0]!)).toBe(0);
      expect(kernel.getSolidShells(solids[0]!)).toHaveLength(1);
      expect(Math.abs(kernel.volume(solids[0]!, 0.0005) - volume)).toBeLessThan(
        volume * 1e-9
      );
      const bounds = [...kernel.boundingBox(solids[0]!)];
      for (const [index, value] of [0, 0, 0, 84, 56, 30].entries()) {
        expect(bounds[index]).toBeCloseTo(value, 9);
      }
    } finally {
      kernel.free();
    }
  }

  it.each([
    // The wall the old rule allowed, the reported one, and one near the
    // limit the side walls set (28 mm, half the 56 mm width).
    [14.9],
    [16],
    [27.9]
  ])(
    'builds the open-top tray at a %s mm wall',
    async (wall) => {
      const { document, derived } = await shelled([['z', 1]], wall);
      expect(shellWarning(document, derived)).toBeUndefined();
      expect(derived.warnings).toEqual([]);
      const volume = BOX - (84 - 2 * wall) * (56 - 2 * wall) * (30 - wall);
      const tray = derived.bodyRepresentations[last(document)]!;
      expect(tray.volume).toBeCloseTo(volume, 6);
      expect(tray.bbox.min).toMatchObject({ x: 0, y: 0, z: 0 });
      expect(tray.bbox.max).toMatchObject({ x: 84, y: 56, z: 30 });
      await expectStepRoundTrip(document, volume);
    },
    300_000
  );

  it('matches the subtracted 52 x 24 x 14 pocket at 16 mm: 123,648 mm³', async () => {
    const { document, derived } = await shelled([['z', 1]], 16);
    expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
      123_648,
      6
    );
  }, 300_000);

  it('builds a sleeve open through top and bottom at 16 mm', async () => {
    // Nothing stands along the height, so only the side walls limit it.
    const { document, derived } = await shelled(
      [
        ['z', 1],
        ['z', -1]
      ],
      16
    );
    expect(shellWarning(document, derived)).toBeUndefined();
    const volume = BOX - 52 * 24 * 30;
    expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
      volume,
      6
    );
    await expectStepRoundTrip(document, volume);
  }, 300_000);

  it.each([
    // A side is open: the floor and the top both stand, 2 x 16 > 30.
    ['a side face opened at 16 mm', [['x', 1]], 16],
    // The top is open, and the two 28 mm side walls fill the 56 mm width.
    ['the top opened at 28 mm', [['z', 1]], 28],
    // The floor alone fills the height.
    ['the top opened at 30 mm', [['z', 1]], 30]
  ] as const)(
    'still refuses %s and keeps the box',
    async (_label, openings, wall) => {
      const { box, document, derived } = await shelled(openings, wall);
      const warning = shellWarning(document, derived);
      expect(warning?.kind).toBe('build-failed');
      expect(warning!.message).toContain(
        'Shell thickness is oversized for the target solid: the walls it leaves standing would meet. Use a thinner wall.'
      );
      expectPassedThrough(derived, last(document), last(box));
      expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
        BOX,
        6
      );
    },
    300_000
  );

  it('shells the side-opened box where the floor and top do fit', async () => {
    const { document, derived } = await shelled([['x', 1]], 14.9);
    expect(shellWarning(document, derived)).toBeUndefined();
    expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
      BOX - (84 - 14.9) * (56 - 29.8) * (30 - 29.8),
      6
    );
  }, 300_000);
});
