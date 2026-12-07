import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  chamferEdges,
  createProjectDocument,
  directEditBody,
  filletEdges,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type FeatureId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import type { FeatureWarning } from '@openzcad/shared';
import {
  blockedByLabel,
  blockedFailures,
  builtOnFailedFeatures,
  failedFeatureIds,
  failedStepsInRepairOrder,
  failureLineage,
  featureNeedsRepair,
  featuresNeedingRepair,
  historyFailureTier,
  isStalePickWarning
} from './featureRepair';

function feature(
  id: string,
  options: { bodyId?: string; sketch?: boolean; suppressed?: boolean } = {}
): FeatureNode {
  return {
    id,
    kind: 'feature',
    name: id,
    featureId: id,
    featureKind: options.sketch ? 'sketch' : 'primitive',
    ...(options.bodyId ? { bodyId: options.bodyId } : {}),
    ...(options.suppressed
      ? { metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true } }
      : {})
  } as unknown as FeatureNode;
}

describe('featureNeedsRepair', () => {
  it('flags a live feature whose body the rebuild did not produce', () => {
    expect(featureNeedsRepair(feature('Hole', { bodyId: 'b2' }), {})).toBe(
      true
    );
    expect(
      featureNeedsRepair(feature('Hole', { bodyId: 'b2' }), { b2: {} })
    ).toBe(false);
  });

  it('never flags a suppressed feature, a sketch, or a bodyless feature', () => {
    expect(
      featureNeedsRepair(
        feature('Boss', { bodyId: 'b1', suppressed: true }),
        {}
      )
    ).toBe(false);
    expect(
      featureNeedsRepair(feature('Sketch', { bodyId: 'b1', sketch: true }), {})
    ).toBe(false);
    expect(featureNeedsRepair(feature('Param'), {})).toBe(false);
  });
});

describe('failed bodyless features', () => {
  function warning(
    featureId: string,
    kind: FeatureWarning['kind']
  ): FeatureWarning {
    return {
      featureId,
      featureName: featureId,
      message: `${featureId}: ${kind}`,
      kind
    } as FeatureWarning;
  }

  it('reads only build failures and refusals as failed', () => {
    expect([
      ...failedFeatureIds([
        warning('Move', 'build-failed'),
        warning('Union', 'refusal'),
        warning('Pattern', 'advisory'),
        warning('Boss', 'suppressed')
      ])
    ]).toEqual(['Move', 'Union']);
    expect(failedFeatureIds(undefined).size).toBe(0);
  });

  it('flags a failed transform even though its target body still exists', () => {
    // A transform edits its target in place and owns no body, so the body
    // check alone can never see it fail.
    const move = feature('Move');
    const failed = failedFeatureIds([warning('Move', 'build-failed')]);
    expect(featureNeedsRepair(move, { b0: {} })).toBe(false);
    expect(featureNeedsRepair(move, { b0: {} }, failed)).toBe(true);
  });

  it('keeps suppressed features and sketches out even when reported', () => {
    const failed = failedFeatureIds([
      warning('Move', 'build-failed'),
      warning('Sketch', 'build-failed')
    ]);
    expect(
      featureNeedsRepair(feature('Move', { suppressed: true }), {}, failed)
    ).toBe(false);
    expect(
      featureNeedsRepair(feature('Sketch', { sketch: true }), {}, failed)
    ).toBe(false);
  });
});

describe('featuresNeedingRepair', () => {
  it('collects the ids of every feature needing repair', () => {
    expect([
      ...featuresNeedingRepair(
        [
          feature('Base', { bodyId: 'b0' }),
          feature('Boss', { bodyId: 'b1', suppressed: true }),
          feature('Hole', { bodyId: 'b2' }),
          feature('Fillet', { bodyId: 'b3' })
        ],
        { b0: {} }
      )
    ]).toEqual(['Hole', 'Fillet']);
  });

  it('counts a failed feature whose input stands in under its id', () => {
    // ADR-017 (November 2026): the failed Fillet has a body, its input.
    expect([
      ...featuresNeedingRepair(
        [
          feature('Base', { bodyId: 'b0' }),
          feature('Fillet', { bodyId: 'b1' })
        ],
        { b0: {}, b1: {} },
        [
          {
            featureId: 'Fillet',
            featureName: 'Fillet',
            message: 'Feature "Fillet": radius too large',
            kind: 'build-failed'
          } as FeatureWarning
        ]
      )
    ]).toEqual(['Fillet']);
  });
});

