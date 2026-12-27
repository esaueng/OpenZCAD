/**
 * A ball kept in two halves (`ball-face-merge.ts`) is still one ball to a
 * feature that picked it. The hashes and areas below were saved by Remus
 * 2026.3.51, which merged the halves into one face and, where that face was
 * more than half of its ball, measured the rest of the ball instead.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  convertDocumentUnits,
  createProjectDocument,
  directEditBody,
  thickenFace,
  transformBody
} from '@openzcad/document-core';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type DirectEditOperation,
  type FaceTopology,
  type PrimitiveKind,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { createExactKernelAdapter, type ExactKernelAdapter } from './exact';
import { faceFingerprint } from './exact-witnesses';
import {
  joinedBallFaces,
  joinedBallMatches,
  withJoinedBallFace
} from './joined-ball-face';
import { RemusKernel } from './remus-runtime';
import { computeConversionReferenceMap } from './units-reference-recapture';

const R = 7.5;
/** A ball of radius 7.5 whose centre is 2 mm past the face it crosses. */
const SHORT_CAP = 2 * Math.PI * R * (R - 2);
const LONG_CAP = 2 * Math.PI * R * (R + 2);
const CAP_VOLUME = (Math.PI * (R + 2) ** 2 * (3 * R - (R + 2))) / 3;

interface Saved {
  operation: 'subtract' | 'union';
  /** The ball's centre; the block spans 0 to 40 on every axis. */
  ball: Vector3;
  hash: number;
  center: Vector3;
  volume: number;
}
const POCKET: Saved = {
  operation: 'subtract',
  ball: { x: 2, y: 20, z: 20 },
  hash: 1700513088,
  center: { x: 0, y: 20, z: 20 },
  volume: 64_000 - CAP_VOLUME
};
const KNOB: Saved = {
  operation: 'union',
  ball: { x: 42, y: 20, z: 20 },
  hash: 1127850644,
  center: { x: 40, y: 20, z: 20 },
  volume: 64_000 + CAP_VOLUME
};

