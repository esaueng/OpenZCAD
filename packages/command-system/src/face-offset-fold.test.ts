import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder,
  type DirectEditInput
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FeatureId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  CommandManager,
  commandFactories,
  composeCommands,
  faceOffsetFold,
  replayCommands,
  resolveCommand
} from './index';

const v = (x: number, y: number, z: number): Vector3 => ({ x, y, z });

function reference(
  producingFeatureId: FeatureId,
  lineageName: string,
  currentHash: number
): FaceTopologyReferenceV5 {
  return {
    kind: 'face',
    producingFeatureId,
    lineageName,
    currentHash,
    witnessVersion: 1,
    witness: {
      surfaceType: 'plane',
      perimeter: 40_000_000,
      centroid: null,
      analytic: { kind: 'none' },
      closure: { u: 'open', v: 'open' }
    }
  };
}

interface PickedFace {
  bodyId: BodyId;
  hash: number;
  reference: FaceTopologyReferenceV5;
  normal: Vector3;
  /** The face's vertex centroid where it was picked. */
  center: Vector3;
}

function face(
  topologyId: string,
  picked: Omit<PickedFace, 'bodyId'>
): FaceTopology {
  return {
    topologyId,
    hash: picked.hash,
    reference: picked.reference,
    triangleStart: 0,
    triangleCount: 0,
    geometry: {
      surfaceType: 'plane',
      area: 100,
      center: picked.center,
      normal: picked.normal
    }
  };
}

/**
 * Two boxes whose derived bodies publish named faces, as the exact rebuild
 * does: a face a direct edit moved keeps its name, so a repeat pick of it
 * names the same face the earlier Offset face stored.
 */
