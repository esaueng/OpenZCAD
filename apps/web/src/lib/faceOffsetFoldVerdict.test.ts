import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { CommandManager, resolveCommand } from '@openzcad/command-system';
import {
  toUserId,
  type BodyId,
  type FaceTopology,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { directEditVerdict } from './directEditVerdict';
import { planFaceOffset } from './interaction/faceOffsetPlan';
import { offsetPreviewRejection } from './interaction/offsetPreview';

/**
 * A second drag of the face the newest Offset face moved folds into that
 * feature. Its rebuild then reports on that feature's id, not on the id the
 * appended form would have created, so both verdicts must read that one.
 */
function fixture() {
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
  const plan = (base: ProjectDocument, offset: number) => {
    const planned = planFaceOffset({
      document: base,
      bodyId,
      face,
      faceHash: face.hash,
      offset,
      localOnly: true
    });
    if (planned?.kind !== 'direct-edit') throw new Error('Expected a push.');
    return planned.command;
  };
  const manager = new CommandManager(document);
  manager.execute(plan(document, 5));
  const tip = listFeaturesInOrder(manager.document).at(-1)!;
  return { bodyId, plan, base: manager.document, tip: tip.featureId };
}

const refusal = (featureId: FeatureId): FeatureWarning => ({
  featureId,
  featureName: 'Offset face',
  message: 'Feature "Offset face": the face cannot move that far.',
  kind: 'refusal'
});

describe('a push/pull folded into the newest Offset face', () => {
  it('is planned as a fold, attributed to that feature', () => {
    const { base, plan, tip } = fixture();
    const command = plan(base, -2);
    expect(command.kind).toBe('feature.direct-edit');
    const resolved = resolveCommand(command, base);
    expect(resolved.kind).toBe('feature.update');
    expect(resolved.amends).toBe(tip);
  });

  it('is refused by the folded feature’s own record, at commit and in preview', () => {
    const { base, bodyId, plan, tip } = fixture();
    const command = plan(base, -2);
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
});