describe('a ball kept in two halves', { timeout: 60_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });
  afterAll(() => adapter.dispose());

  function part({ operation, ball }: Saved): {
    document: ProjectDocument;
    bodyId: BodyId;
  } {
    let document = createProjectDocument('Ball', toUserId('user_ball'));
    const add = (
      primitiveKind: PrimitiveKind,
      dimensions: Record<string, number>,
      translation: Vector3
    ): BodyId => {
      document = addPrimitiveFeature(document, {
        name: primitiveKind,
        primitiveKind,
        dimensions
      });
      document = transformBody(document, {
        name: 'Place',
        targetBodyId: document.bodyOrder.at(-1)!,
        translation,
        rotationDeg: { x: 0, y: 0, z: 0 }
      }).document;
      return document.bodyOrder.at(-1)!;
    };
    const block = add(
      'box',
      { width: 40, depth: 40, height: 40 },
      { x: 0, y: 0, z: 0 }
    );
    const tool = add('sphere', { radius: R }, ball);
    document = new CommandManager(document).execute(
      commandFactories.booleanBodies({
        name: 'Join',
        operation,
        targetBodyIds: [block, tool]
      })
    );
    return { document, bodyId: document.bodyOrder.at(-1)! };
  }

  async function bodyOf(document: ProjectDocument, bodyId: BodyId) {
    const derived = await adapter.syncDocument(document);
    return {
      warnings: derived.warnings,
      body: requireExactBody(derived.bodyRepresentations[bodyId]!)
    };
  }

  const ballFaces = (faces: readonly FaceTopology[]) =>
    faces.filter((face) => face.geometry?.surfaceType === 'sphere');

  const removal = (
    hash: number,
    area: number,
    center: Vector3
  ): Extract<DirectEditOperation, { kind: 'remove-face-feature' }> => ({
    kind: 'remove-face-feature',
    faceHash: hash,
    sourceSurfaceType: 'sphere',
    sourceArea: area,
    sourceCenter: center
  });
  const picked = (face: FaceTopology) => ({
    ...removal(face.hash, face.geometry!.area, face.geometry!.center),
    ...(face.reference ? { faceReference: face.reference } : {})
  });

  function edited(
    { document, bodyId }: ReturnType<typeof part>,
    operation: DirectEditOperation
  ) {
    const next = directEditBody(document, {
      name: 'Remove',
      targetBodyId: bodyId,
      operation
    });
    return bodyOf(next.document, next.bodyId);
  }

  it.each([
    ['pocket', POCKET],
    ['knob', KNOB]
  ] as const)('removes a whole %s', async (_label, saved) => {
    const model = part(saved);
    const { body } = await bodyOf(model.document, model.bodyId);
    expect(body.volume).toBeCloseTo(saved.volume, 3);
    const halves = ballFaces(body.topology!.faces);
    expect(halves).toHaveLength(2);
    expect(halves.map((half) => half.hash)).not.toContain(saved.hash);
    for (const operation of [
      // As 2026.3.51 saved it, and as a kernel that measures the face saves it.
      removal(saved.hash, SHORT_CAP, saved.center),
      removal(saved.hash, LONG_CAP, saved.center),
      // Picked now: either half, or both.
      picked(halves[0]!),
      picked(halves[1]!),
      {
        ...picked(halves[0]!),
        kind: 'remove-faces' as const,
        additionalFaces: [picked(halves[1]!)]
      }
    ]) {
      const result = await edited(model, operation);
      expect(result.warnings).toEqual([]);
      expect(result.body.volume).toBeCloseTo(64_000, 6);
      expect(result.body.topology!.faces).toHaveLength(6);
    }
  });

  it('removes nothing where the pick recorded another face', async () => {
    const model = part(POCKET);
    const { body } = await bodyOf(model.document, model.bodyId);
    const half = ballFaces(body.topology!.faces)[0]!;
    for (const [operation, reason] of [
      [removal(POCKET.hash, 300, POCKET.center), /recorded geometry/],
      [
        removal(POCKET.hash, SHORT_CAP, { x: 0, y: 20, z: 20.01 }),
        /recorded geometry/
      ],
      [removal(POCKET.hash + 1, SHORT_CAP, POCKET.center), /no longer exists/],
      // A named pick is one half, so it never recorded the joined face.
      [
        {
          ...picked(half),
          sourceArea: LONG_CAP,
          sourceCenter: POCKET.center
        },
        /recorded geometry/
      ]
    ] as const) {
      const result = await edited(model, operation);
      expect(result.warnings).toEqual([expect.stringMatching(reason)]);
      expect(result.body.volume).toBeCloseTo(POCKET.volume, 3);
    }
  });

  it('thickens all of a ball picked when it was one face', async () => {
    // Its share of the ball, between the ball's radius and 1 mm further in.
    const share = LONG_CAP / R ** 2 / 3;
    const { document, bodyId } = part(POCKET);
    const next = thickenFace(document, {
      name: 'Thicken',
      targetBodyId: bodyId,
      faceHash: POCKET.hash,
      thickness: 1
    });
    const { body, warnings } = await bodyOf(next.document, next.bodyId);
    expect(warnings).toEqual([]);
    expect(body.volume).toBeCloseTo(share * (R ** 3 - (R - 1) ** 3), 3);
  });

  it('refuses a change of stored units by the name of the old pick', async () => {
    const { document, bodyId } = part(POCKET);
    const next = directEditBody(document, {
      name: 'Fill the cut',
      targetBodyId: bodyId,
      operation: removal(POCKET.hash, SHORT_CAP, POCKET.center)
    });
    const there = convertDocumentUnits(next.document, 'inch');
    if (!there.ok) throw new Error('Not converted.');
    const result = await computeConversionReferenceMap(
      next.document,
      there.document
    );
    expect(result).toMatchObject({
      ok: false,
      refusals: [
        {
          code: 'source-unresolved',
          subject: expect.stringContaining('Fill the cut') as string
        }
      ]
    });
  });
});