describe('builtOnFailedFeatures', () => {
  /** Block → Fillet → Chamfer → Paused → Last, and an unrelated branch. */
  function history() {
    let document = addPrimitiveFeature(
      createProjectDocument('Failed upstream', toUserId('user_repair')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    let body = document.bodyOrder.at(-1)!;
    for (const name of ['Fillet', 'Chamfer', 'Paused', 'Last']) {
      const modify = name === 'Fillet' ? filletEdges : chamferEdges;
      ({ document, bodyId: body } = modify(document, {
        name,
        targetBodyId: body,
        edgeHashes: [1],
        size: 1
      }));
    }
    document = addPrimitiveFeature(document, {
      name: 'Other',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 5 }
    });
    ({ document } = chamferEdges(document, {
      name: 'Other chamfer',
      targetBodyId: document.bodyOrder.at(-1)!,
      edgeHashes: [1],
      size: 1
    }));
    const features = listFeaturesInOrder(document);
    const paused = features.find((node) => node.name === 'Paused')!;
    document = {
      ...document,
      nodes: {
        ...document.nodes,
        [paused.id]: {
          ...paused,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        }
      }
    };
    const id = (name: string) =>
      features.find((node) => node.name === name)!.featureId;
    return { document, id, features };
  }

  const named = (
    map: Map<FeatureId, FeatureNode>,
    features: readonly FeatureNode[]
  ) =>
    [...map].map(([featureId, origin]) => [
      features.find((node) => node.featureId === featureId)!.name,
      origin.name
    ]);

  it('flags every later step on the failed branch, through a suppressed one, and nothing else', () => {
    const { document, id, features } = history();
    expect(
      named(builtOnFailedFeatures(document, new Set([id('Fillet')])), features)
    ).toEqual([
      ['Chamfer', 'Fillet'],
      ['Last', 'Fillet']
    ]);
  });

  it('names the earliest failure and leaves failed steps to their own flag', () => {
    const { document, id, features } = history();
    expect(
      named(
        builtOnFailedFeatures(document, new Set([id('Fillet'), id('Chamfer')])),
        features
      )
    ).toEqual([['Last', 'Fillet']]);
    expect(builtOnFailedFeatures(document, new Set()).size).toBe(0);
  });

  it('maps every step after a failure to the earliest one, failed steps included', () => {
    const { document, id, features } = history();
    const failed = new Set([id('Fillet'), id('Chamfer'), id('Other chamfer')]);
    const lineage = failureLineage(document, failed);
    // Chamfer failed after Fillet; Paused passes Fillet's failure on to
    // Last; Other chamfer is its own first failure on another body.
    expect(named(lineage, features)).toEqual([
      ['Chamfer', 'Fillet'],
      ['Paused', 'Fillet'],
      ['Last', 'Fillet']
    ]);
    const tier = (name: string) =>
      historyFailureTier(id(name), failed.has(id(name)), lineage);
    expect(tier('Block')).toBeNull();
    expect(tier('Fillet')).toBe('root');
    expect(tier('Chamfer')).toBe('downstream');
    expect(tier('Last')).toBe('built-on-failed');
    expect(tier('Other')).toBeNull();
    expect(tier('Other chamfer')).toBe('root');
    // The chip visits the first failures, then the rest, each in order.
    expect(
      failedStepsInRepairOrder(features, failed, lineage).map(
        (node) => node.name
      )
    ).toEqual(['Fillet', 'Other chamfer', 'Chamfer']);
  });

  it('does not start a chain at a suppressed step, even when reported', () => {
    const { document, id } = history();
    expect(failureLineage(document, new Set([id('Paused')])).size).toBe(0);
    expect(failureLineage(document, new Set()).size).toBe(0);
  });
});

describe('blockedFailures', () => {
  const STALE =
    'A selected face no longer exists. Re-select the face(s) and re-create this feature.';
  const LINEAGE_STALE =
    'Direct-edit face is stale: The selected face lineage no longer exists.';
  const REFUSED =
    'This offset would drag a neighbouring rounded boss with the face.';

  /**
   * Block → five in-place face offsets on it, as the beta file had them,
   * then a second block with an offset of its own.
   */
  function history() {
    let document = addPrimitiveFeature(
      createProjectDocument('Blocked picks', toUserId('user_repair')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const offset = (name: string, targetBodyId: string) => {
      document = directEditBody(document, {
        name,
        targetBodyId: targetBodyId as never,
        operation: {
          kind: 'offset-face',
          faceHash: 1234,
          sourceSurfaceType: 'plane',
          sourceArea: 100,
          sourceCenter: { x: 0, y: 0, z: 0 },
          sourceNormal: { x: 0, y: 0, z: 1 },
          offset: -1
        }
      }).document;
    };
    const block = document.bodyOrder.at(-1)!;
    for (const name of ['Before', 'Root', 'Stale', 'Lineage', 'Own'])
      offset(name, block);
    document = addPrimitiveFeature(document, {
      name: 'Other',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 5 }
    });
    offset('Other offset', document.bodyOrder.at(-1)!);
    const features = listFeaturesInOrder(document);
    const id = (name: string) =>
      features.find((node) => node.name === name)!.featureId;
    const warn = (
      name: string,
      reason: string,
      kind: FeatureWarning['kind'] = 'build-failed',
      kernelRefusal?: FeatureWarning['kernelRefusal']
    ): FeatureWarning => ({
      featureId: id(name),
      featureName: name,
      message: `Feature "${name}": ${reason}`,
      kind,
      ...(kernelRefusal ? { kernelRefusal } : {})
    });
    return { document, id, warn };
  }

  const names = (
    document: ProjectDocument,
    map: Map<FeatureId, { root: FeatureNode; position: number }>
  ) =>
    [...map].map(([featureId, blocked]) => [
      listFeaturesInOrder(document).find(
        (node) => node.featureId === featureId
      )!.name,
      blocked.root.name,
      blocked.position
    ]);

  it('attributes a later missing or stale pick on the same body to the first failure', () => {
    const { document, warn } = history();
    const blocked = blockedFailures(document, [
      warn('Root', REFUSED, 'refusal'),
      warn('Stale', STALE),
      warn('Lineage', LINEAGE_STALE)
    ]);
    // Block is #1, Before #2, Root #3.
    expect(names(document, blocked)).toEqual([
      ['Stale', 'Root', 3],
      ['Lineage', 'Root', 3]
    ]);
    expect(blockedByLabel([...blocked.values()][0]!)).toBe('Root (#3)');
  });

  it('keeps an independent failure, and the root itself, on their own', () => {
    const { document, id, warn } = history();
    const blocked = blockedFailures(document, [
      warn('Root', REFUSED, 'refusal'),
      // Fails for its own geometry, not because its pick went missing.
      warn('Own', 'The offset face collapses a neighbouring face.')
    ]);
    expect(blocked.size).toBe(0);
    // A lone stale pick has nothing earlier to blame.
    expect(
      blockedFailures(document, [warn('Stale', STALE)]).has(id('Stale'))
    ).toBe(false);
  });

  it('leaves an ambiguous pick on its own', () => {
    // Review of #2803: the adapter's ambiguous pick shares the "face is
    // stale:" lead; an earlier failure does not explain it.
    const { document, warn } = history();
    expect(
      blockedFailures(document, [
        warn('Root', REFUSED, 'refusal'),
        warn(
          'Lineage',
          'Direct-edit face is stale: The selected face lineage resolves to multiple compatible candidates.'
        )
      ]).size
    ).toBe(0);
  });

  it('reads ambiguity from the reason, not the step name', () => {
    // Re-check of #2803: "split" in a step's name dropped its attribution.
    const { warn } = history();
    expect(
      isStalePickWarning({
        ...warn(
          'Stale',
          'Direct-edit face is stale: The selected face lineage no longer exists.'
        ),
        featureName: 'Resize split boss',
        message:
          'Feature "Resize split boss": Direct-edit face is stale: The selected face lineage no longer exists.'
      })
    ).toBe(true);
  });

  it('leaves a kind that may pick on another body on its own', () => {
    // Review of #2803: an extrude cutting the block from a start plane on a
    // second body reports that plane missing with the typed code; blaming
    // the block's earlier failure would send the user to the wrong step.
    const { document, id, warn } = history();
    const stale = listFeaturesInOrder(document).find(
      (node) => node.featureId === id('Stale')
    )!;
    const extrude = {
      ...document,
      nodes: {
        ...document.nodes,
        [stale.id]: { ...stale, featureKind: 'extrude' as const }
      }
    } as ProjectDocument;
    expect(
      blockedFailures(extrude, [
        warn('Root', REFUSED, 'refusal'),
        warn('Stale', STALE, 'build-failed', {
          family: 'reference',
          code: 'reference_missing'
        } as FeatureWarning['kernelRefusal'])
      ]).size
    ).toBe(0);
  });

  it('attributes a Thicken whose face went missing on its own body', () => {
    // Re-check of #2803: Thicken resolves its face on its target body only.
    const { document, id, warn } = history();
    const stale = listFeaturesInOrder(document).find(
      (node) => node.featureId === id('Stale')
    )!;
    const thicken = {
      ...document,
      nodes: {
        ...document.nodes,
        [stale.id]: { ...stale, featureKind: 'thicken' as const }
      }
    } as ProjectDocument;
    expect(
      names(
        thicken,
        blockedFailures(thicken, [
          warn('Root', REFUSED, 'refusal'),
          warn('Stale', STALE)
        ])
      )
    ).toEqual([['Stale', 'Root', 3]]);
  });

  it('does not reach across to another body', () => {
    const { document, warn } = history();
    expect(
      blockedFailures(document, [
        warn('Root', REFUSED, 'refusal'),
        warn('Other offset', STALE)
      ]).size
    ).toBe(0);
  });

  it('ignores advisories and a suppressed failure', () => {
    const { document, id, warn } = history();
    expect(
      blockedFailures(document, [
        warn('Root', REFUSED, 'advisory'),
        warn('Stale', STALE)
      ]).size
    ).toBe(0);
    const root = listFeaturesInOrder(document).find(
      (node) => node.featureId === id('Root')
    )!;
    const paused = {
      ...document,
      nodes: {
        ...document.nodes,
        [root.id]: {
          ...root,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        }
      }
    };
    expect(
      blockedFailures(paused, [
        warn('Root', REFUSED, 'refusal'),
        warn('Stale', STALE)
      ]).size
    ).toBe(0);
  });

  it('passes the root on through a blocked step that builds a new body', () => {
    const start = history();
    const warn = start.warn;
    let document = start.document;
    const block = listFeaturesInOrder(document).find(
      (node) => node.name === 'Block'
    )!.bodyId!;
    const round = filletEdges(document, {
      name: 'Round',
      targetBodyId: block,
      edgeHashes: [1],
      size: 1
    });
    document = round.document;
    const rounded = round.bodyId;
    document = directEditBody(document, {
      name: 'On round',
      targetBodyId: rounded,
      operation: {
        kind: 'offset-face',
        faceHash: 99,
        sourceSurfaceType: 'plane',
        sourceArea: 100,
        sourceCenter: { x: 0, y: 0, z: 0 },
        sourceNormal: { x: 0, y: 0, z: 1 },
        offset: 1
      }
    }).document;
    const ids = new Map(
      listFeaturesInOrder(document).map((node) => [node.name, node.featureId])
    );
    const late = (name: string, reason: string): FeatureWarning => ({
      featureId: ids.get(name)!,
      featureName: name,
      message: `Feature "${name}": ${reason}`,
      kind: 'build-failed'
    });
    const blocked = blockedFailures(document, [
      warn('Root', REFUSED, 'refusal'),
      late(
        'Round',
        'A selected edge no longer exists. Re-select the edges and re-create this feature.'
      ),
      late('On round', STALE)
    ]);
    expect(names(document, blocked)).toEqual([
      ['Round', 'Root', 3],
      // Picked on Round's body, which Round never built: Root still.
      ['On round', 'Root', 3]
    ]);
  });

  it('reads a typed missing reference without matching its words', () => {
    const { warn } = history();
    const typed = warn(
      'Stale',
      'Something the adapter rewords.',
      'build-failed',
      {
        family: 'reference',
        category: 'invalid_input',
        code: 'reference_missing'
      }
    );
    expect(isStalePickWarning(typed)).toBe(true);
    expect(
      isStalePickWarning(
        warn('Stale', 'A selected face is geometrically ambiguous.')
      )
    ).toBe(false);
    expect(isStalePickWarning(warn('Stale', STALE, 'advisory'))).toBe(false);
    expect(
      isStalePickWarning(
        warn('Stale', 'Edge modifier edge is stale: no lineage.')
      )
    ).toBe(true);
  });
});
