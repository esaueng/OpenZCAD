import {
  addPrimitiveFeature,
  createProjectDocument,
  directEditBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type DerivedState,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { describe, expect, it, vi } from 'vitest';
import { createRefusalHarvester, newRefusingWarnings } from './refusalHarvest';

function candidate(): { document: ProjectDocument; featureId: string } {
  let document = addPrimitiveFeature(
    createProjectDocument('Private', toUserId('user_private')),
    {
      name: 'Boss',
      primitiveKind: 'cylinder',
      dimensions: { radius: 6, height: 10 }
    }
  );
  const bodyId = document.bodyOrder[0]!;
  document = directEditBody(document, {
    name: 'Resize',
    targetBodyId: bodyId,
    operation: {
      kind: 'resize-cylindrical-face',
      faceHash: 11,
      sourceRadius: 6,
      sourceAxisStart: { x: 0, y: 0, z: 0 },
      sourceAxisEnd: { x: 0, y: 0, z: 10 },
      concavity: 'boss',
      radius: 7
    }
  }).document;
  return {
    document,
    featureId: listFeaturesInOrder(document).at(-1)!.featureId
  };
}

function derivedState(featureWarnings: FeatureWarning[]): DerivedState {
  return {
    bodyRepresentations: {},
    exportableBodyIds: [],
    warnings: [],
    updatedAt: '',
    featureWarnings
  };
}

function refusal(
  featureId: string,
  kind: FeatureWarning['kind'] = 'build-failed'
): FeatureWarning {
  return {
    featureId: featureId as FeatureWarning['featureId'],
    featureName: 'Resize',
    message: 'Feature "Resize": move-face does not support face 13 (sphere)',
    kind,
    kernelRefusal: {
      family: 'direct-edit',
      operation: 'resize-cylindrical-face',
      category: 'unsupported',
      code: 'unsupported_move_face',
      reason: 'unsupported_neighbor',
      neighborSurfaceType: 'sphere'
    }
  };
}

describe('refusal harvest', () => {
  it('finds only refusals the build on screen did not already have', () => {
    const { featureId } = candidate();
    const derived = {
      featureWarnings: [
        refusal(featureId),
        refusal('feat_old'),
        refusal('feat_advice', 'advisory')
      ]
    };
    expect(
      newRefusingWarnings(derived, [refusal('feat_old')]).map(
        (warning) => warning.featureId
      )
    ).toEqual([featureId]);
  });

  it('keeps the latest capture of a repeated preview until it is cleared', () => {
    const { document, featureId } = candidate();
    const harvester = createRefusalHarvester();
    const derived = derivedState([refusal(featureId)]);
    const baseline = { featureWarnings: [] };
    const first = harvester.observe(document, derived, baseline);
    const second = harvester.observe({ ...document }, { ...derived }, baseline);
    // The capture is the document and its warning; nothing derived from them.
    expect(first).toEqual({ document, warning: refusal(featureId) });
    expect(second).not.toBe(first);
    expect(harvester.latest()).toBe(second);
    harvester.clear();
    expect(harvester.latest()).toBeNull();
  });

  it('drops the held capture once a later attempt builds', () => {
    const { document, featureId } = candidate();
    const onClear = vi.fn();
    const harvester = createRefusalHarvester({ onClear });
    const derived = derivedState([refusal(featureId)]);
    harvester.observe(document, derived, { featureWarnings: [] });
    expect(harvester.latest()).not.toBeNull();
    expect(
      harvester.observe(
        document,
        { ...derived, featureWarnings: [] },
        { featureWarnings: [] }
      )
    ).toBeNull();
    expect(harvester.latest()).toBeNull();
    expect(onClear).toHaveBeenCalledOnce();
  });
});
