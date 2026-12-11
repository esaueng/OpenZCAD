import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, resolveCommand } from '@openzcad/command-system';
import { listFeaturesInOrder } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type {
  BodyId,
  BodyRepresentation,
  ProjectDocument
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

function topFace(body: Pick<BodyRepresentation, 'topology'>) {
  const face = body.topology?.faces.find(
    (candidate) => candidate.reference?.lineageName === TOP
  );
  if (!face) throw new Error('The union top face lost its name.');
  return face;
}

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

  function push(document: ProjectDocument, bodyId: BodyId, offset: number) {
    const body = document.derived.bodyRepresentations[bodyId]!;
    const face = topFace(body);
    const plan = planFaceOffset({
      document,
      bodyId,
      face,
      faceHash: face.hash,
      offset,
      localOnly: true
    });
    if (plan?.kind !== 'direct-edit') throw new Error('Expected a local push.');
    return plan.command;
  }

  it('folds into the Offset face and builds the summed move', async () => {
    const model = await filletedUnion(adapter, { heightEdit: false });
    const { bodyId } = model;
    const manager = new CommandManager(model.document);

    manager.execute(push(manager.document, bodyId, -3));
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

    const second = push(manager.document, bodyId, -1.5);
    expect(resolveCommand(second, manager.document).kind).toBe(
      'feature.update'
    );
    manager.execute(second);
    expect(offsetRows(manager.document)).toEqual([-4.5]);
    const folded = await synced(manager.document, bodyId);

    const once = new CommandManager(model.document);
    once.execute(push(model.document, bodyId, -4.5));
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
    manager.execute(push(manager.document, bodyId, -40));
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
        resolveCommand(push(manager.document, bodyId, offset), manager.document)
          .kind
      ).toBe('feature.direct-edit');
    }
    manager.execute(push(manager.document, bodyId, -1));
    expect(offsetRows(manager.document)).toEqual([-40, -1]);
  });
});
