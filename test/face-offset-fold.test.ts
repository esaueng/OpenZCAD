import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  faceOffsetFold,
  resolveCommand
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder,
  type DirectEditInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import {
  JUNCTION_FILLET_DISCLOSURE,
  filletedUnion
} from './support/filleted-union';

/**
 * Dragging the same face again folds into the Offset face the first drag
 * made, instead of appending another row that every exact rebuild replays.
 * Pinned on the authored filleted union (a cylinder unioned with a box, its
 * junction filleted): the moved top face keeps the name the first Offset
 * face stored, the second drag rewrites that feature, and the solid is the
 * one a single drag of the summed distance makes.
 */

const TOP = 'boolean.face.operand.1.primitive.box.face.z-max';
const RIGHT = 'primitive.box.face.x-max';

function namedFace(body: Pick<BodyRepresentation, 'topology'>, name: string) {
  const face = body.topology?.faces.find(
    (candidate) => candidate.reference?.lineageName === name
  );
  if (!face) throw new Error(`The face ${name} lost its name.`);
  return face;
}

const topFace = (body: Pick<BodyRepresentation, 'topology'>) =>
  namedFace(body, TOP);

function offsetRows(document: ProjectDocument) {
  return listFeaturesInOrder(document).flatMap((feature) =>
    feature.data.featureKind === 'direct-edit' &&
    feature.data.operation.kind === 'offset-face'
      ? [feature.data.operation.offset]
      : []
  );
}

