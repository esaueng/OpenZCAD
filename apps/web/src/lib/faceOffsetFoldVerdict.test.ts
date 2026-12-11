import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  CommandManager,
  foldedFaceOffset,
  resolveCommand
} from '@openzcad/command-system';
import {
  toUserId,
  type BodyId,
  type FaceTopology,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { createdFeatureId } from './directEdit';
import { directEditVerdict } from './directEditVerdict';
import { planFaceOffset } from './interaction/faceOffsetPlan';
import { offsetPreviewRejection } from './interaction/offsetPreview';

/**
 * A second drag of the face the newest Offset face moved folds into that
 * feature. Its rebuild then reports on that feature's id, not on the id the
 * appended form would have created, so both verdicts must read that one.
 */
function fixture(first = 5) {
  const document = addPrimitiveFeature(
    createProjectDocument('Fold verdict', toUserId('user_fold_verdict')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }
  );
  const bodyId = document.bodyOrder[0] as BodyId;
  const block = listFeaturesInOrder(document)[0]!;
  const face: FaceTopology = {
    topologyId: 'face_top',
    hash: 7,
    reference: {
      kind: 'face',
      producingFeatureId: block.featureId,
      lineageName: 'box.face.local',
      currentHash: 7,
      witnessVersion: 1,
      witness: {
        surfaceType: 'plane',
        perimeter: 40_000_000,
        centroid: null,
        analytic: { kind: 'none' },
        closure: { u: 'open', v: 'open' }
      }
    },
    triangleStart: 0,
    triangleCount: 0,
    geometry: {
      surfaceType: 'plane',
      area: 100,
      center: { x: 5, y: 5, z: 10 },
      normal: { x: 0, y: 0, z: 1 }
    }
  };
  document.derived.bodyRepresentations[bodyId] = {
    bodyId,
    name: 'Block',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: new Float32Array(),
      indices: new Uint32Array()
    },
    faceCount: 1,
    color: '#cccccc',
    exportableStep: true,
    consumed: false,
    volume: 1000,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    topology: { faces: [face], edges: [] }
  };
  // Planned on a state this session saw build with no warning at all.
  // `null`: the session holds no typed record for that state.
  const plan = (
    base: ProjectDocument,
    offset: number,
    picked = face,
    featureWarnings: readonly FeatureWarning[] | null = []
  ) => {
    const planned = planFaceOffset({
      document: base,
      bodyId,
      face: picked,
      faceHash: picked.hash,
      offset,
      localOnly: true,
      ...(featureWarnings ? { featureWarnings } : {})
    });
    if (planned?.kind !== 'direct-edit') throw new Error('Expected a push.');
    return planned.command;
  };
  const manager = new CommandManager(document);
  manager.execute(plan(document, first));
  const tip = listFeaturesInOrder(manager.document).at(-1)!;
  // The face where that Offset face put it, as the rebuild publishes it.
  const moved: FaceTopology = {
    ...face,
    hash: 8,
    reference: { ...face.reference!, currentHash: 8 },
    geometry: {
      ...face.geometry!,
      center: { x: 5, y: 5, z: 10 + first }
    }
  };
  const again = (
    base: ProjectDocument,
    offset: number,
    featureWarnings?: readonly FeatureWarning[] | null
  ) => plan(base, offset, moved, featureWarnings);
  return { bodyId, plan, again, base: manager.document, tip: tip.featureId };
}

const refusal = (featureId: FeatureId): FeatureWarning => ({
  featureId,
  featureName: 'Offset face',
  message: 'Feature "Offset face": the face cannot move that far.',
  kind: 'refusal'
});

describe('a push/pull folded into the newest Offset face', () => {
  it('is planned as a fold, attributed to that feature', () => {
    const { base, plan, again, tip } = fixture();
    const command = again(base, -2);
    expect(command.kind).toBe('feature.direct-edit');
    const resolved = resolveCommand(command, base);
    expect(resolved.kind).toBe('feature.update');
    expect(resolved.amends).toBe(tip);
    // A drag from where the face was before it moved is not a repeat of it.
    expect(resolveCommand(plan(base, -2), base).amends).toBeUndefined();
  });

  it('is planned as a fold only when the session saw that feature build', () => {
    const { base, again, tip } = fixture();
    // The same pick, where the feature would have put the face: without a
    // build record, or with one that says the feature failed, it appends.
    for (const warnings of [null, [refusal(tip)]]) {
      expect(resolveCommand(again(base, -2, warnings), base).kind).toBe(
        'feature.direct-edit'
      );
    }
    // Another feature's failure does not withhold it.
    expect(
      resolveCommand(
        again(base, -2, [refusal('feature_older' as FeatureId)]),
        base
      ).amends
    ).toBe(tip);
  });

  it('is refused by the folded feature’s own record, at commit and in preview', () => {
    const { base, bodyId, again, tip } = fixture();
    const command = again(base, -2);
    const derived = (warnings: FeatureWarning[]) => ({
      ...base.derived,
      warnings: warnings.map((entry) => entry.message),
      featureWarnings: warnings
    });
    const refused = derived([refusal(tip)]);
    expect(
      directEditVerdict({
        command,
        targetBodyId: bodyId,
        derived: refused,
        base,
        documentMoved: false
      })
    ).not.toBeNull();
    expect(
      offsetPreviewRejection({
        label: command.label,
        bodyId,
        command,
        amends: tip,
        derived: refused,
        documentMoved: false
      })
    ).not.toBeNull();
    // An earlier, already failing Offset face is not this edit's refusal.
    const elsewhere = derived([refusal('feature_older' as FeatureId)]);
    expect(
      directEditVerdict({
        command,
        targetBodyId: bodyId,
        derived: elsewhere,
        base,
        documentMoved: false
      })
    ).toBeNull();
  });

  it('states the limit in the drag’s own travel, at commit and in preview', () => {
    // The face already moved -2; the kernel refuses a folded total of -9 at
    // -6.4, so this drag has 4.4 left, and "Keep" must offer that.
    const { base, bodyId, again, tip } = fixture(-2);
    const command = again(base, -7);
    expect(resolveCommand(command, base).amends).toBe(tip);
    const limited: FeatureWarning = {
      ...refusal(tip),
      message:
        'Feature "Offset face": A neighbouring face would shrink to nothing past -6.4. Try a smaller offset.',
      kernelRefusal: {
        family: 'direct-edit',
        category: 'invalid_input',
        code: 'offset-collapse',
        limit: -6.4
      }
    };
    const derived = {
      ...base.derived,
      warnings: [limited.message],
      featureWarnings: [limited]
    };
    const preview = offsetPreviewRejection({
      label: command.label,
      bodyId,
      command,
      amends: tip,
      foldedOffset: foldedFaceOffset(base, tip),
      derived,
      documentMoved: false
    });
    expect(preview?.limit).toBeCloseTo(-4.4, 12);
    const commit = directEditVerdict({
      command,
      targetBodyId: bodyId,
      derived,
      base,
      documentMoved: false
    });
    expect(commit?.limit).toBeCloseTo(-4.4, 12);
    // An appended drag's limit is its own already.
    expect(
      offsetPreviewRejection({
        label: command.label,
        bodyId,
        command,
        derived: {
          ...derived,
          featureWarnings: [
            { ...limited, featureId: createdFeatureId(command)! }
          ]
        },
        documentMoved: false
      })?.limit
    ).toBe(-6.4);
  });
});
