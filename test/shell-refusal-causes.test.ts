import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  listFeaturesInOrder,
  shellBody,
  transformBody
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
import {
  SHELL_ADJACENT_OPENINGS,
  plainRefusal,
  plainRefusalSentence
} from '../apps/web/src/lib/refusalLanguage';
import { expectPassedThrough } from './support/failed-pass-through';

/**
 * Issues #2239 and #2240: the kernel refused two different shells with one
 * sentence, "a free loop of the shelled body lies in none of the opened
 * faces' planes", and the card said of both that a thinner wall will not
 * help.
 *
 * - #2239, faces opened together that share an edge. Remus builds a plain box
 *   opened so since 2026.3.52, and every shell here is held to its closed
 *   form. With a round bore through one of the openings it still cannot close
 *   the rim: that refusal names the adjacency.
 * - #2240, an R22 cylinder under an R14 one, opened through both ends. A
 *   14 mm wall fills the R14 section, so no opening is left through it, and
 *   a 13.99 mm wall builds a 0.01 mm bore. The refusal is right and the
 *   advice was false: it now says which wall to stay under, and the adapter
 *   only says so after building a wall just under that radius and finding
 *   its cavity inside the R14 section.
 * - The same body with the R14 section cut down to z 18..22, opened through
 *   the wide end alone. The wall just under 14 mm builds there too, but as a
 *   blind pocket that ends at z 8, below the R14 section, so nothing shows
 *   that section is the cause: the refusal says only that the thinner wall
 *   builds.
 */

const user = toUserId('user_shell_refusal_causes');
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

function planeFacing(
  body: BodyRepresentation,
  axis: 'x' | 'y' | 'z',
  sign: 1 | -1,
  at: number
): FaceTopology {
  const faces = body.topology!.faces.filter(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.[axis] ?? 0) * sign > 0.999 &&
      Math.abs(face.geometry.center[axis] - at) < 1e-6
  );
  expect(faces).toHaveLength(1);
  return faces[0]!;
}

function shellOf(
  document: ProjectDocument,
  faces: readonly FaceTopology[],
  thickness: number
): ProjectDocument {
  return shellBody(document, {
    name: 'Shell',
    targetBodyId: last(document),
    openingFaceHashes: faces.map((face) => face.hash),
    ...(faces.every((face) => face.reference)
      ? { openingFaceReferences: faces.map((face) => face.reference!) }
      : {}),
    thickness
  }).document;
}

function shellWarning(document: ProjectDocument, derived: DerivedState) {
  const shell = listFeaturesInOrder(document).find(
    (feature) => feature.name === 'Shell'
  )!;
  return (derived.featureWarnings ?? []).find(
    (warning) => warning.featureId === shell.featureId
  );
}

