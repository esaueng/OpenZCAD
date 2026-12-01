import { describe, expect, it } from 'vitest';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  affectedFeatureTargets,
  bodyDependents
} from './affected-feature-targets';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  listNodesByKind
} from './index';

/**
 * F06 (#2464): `bodyDependents` is the edit walk seeded with one body, as
 * an export's and a check's scope read a pinned part's dependents.
 */
function twoBoxes() {
  let document = addPrimitiveFeature(
    createProjectDocument('Dependents', toUserId('user_dependents')),
    {
      name: 'A',
      bodyName: 'A',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 4, depth: 4 }
    }
  );
  const a = document.bodyOrder.at(-1)!;
  document = addPrimitiveFeature(document, {
    name: 'B',
    bodyName: 'B',
    primitiveKind: 'box',
    dimensions: { width: 4, height: 4, depth: 4 }
  });
  const b = document.bodyOrder.at(-1)!;
  return { document, a, b };
}

function featureOf(document: ProjectDocument, bodyId: BodyId): FeatureNode {
  return listNodesByKind(document, 'feature').find(
    (node) => node.bodyId === bodyId
  )!;
}

function withNode(
  document: ProjectDocument,
  node: FeatureNode
): ProjectDocument {
  return { ...document, nodes: { ...document.nodes, [node.id]: node } };
}

describe('bodyDependents', () => {
  it('counts a suppressed step that hands a dependent on under its own id', () => {
    const { document: base, a, b } = twoBoxes();
    const cut = booleanBodies(base, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [a, b]
    });
    const cutNode = featureOf(cut.document, cut.bodyId);
    const document = withNode(cut.document, {
      ...cutNode,
      metadata: { ...cutNode.metadata, [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
    expect(bodyDependents(document, a).bodies).toEqual(
      new Set([a, cut.bodyId])
    );
    // The app's edit walk of A is as it was: a stand-in only on request.
    const featureA = featureOf(document, a).featureId;
    expect(
      affectedFeatureTargets(document, featureA).map((t) => t.resultBodyId)
    ).toEqual([a]);
    expect(
      affectedFeatureTargets(document, featureA, { standIns: true }).map(
        (t) => t.resultBodyId
      )
    ).toEqual([a, cut.bodyId]);
  });

  it('reads a kind it does not know by what its data names, and never throws for it', () => {
    const { document: base, a, b } = twoBoxes();
    // A later step of a kind this walk has no case for, on A.
    const template = featureOf(base, b);
    const later = (id: string, target: BodyId): FeatureNode =>
      ({
        ...template,
        id: `node_${id}`,
        featureId: `feature_${id}`,
        bodyId: `body_${id}` as BodyId,
        name: id,
        data: { featureKind: 'future-kind', targetBodyId: target }
      }) as unknown as FeatureNode;
    let document = withNode(base, later('on_a', a));
    document = withNode(document, later('on_b', b));
    document = {
      ...document,
      featureOrder: [
        ...document.featureOrder,
        'feature_on_a' as never,
        'feature_on_b' as never
      ]
    };
    expect(bodyDependents(document, a).bodies).toEqual(
      new Set([a, 'body_on_a' as BodyId])
    );
    // An edit is still refused rather than validated by a guess.
    expect(() =>
      affectedFeatureTargets(document, featureOf(document, a).featureId)
    ).toThrow(/unhandled feature kind "future-kind"/);
  });
});