describe('a repeat push/pull of one face', { timeout: 180_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  async function synced(document: ProjectDocument, bodyId: BodyId) {
    const derived = await adapter.syncDocument(document);
    expect(
      derived.warnings.filter(
        (warning) => warning !== JUNCTION_FILLET_DISCLOSURE
      )
    ).toEqual([]);
    return { derived, body: derived.bodyRepresentations[bodyId]! };
  }

  /**
   * A local push of `name` planned on `document`, with the typed warnings
   * the build of its derived state reported, as the session holds them.
   */
  function push(
    document: ProjectDocument,
    bodyId: BodyId,
    offset: number,
    featureWarnings: readonly FeatureWarning[] | undefined,
    name = TOP
  ) {
    const body = document.derived.bodyRepresentations[bodyId]!;
    const face = namedFace(body, name);
    const plan = planFaceOffset({
      document,
      bodyId,
      face,
      faceHash: face.hash,
      offset,
      localOnly: true,
      ...(featureWarnings ? { featureWarnings } : {})
    });
    if (plan?.kind !== 'direct-edit') throw new Error('Expected a local push.');
    return plan.command;
  }

  it('folds into the Offset face and builds the summed move', async () => {
    const model = await filletedUnion(adapter, { heightEdit: false });
    const { bodyId } = model;
    const manager = new CommandManager(model.document);

    manager.execute(push(manager.document, bodyId, -3, undefined));
    const first = await synced(manager.document, bodyId);
    manager.commitDerivedState(first.derived);
    const [stored] = listFeaturesInOrder(manager.document)
      .slice(-1)
      .map((feature) => feature.data);
    const moved = topFace(first.body);
    expect(
      stored?.featureKind === 'direct-edit' &&
        stored.operation.kind === 'offset-face' &&
        stored.operation.faceReference
    ).toMatchObject({
      producingFeatureId: moved.reference!.producingFeatureId,
      lineageName: moved.reference!.lineageName
    });

    const second = push(
      manager.document,
      bodyId,
      -1.5,
      first.derived.featureWarnings
    );
    expect(resolveCommand(second, manager.document).kind).toBe(
      'feature.update'
    );
    manager.execute(second);
    expect(offsetRows(manager.document)).toEqual([-4.5]);
    const folded = await synced(manager.document, bodyId);

    const once = new CommandManager(model.document);
    once.execute(push(model.document, bodyId, -4.5, undefined));
    const oracle = await synced(once.document, bodyId);
    expect(folded.body.volume).toBeCloseTo(oracle.body.volume, 6);
    expect(topFace(folded.body).geometry!.center.z).toBeCloseTo(
      topFace(oracle.body).geometry!.center.z,
      7
    );
    expect(folded.body.topology!.faces).toHaveLength(
      oracle.body.topology!.faces.length
    );

    // One drag per undo step.
    manager.undo();
    expect(offsetRows(manager.document)).toEqual([-3]);
    manager.redo();
    expect(offsetRows(manager.document)).toEqual([-4.5]);
  });

  it('appends after an Offset face that failed to build', async () => {
    const model = await filletedUnion(adapter, { heightEdit: false });
    const { bodyId } = model;
    const manager = new CommandManager(model.document);
    const before = topFace(model.document.derived.bodyRepresentations[bodyId]!);

    // Far past the bottom: the kernel refuses it, and the build passes the
    // body through with the top face where it was, under its name.
    manager.execute(push(manager.document, bodyId, -40, undefined));
    const failed = await adapter.syncDocument(manager.document);
    const tip = listFeaturesInOrder(manager.document).at(-1)!;
    expect(
      failed.featureWarnings?.some(
        (warning) =>
          warning.featureId === tip.featureId &&
          (warning.kind === 'build-failed' || warning.kind === 'refusal')
      )
    ).toBe(true);
    manager.commitDerivedState(failed);
    const unmoved = topFace(failed.bodyRepresentations[bodyId]!);
    expect(unmoved.geometry!.center.z).toBeCloseTo(
      before.geometry!.center.z,
      9
    );

    // Folding +40 would delete the failed row and leave the face unmoved;
    // folding -1 would fail too. Both append.
    for (const offset of [40, -1]) {
      expect(
        resolveCommand(
          push(manager.document, bodyId, offset, failed.featureWarnings),
          manager.document
        ).kind
      ).toBe('feature.direct-edit');
    }
    manager.execute(push(manager.document, bodyId, -1, failed.featureWarnings));
    expect(offsetRows(manager.document)).toEqual([-40, -1]);
  });
  /**
   * A 10 mm box whose right face a later Offset face can push in 7 mm, and
   * whose width an edit can narrow to 3 mm: the push then fails and passes
   * the body through, and the right face sits at the box's new width,
   * exactly where the failed push would have left it.
   */
  function narrowable() {
    const document = addPrimitiveFeature(
      createProjectDocument('Narrowed', toUserId('user_fold_narrowed')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const bodyId = document.bodyOrder[0] as BodyId;
    const block = listFeaturesInOrder(document)[0]!;
    const manager = new CommandManager(document);
    const build = async () => {
      const derived = await adapter.syncDocument(manager.document);
      manager.commitDerivedState(derived);
      return derived;
    };
    const width = () => {
      const { bbox } = manager.document.derived.bodyRepresentations[bodyId]!;
      return bbox.max.x - bbox.min.x;
    };
    const right = () =>
      namedFace(manager.document.derived.bodyRepresentations[bodyId]!, RIGHT)
        .geometry!.center.x;

    const narrow = () => {
      if (block.data.featureKind !== 'primitive') throw new Error('kind');
      manager.execute(
        commandFactories.updateFeature({
          featureId: block.featureId,
          data: {
            ...block.data,
            dimensions: { ...block.data.dimensions, width: 3 }
          }
        })
      );
    };
    return { bodyId, manager, build, width, right, narrow };
  }

  it('appends after a failed Offset face whose face sits where it would have put it', async () => {
    // Its geometry cannot tell; the build record can.
    const { bodyId, manager, build, width, right, narrow } = narrowable();
    const clean = await build();
    const before = right();
    manager.execute(
      push(manager.document, bodyId, -7, clean.featureWarnings, RIGHT)
    );
    await build();
    expect(width()).toBeCloseTo(3, 6);
    const offset = listFeaturesInOrder(manager.document).at(-1)!;

    narrow();
    const failed = await build();
    expect(
      failed.featureWarnings?.some(
        (warning) =>
          warning.featureId === offset.featureId &&
          (warning.kind === 'build-failed' || warning.kind === 'refusal')
      )
    ).toBe(true);
    // The coincidence: the face is where the failed push would have put it,
    // so the geometric test alone would fold +7 into it and delete the row.
    expect(right()).toBeCloseTo(before - 7, 6);
    const repeat = push(
      manager.document,
      bodyId,
      7,
      failed.featureWarnings,
      RIGHT
    );
    const picked = repeat.payload as DirectEditInput;
    expect(
      faceOffsetFold(manager.document, picked, {
        featureId: offset.featureId,
        projectId: manager.document.projectId,
        version: manager.document.version,
        nodes: manager.document.nodes,
        featureOrder: manager.document.featureOrder
      })
    ).toMatchObject({ kind: 'remove' });

    expect(resolveCommand(repeat, manager.document).kind).toBe(
      'feature.direct-edit'
    );
    manager.execute(repeat);
    await build();
    expect(offsetRows(manager.document)).toEqual([-7, 7]);
    expect(width()).toBeCloseTo(10, 6);
  });

  it('appends a push planned while the Offset face built, once an earlier edit makes it fail', async () => {
    // The permission was given for the model the build ran on: planned
    // there, then applied after the box was narrowed under it, the stale
    // command must not delete the now-failing row.
    const { bodyId, manager, build, width, right, narrow } = narrowable();
    const clean = await build();
    const before = right();
    manager.execute(
      push(manager.document, bodyId, -7, clean.featureWarnings, RIGHT)
    );
    const built = await build();
    expect(width()).toBeCloseTo(3, 6);
    const repeat = push(
      manager.document,
      bodyId,
      7,
      built.featureWarnings,
      RIGHT
    );
    // Applied at once, it folds: the two moves cancel and the row goes.
    expect(resolveCommand(repeat, manager.document).kind).toBe(
      'feature.delete'
    );

    narrow();
    const failed = await build();
    const offset = listFeaturesInOrder(manager.document).at(-1)!;
    expect(
      failed.featureWarnings?.some(
        (warning) =>
          warning.featureId === offset.featureId &&
          (warning.kind === 'build-failed' || warning.kind === 'refusal')
      )
    ).toBe(true);
    expect(right()).toBeCloseTo(before - 7, 6);

    expect(resolveCommand(repeat, manager.document).kind).toBe(
      'feature.direct-edit'
    );
    manager.execute(repeat);
    await build();
    expect(offsetRows(manager.document)).toEqual([-7, 7]);
    expect(width()).toBeCloseTo(10, 6);
  });
});