describe('the joined face of a ball', { timeout: 60_000 }, () => {
  let kernel: RemusKernel;
  beforeAll(() => {
    kernel = new RemusKernel();
  });
  afterEach(() => {
    kernel.free();
    kernel = new RemusKernel();
  });
  afterAll(() => kernel.free());

  const at = (x: number, y: number, z: number) =>
    Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
  const ball = (radius: number, x: number, y: number, z: number) => {
    const solid = kernel.makeSphere(radius, 32);
    kernel.transformSolid(solid, at(x, y, z));
    return solid;
  };
  const spheres = (solid: number) =>
    Array.from(kernel.getSolidFaces(solid)).filter(
      (face) => kernel.getSurfaceType(face) === 'sphere'
    );

  it('has the name the kernel gives it when it merges the halves', () => {
    const post = () => kernel.makeCylinder(15, 60);
    const bodies = [
      kernel.cut(kernel.makeBox(40, 40, 40), ball(R, 2, 20, 20)),
      kernel.fuse(kernel.makeBox(40, 40, 40), ball(R, 20, 42, 20)),
      kernel.fuse(post(), ball(R, 15, 0, 30)),
      kernel.fuse(post(), ball(R, 13.7, 1.8, 30)),
      kernel.cut(post(), ball(R, 12, 0, 30)),
      kernel.cut(ball(R, 12, 0, 30), post())
    ];
    for (const solid of bodies) {
      const halves = spheres(solid);
      expect(halves).toHaveLength(2);
      const merged = kernel.copyAndTransformSolid(solid, at(0, 0, 0));
      kernel.unifyFaces(merged);
      const [joined, ...rest] = spheres(merged);
      expect(rest).toEqual([]);
      const hash = faceFingerprint(kernel, joined!);
      for (const half of halves)
        expect(joinedBallFaces(kernel, solid, half)).toEqual(halves);
      expect(joinedBallMatches(kernel, solid, hash)).toEqual([halves[0]]);
      // The merged body holds the face itself, which is not a match.
      expect(joinedBallMatches(kernel, merged, hash)).toEqual([]);
    }
  });

  it('tells two balls on one body apart, and leaves other faces alone', () => {
    const solid = kernel.cut(
      kernel.cut(kernel.makeBox(40, 40, 40), ball(R, 2, 20, 20)),
      ball(R, 38, 20, 20)
    );
    const faces = spheres(solid);
    expect(faces).toHaveLength(4);
    const pairs = new Set(
      faces.map((face) => joinedBallFaces(kernel, solid, face).join())
    );
    expect(pairs.size).toBe(2);
    expect(joinedBallMatches(kernel, solid, POCKET.hash)).toHaveLength(1);
    const plane = Array.from(kernel.getSolidFaces(solid)).find(
      (face) => kernel.getSurfaceType(face) === 'plane'
    )!;
    expect(joinedBallFaces(kernel, solid, plane)).toEqual([plane]);
  });

  it('is read on a copy that is retired, whether or not reading works', () => {
    const solid = kernel.cut(kernel.makeBox(40, 40, 40), ball(R, 2, 20, 20));
    const before = Array.from(kernel.getSolidFaces(solid));
    let copy = -1;
    const read = withJoinedBallFace(
      kernel,
      solid,
      POCKET.hash,
      (used, face) => {
        copy = used;
        return kernel.faceArea(face, 0.01);
      }
    );
    expect(read!.value).toBeCloseTo(LONG_CAP, 3);
    expect(() => kernel.getSolidFaces(copy)).toThrow();
    expect(() =>
      withJoinedBallFace(kernel, solid, POCKET.hash, (used) => {
        copy = used;
        throw new Error('refused');
      })
    ).toThrow('refused');
    expect(() => kernel.getSolidFaces(copy)).toThrow();
    expect(Array.from(kernel.getSolidFaces(solid))).toEqual(before);
    expect(withJoinedBallFace(kernel, solid, 1, () => 0)).toBeNull();
  });
});