function fixture() {
  let document = createProjectDocument('Fold', toUserId('user_test'));
  for (const name of ['Block', 'Other'])
    document = addPrimitiveFeature(document, {
      name,
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
  const [bodyId, otherBodyId] = document.bodyOrder as [BodyId, BodyId];
  const [block, other] = listFeaturesInOrder(document);
  const top: PickedFace = {
    bodyId,
    hash: 101,
    reference: reference(block!.featureId, 'box/face:top', 101),
    normal: v(0, 0, 1),
    center: v(5, 5, 10)
  };
  const side: PickedFace = {
    bodyId,
    hash: 102,
    reference: reference(block!.featureId, 'box/face:right', 102),
    normal: v(1, 0, 0),
    center: v(10, 5, 5)
  };
  const otherTop: PickedFace = {
    bodyId: otherBodyId,
    hash: 201,
    reference: reference(other!.featureId, 'box/face:top', 201),
    normal: v(0, 0, 1),
    center: v(5, 5, 10)
  };
  const representation = (id: BodyId, faces: FaceTopology[]) => ({
    bodyId: id,
    name: id,
    source: 'primitive' as const,
    mesh: {
      kind: 'mesh' as const,
      vertices: new Float32Array(),
      indices: new Uint32Array()
    },
    faceCount: faces.length,
    color: '#cccccc',
    exportableStep: true,
    consumed: false,
    volume: 1000,
    bbox: { min: v(0, 0, 0), max: v(10, 10, 10) },
    topology: { faces, edges: [] }
  });
  document.derived.bodyRepresentations[bodyId] = representation(bodyId, [
    face('face_top', top),
    face('face_right', side)
  ]);
  document.derived.bodyRepresentations[otherBodyId] = representation(
    otherBodyId,
    [face('face_other_top', otherTop)]
  );
  return { document, top, side, otherTop };
}

function input(picked: PickedFace, offset: number | string): DirectEditInput {
  return {
    name: 'Offset face',
    targetBodyId: picked.bodyId,
    operation: {
      kind: 'offset-face',
      faceHash: picked.hash,
      faceReference: picked.reference,
      sourceSurfaceType: 'plane',
      sourceArea: 100,
      sourceCenter: picked.center,
      sourceNormal: picked.normal,
      offset
    }
  };
}

const offsetFace = (picked: PickedFace, offset: number | string) =>
  commandFactories.offsetFace(input(picked, offset));

/**
 * The same face picked again once the Offset faces before it moved it
 * `travel` along its normal: a new hash, the same name, a moved centre.
 */
function moved(picked: PickedFace, travel: number, hash = 0): PickedFace {
  const { center: c, normal: n } = picked;
  return {
    ...picked,
    hash: hash || picked.hash,
    reference: { ...picked.reference, currentHash: hash || picked.hash },
    center: v(c.x + n.x * travel, c.y + n.y * travel, c.z + n.z * travel)
  };
}

function offsetRows(document: ProjectDocument) {
  return listFeaturesInOrder(document).flatMap((feature) =>
    feature.data.featureKind === 'direct-edit' &&
    (feature.data.operation.kind === 'offset-face' ||
      feature.data.operation.kind === 'offset-faces')
      ? [
          {
            featureId: feature.featureId,
            offset: feature.data.operation.offset
          }
        ]
      : []
  );
}

describe('a repeat push/pull of the newest Offset face', () => {
  it('folds into that feature, one undo step per drag', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    const [first] = offsetRows(manager.document);
    manager.execute(offsetFace(moved(top, 5, 111), -2));
    manager.execute(offsetFace(moved(top, 3, 112), 0.25));
    expect(offsetRows(manager.document)).toEqual([
      { featureId: first!.featureId, offset: 3.25 }
    ]);
    expect(manager.undoLabel).toBe('Offset face');
    expect(manager.document.commandLog.slice(-2).map((c) => c.kind)).toEqual([
      'feature.update',
      'feature.update'
    ]);

    manager.undo();
    expect(offsetRows(manager.document)).toEqual([
      { featureId: first!.featureId, offset: 3 }
    ]);
    manager.undo();
    expect(offsetRows(manager.document)).toEqual([
      { featureId: first!.featureId, offset: 5 }
    ]);
    manager.undo();
    expect(offsetRows(manager.document)).toEqual([]);
    manager.redo();
    manager.redo();
    expect(offsetRows(manager.document)).toEqual([
      { featureId: first!.featureId, offset: 3 }
    ]);
    manager.redo();
    expect(offsetRows(manager.document)).toEqual([
      { featureId: first!.featureId, offset: 3.25 }
    ]);
  });

  it('replays from the log it records', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    manager.execute(offsetFace(moved(top, 5), -2));
    const replayed = replayCommands(document, manager.document.commandLog);
    expect(offsetRows(replayed)).toEqual(offsetRows(manager.document));
  });

  it('removes the feature when the moves cancel out', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    const rows = listFeaturesInOrder(manager.document).length;
    manager.execute(offsetFace(moved(top, 5), -5));
    expect(offsetRows(manager.document)).toEqual([]);
    expect(listFeaturesInOrder(manager.document)).toHaveLength(rows - 1);
    expect(manager.document.commandLog.at(-1)?.kind).toBe('feature.delete');
    manager.undo();
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: 5 })
    ]);
  });

  it('decides on the document it is applied to, not the one it was built on', () => {
    const { document, top } = fixture();
    const built = offsetFace(moved(top, 5), -2);
    const manager = new CommandManager(document);
    // Built before the first edit landed, applied after it.
    manager.execute(offsetFace(top, 5));
    expect(resolveCommand(built, document).kind).toBe('feature.direct-edit');
    manager.execute(built);
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: 3 })
    ]);
    // And applied to the document before it, it appends.
    expect(offsetRows(built.apply(document))).toEqual([
      expect.objectContaining({ offset: -2 })
    ]);
  });

  it('names the folded feature for validation', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    const [first] = offsetRows(manager.document);
    const repeat = offsetFace(moved(top, 5), 1);
    expect(resolveCommand(repeat, manager.document).amends).toBe(
      first!.featureId
    );
    expect(resolveCommand(repeat, document).amends).toBeUndefined();
  });

  it('resolves inside a composed command and a transaction', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    manager.execute(
      composeCommands('Offset face', [offsetFace(moved(top, 5), 1)])
    );
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: 6 })
    ]);
    manager.runTransaction('Offset face', [
      offsetFace(moved(top, 6), 1),
      offsetFace(moved(top, 7), 1)
    ]);
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: 8 })
    ]);
    const replayed = replayCommands(document, manager.document.commandLog);
    expect(offsetRows(replayed)).toEqual(offsetRows(manager.document));
  });

  it('appends for another face, another body or an intervening feature', () => {
    const { document, top, side, otherTop } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    manager.execute(offsetFace(side, 1));
    expect(offsetRows(manager.document)).toHaveLength(2);
    manager.execute(offsetFace(otherTop, 1));
    expect(offsetRows(manager.document)).toHaveLength(3);
    // The tip is now the other body's offset: the first body's top appends.
    manager.execute(offsetFace(moved(top, 5), 1));
    expect(offsetRows(manager.document)).toHaveLength(4);
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Later',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      })
    );
    manager.execute(offsetFace(moved(top, 6), 1));
    expect(offsetRows(manager.document)).toHaveLength(5);
  });

  it('appends after a suppressed or rolled-back Offset face', () => {
    for (const key of [
      FEATURE_SUPPRESSED_METADATA_KEY,
      FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY
    ]) {
      const { document, top } = fixture();
      const manager = new CommandManager(document);
      manager.execute(offsetFace(top, 5));
      const tip = listFeaturesInOrder(manager.document).at(-1)!;
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: tip.id,
          metadata: { [key]: true }
        })
      );
      expect(
        faceOffsetFold(manager.document, input(moved(top, 5), 1))
      ).toBeNull();
      manager.execute(offsetFace(moved(top, 5), 1));
      expect(offsetRows(manager.document)).toHaveLength(2);
    }
  });

  it('folds into the active feature just before the rollback marker', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Later',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      })
    );
    const later = listFeaturesInOrder(manager.document).at(-1)!;
    manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: later.id,
        metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
      })
    );
    manager.execute(offsetFace(moved(top, 5), 2));
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: 7 })
    ]);
    // A cancelling move appends there: something still follows the feature.
    expect(
      faceOffsetFold(manager.document, input(moved(top, 7), -7))
    ).toBeNull();
  });

  it('appends after a multi-face offset set', () => {
    const { document, top, side } = fixture();
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.directEditBody({
        name: 'Offset faces',
        targetBodyId: top.bodyId,
        operation: {
          kind: 'offset-faces',
          faceHash: top.hash,
          faceReference: top.reference,
          sourceSurfaceType: 'plane',
          sourceArea: 100,
          sourceCenter: v(5, 5, 10),
          sourceNormal: top.normal,
          offset: 5,
          additionalFaces: [
            {
              faceHash: side.hash,
              faceReference: side.reference,
              sourceSurfaceType: 'plane',
              sourceArea: 100,
              sourceCenter: v(10, 5, 5),
              sourceNormal: side.normal
            }
          ]
        }
      })
    );
    manager.execute(offsetFace(moved(top, 5), 1));
    expect(offsetRows(manager.document)).toHaveLength(2);
  });

  it('appends for a symbolic value, a flipped normal, a different rim rule or a shared face name', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, 5));
    const base = manager.document;
    const again = moved(top, 5);
    expect(faceOffsetFold(base, input(again, 1))).not.toBeNull();
    expect(faceOffsetFold(base, input(again, 'depth / 2'))).toBeNull();
    expect(
      faceOffsetFold(base, input({ ...again, normal: v(0, 0, -1) }, 1))
    ).toBeNull();
    const draft = input(again, 1);
    if (draft.operation.kind !== 'offset-face') throw new Error('kind');
    draft.operation.ambiguousRim = 'draft';
    expect(faceOffsetFold(base, draft)).toBeNull();
    const split = structuredClone(base);
    const faces =
      split.derived.bodyRepresentations[top.bodyId]!.topology!.faces;
    faces.push({ ...faces[0]!, topologyId: 'face_top_half', hash: 909 });
    expect(faceOffsetFold(split, input(again, 1))).toBeNull();
    const nameless = input(again, 1);
    if (nameless.operation.kind !== 'offset-face') throw new Error('kind');
    delete nameless.operation.faceReference;
    expect(faceOffsetFold(base, nameless)).toBeNull();
  });

  it('appends after an Offset face that left its face where it was', () => {
    // A failed Offset face passes its body through: the face keeps its
    // place and its name. Folding a +7 into a failed -7 would delete it and
    // leave the face unmoved; appending moves it +7.
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    manager.execute(offsetFace(top, -7));
    expect(faceOffsetFold(manager.document, input(top, 7))).toBeNull();
    expect(faceOffsetFold(manager.document, input(top, -1))).toBeNull();
    manager.execute(offsetFace(top, 7));
    expect(offsetRows(manager.document)).toEqual([
      expect.objectContaining({ offset: -7 }),
      expect.objectContaining({ offset: 7 })
    ]);
    // Nor anywhere else the feature did not put it.
    expect(
      faceOffsetFold(manager.document, input(moved(top, -3), 1))
    ).toBeNull();
    // The new tip found the face unmoved and took it +7: from there, the
    // next drag folds into it.
    expect(
      faceOffsetFold(manager.document, input(moved(top, 7), 1))
    ).toMatchObject({ kind: 'amend' });
  });

  it('keeps a residual above model tolerance and drops only float noise', () => {
    const { document, top } = fixture();
    const manager = new CommandManager(document);
    // +1 mm in a document stored in inches, then -0.039 in.
    const mm = 1 / 25.4;
    manager.execute(offsetFace(top, mm));
    const fold = faceOffsetFold(
      manager.document,
      input(moved(top, mm), -0.039)
    );
    expect(fold).toMatchObject({ kind: 'amend' });
    const residual =
      fold?.kind === 'amend' && typeof fold.operation.offset === 'number'
        ? fold.operation.offset
        : NaN;
    expect(residual).toBeCloseTo(0.00037007874015748, 15);
    // Within model tolerance of zero, the moves cancel.
    expect(
      faceOffsetFold(manager.document, input(moved(top, mm), -mm + 5e-7))
    ).toMatchObject({ kind: 'remove' });

    const again = new CommandManager(document);
    again.execute(offsetFace(top, 5));
    again.execute(offsetFace(moved(top, 5), -1.9));
    expect(offsetRows(again.document)).toEqual([
      expect.objectContaining({ offset: 3.1 })
    ]);
  });

  it('appends after a feature a transaction adds at the rollback marker', () => {
    const later = () =>
      commandFactories.addPrimitive({
        name: 'Added',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      });
    const paused = () => {
      const { document, top } = fixture();
      const manager = new CommandManager(document);
      manager.execute(offsetFace(top, 5));
      manager.execute(later());
      const tail = listFeaturesInOrder(manager.document).at(-1)!;
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: tail.id,
          metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
        })
      );
      return { manager, top };
    };
    const shape = (document: ProjectDocument) =>
      listFeaturesInOrder(document).map((feature) =>
        feature.data.featureKind === 'direct-edit' &&
        feature.data.operation.kind === 'offset-face'
          ? feature.data.operation.offset
          : feature.name
      );

    const separate = paused();
    separate.manager.execute(later());
    separate.manager.execute(offsetFace(moved(separate.top, 5), 1));
    expect(offsetRows(separate.manager.document)).toHaveLength(2);

    const batched = paused();
    batched.manager.runTransaction('Add and push', [
      later(),
      offsetFace(moved(batched.top, 5), 1)
    ]);
    expect(shape(batched.manager.document)).toEqual(
      shape(separate.manager.document)
    );

    const composed = paused();
    composed.manager.execute(
      composeCommands('Add and push', [
        later(),
        offsetFace(moved(composed.top, 5), 1)
      ])
    );
    expect(shape(composed.manager.document)).toEqual(
      shape(separate.manager.document)
    );
  });
});