describe('a refused Shell says why (#2239, #2240)', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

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
        volume * 1e-6
      );
    } finally {
      kernel.free();
    }
  }

  describe('#2239 openings that share an edge on a 60 x 44 x 26 box', () => {
    async function box() {
      const document = addPrimitiveFeature(createProjectDocument('Box', user), {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 44, depth: 26 }
      });
      const derived = await adapter.syncDocument(document);
      const body = derived.bodyRepresentations[last(document)]!;
      expect(body.bbox.max).toMatchObject({ x: 60, y: 44, z: 26 });
      return {
        document,
        body,
        top: planeFacing(body, 'z', 1, 26),
        right: planeFacing(body, 'x', 1, 60),
        front: planeFacing(body, 'y', -1, 0)
      };
    }

    it.each([
      ['top then right', ['top', 'right'], 4, 56 * 36 * 22],
      ['right then top', ['right', 'top'], 4, 56 * 36 * 22],
      ['right then top', ['right', 'top'], 2, 58 * 40 * 24],
      ['right then top', ['right', 'top'], 0.5, 59.5 * 43 * 25.5],
      ['top, right and front', ['top', 'right', 'front'], 4, 56 * 40 * 22]
    ] as const)(
      'opens %s at %s mm',
      async (_label, picks, thickness, cavity) => {
        const made = await box();
        const document = shellOf(
          made.document,
          picks.map((pick) => made[pick]),
          thickness
        );
        const derived = await adapter.syncDocument(document);
        expect(derived.warnings).toEqual([]);
        const body = derived.bodyRepresentations[last(document)]!;
        const volume = 60 * 44 * 26 - cavity;
        expect(body.volume).toBeCloseTo(volume, 6);
        expect(body.bbox).toEqual(made.body.bbox);
        await expectStepRoundTrip(document, volume);
      },
      300_000
    );

    it('refuses the same two faces of a bored box by cause and keeps it', async () => {
      const made = await box();
      let document = addPrimitiveFeature(made.document, {
        name: 'Bore',
        primitiveKind: 'cylinder',
        dimensions: { radius: 5, height: 60 }
      });
      document = transformBody(document, {
        name: 'Place',
        targetBodyId: last(document),
        translation: { x: 25, y: 20, z: 0 }
      }).document;
      const bore = last(document);
      document = booleanBodies(document, {
        name: 'Cut',
        operation: 'subtract',
        targetBodyIds: [last(made.document), bore]
      }).document;
      const cutId = last(document);
      const cut = (await adapter.syncDocument(document)).bodyRepresentations[
        cutId
      ]!;
      const volume = 60 * 44 * 26 - Math.PI * 25 * 26;
      expect(cut.volume).toBeCloseTo(volume, 6);
      document = shellOf(
        document,
        [planeFacing(cut, 'z', 1, 26), planeFacing(cut, 'x', 1, 60)],
        4
      );
      const derived = await adapter.syncDocument(document);
      const warning = shellWarning(document, derived);
      expect(warning).toMatchObject({
        kind: 'build-failed',
        kernelRefusal: {
          family: 'modeling',
          category: 'unsupported',
          code: 'shell_refused',
          reason: 'adjacent_openings'
        }
      });
      expect(warning!.kernelRefusal).not.toHaveProperty('limit');
      expect(warning!.kernelRefusal).not.toHaveProperty('builds');
      expectPassedThrough(derived, last(document), cutId);
      expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
        volume,
        6
      );
      const plain = plainRefusal(
        warning!.message.replace(/^Feature "Shell": /, ''),
        warning!.kernelRefusal
      );
      expect(plain.message).toBe(SHELL_ADJACENT_OPENINGS);
      expect(plain.message).toContain('share an edge');
      // The kernel's own words stay behind Technical details.
      expect(plain.detail).toContain('Remus shell refused');
    }, 300_000);

    it('still shells either face on its own', async () => {
      const made = await box();
      for (const [pick, thickness, volume] of [
        ['top', 4, 60 * 44 * 26 - 52 * 36 * 22],
        ['right', 0.5, 60 * 44 * 26 - 59.5 * 43 * 25]
      ] as const) {
        const document = shellOf(made.document, [made[pick]], thickness);
        const derived = await adapter.syncDocument(document);
        expect(shellWarning(document, derived)).toBeUndefined();
        expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
          volume,
          6
        );
      }
    }, 300_000);
  });

  describe('#2240 a wall that fills the R14 section of a stepped cylinder', () => {
    /** R22 over z 0..20 united with R14 over z 18..`top`, on one axis. */
    async function stepped(top = 44) {
      let document = addPrimitiveFeature(
        createProjectDocument('Stepped', user),
        {
          name: 'Wide',
          primitiveKind: 'cylinder',
          dimensions: { radius: 22, height: 20 }
        }
      );
      const wide = last(document);
      document = addPrimitiveFeature(document, {
        name: 'Narrow',
        primitiveKind: 'cylinder',
        dimensions: { radius: 14, height: top - 18 }
      });
      const narrow = last(document);
      const before = await adapter.syncDocument(document);
      const lift =
        18 +
        before.bodyRepresentations[wide]!.bbox.min.z -
        before.bodyRepresentations[narrow]!.bbox.min.z;
      document = transformBody(document, {
        name: 'Lift',
        targetBodyId: narrow,
        translation: { x: 0, y: 0, z: lift }
      }).document;
      document = booleanBodies(document, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [wide, last(document)]
      }).document;
      const derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[last(document)]!;
      expect(body.volume).toBeCloseTo(
        Math.PI * (22 * 22 * 20 + 14 * 14 * (top - 20)),
        4
      );
      const z0 = body.bbox.min.z;
      expect(body.bbox.max.z - z0).toBeCloseTo(top, 9);
      return {
        document,
        body,
        z0,
        ends: [
          planeFacing(body, 'z', -1, z0),
          planeFacing(body, 'z', 1, z0 + top)
        ]
      };
    }

    /** The stepped body less both bores, open through both ends. */
    const shellVolume = (wall: number) =>
      Math.PI *
      (22 * 22 * 20 +
        14 * 14 * 24 -
        (22 - wall) ** 2 * (20 - wall) -
        (14 - wall) ** 2 * (24 + wall));

    it('shells both ends at 3 mm', async () => {
      const made = await stepped();
      const document = shellOf(made.document, made.ends, 3);
      const derived = await adapter.syncDocument(document);
      expect(shellWarning(document, derived)).toBeUndefined();
      expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
        shellVolume(3),
        3
      );
      await expectStepRoundTrip(document, shellVolume(3));
    }, 300_000);

    it.each([14, 14.5, 16, 20])(
      'refuses a %s mm wall and names the wall to stay under',
      async (thickness) => {
        const made = await stepped();
        const document = shellOf(made.document, made.ends, thickness);
        const derived = await adapter.syncDocument(document);
        const warning = shellWarning(document, derived);
        expect(warning).toMatchObject({
          kind: 'build-failed',
          kernelRefusal: {
            family: 'modeling',
            category: 'unsupported',
            code: 'shell_refused',
            reason: 'wall_closes_round_section'
          }
        });
        expect(warning!.kernelRefusal!.limit).toBeCloseTo(14, 9);
        expectPassedThrough(derived, last(document), last(made.document));
        const text = warning!.message.replace(/^Feature "Shell": /, '');
        const plain = plainRefusal(text, warning!.kernelRefusal);
        expect(plain.message).toBe(
          'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 14.'
        );
        // The advice that was false here must not come back.
        expect(plain.message).not.toContain('will not help');
        expect(plain.detail).toContain('Remus shell refused');
        // The card's sentence carries the document's unit.
        expect(
          plainRefusalSentence(
            warning!.message,
            warning!.kernelRefusal,
            'mm',
            'Shell'
          )
        ).toBe(
          'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 14 mm.'
        );
      },
      300_000
    );

    it('builds the 0.01 mm bore at 13.99 mm, as the advice says', async () => {
      const made = await stepped();
      const document = shellOf(made.document, made.ends, 13.99);
      const derived = await adapter.syncDocument(document);
      expect(shellWarning(document, derived)).toBeUndefined();
      expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
        shellVolume(13.99),
        2
      );
      await expectStepRoundTrip(document, shellVolume(13.99));
    }, 300_000);

    describe('with the R14 section cut down to z 18..22, opened through the wide end alone', () => {
      /**
       * The body less a pocket in the wide section and, on the axis above
       * it, the sliver one wall under the R14 section's cap and one wall
       * inside its side: 2 mm tall, and as wide as the wall is short of 14.
       */
      const pocketVolume = (wall: number) =>
        Math.PI *
        (22 * 22 * 20 +
          14 * 14 * 2 -
          (22 - wall) ** 2 * (20 - wall) -
          (14 - wall) ** 2 * 2);

      it('refuses 14 mm and says only that the thinner wall builds', async () => {
        const made = await stepped(22);
        const document = shellOf(made.document, [made.ends[0]!], 14);
        const derived = await adapter.syncDocument(document);
        const warning = shellWarning(document, derived);
        expect(warning).toMatchObject({
          kind: 'build-failed',
          kernelRefusal: {
            family: 'modeling',
            category: 'unsupported',
            code: 'shell_refused',
            reason: 'thinner_wall_builds'
          }
        });
        expect(warning!.kernelRefusal!.builds).toBeCloseTo(13.986, 9);
        // No limit: nothing was proved about the walls in between.
        expect(warning!.kernelRefusal).not.toHaveProperty('limit');
        expectPassedThrough(derived, last(document), last(made.document));
        const plain = plainRefusal(
          warning!.message.replace(/^Feature "Shell": /, ''),
          warning!.kernelRefusal
        );
        expect(plain.message).toBe(
          'Shell cannot build this wall thickness yet. A wall of 13.986 builds with the same openings.'
        );
        // The section the trial never reached is not blamed.
        expect(plain.message).not.toContain('round section');
        expect(plain.message).not.toContain('will not help');
        expect(plain.detail).toContain('Remus shell refused');
        expect(
          plainRefusalSentence(
            warning!.message,
            warning!.kernelRefusal,
            'mm',
            'Shell'
          )
        ).toBe(
          'Shell cannot build this wall thickness yet. A wall of 13.986 mm builds with the same openings.'
        );
      }, 300_000);

      it('builds the 13.986 mm wall it names, as a pocket below the R14 section', async () => {
        const made = await stepped(22);
        const document = shellOf(made.document, [made.ends[0]!], 13.986);
        const derived = await adapter.syncDocument(document);
        expect(shellWarning(document, derived)).toBeUndefined();
        const body = derived.bodyRepresentations[last(document)]!;
        expect(body.volume).toBeCloseTo(pocketVolume(13.986), 2);
        // The cavity's ceilings are the faces looking down from above the
        // rim: the pocket's at z 6.014 and the sliver's at z 8.014. Both lie
        // far under the R14 section, which starts at z 20.
        const ceilings = body
          .topology!.faces.filter(
            (face) =>
              face.geometry?.surfaceType === 'plane' &&
              (face.geometry.normal?.z ?? 0) < -0.999 &&
              face.geometry.center.z - made.z0 > 1e-6
          )
          .map((face) => face.geometry!.center.z - made.z0)
          .sort((a, b) => a - b);
        expect(ceilings).toHaveLength(2);
        expect(ceilings[0]).toBeCloseTo(6.014, 6);
        expect(ceilings[1]).toBeCloseTo(8.014, 6);
        await expectStepRoundTrip(document, pocketVolume(13.986));
      }, 300_000);
    });
  });
});
