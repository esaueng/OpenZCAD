import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { rowExportScope, type RowExportBuild } from './rowExportScope';

/** A Base box, and a Stock box rounded by "Round" under a new body id. */
function row() {
  let document = createProjectDocument('Row', toUserId('user_row_scope'));
  document = addPrimitiveFeature(document, {
    name: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 6, height: 6, depth: 6 }
  });
  const base = document.bodyOrder.at(-1)!;
  document = addPrimitiveFeature(document, {
    name: 'Stock',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 5 }
  });
  const stock = document.bodyOrder.at(-1)!;
  const rounded = filletEdges(document, {
    name: 'Round',
    targetBodyId: stock,
    edgeHashes: [1],
    size: 1
  });
  return { document: rounded.document, base, stock, round: rounded.bodyId };
}

function failure(document: ProjectDocument, name: string): FeatureWarning {
  const feature = listFeaturesInOrder(document).find(
    (entry) => entry.name === name
  )!;
  return {
    featureId: feature.featureId,
    featureName: name,
    kind: 'build-failed',
    message: 'failed'
  };
}

/** The row's build: these bodies written, these built, these failures. */
function build(
  written: [BodyId, string][],
  consumed: BodyId[],
  featureWarnings: FeatureWarning[] = []
): RowExportBuild {
  return {
    bodies: written.map(([bodyId, name]) => ({ bodyId, name })),
    built: [
      ...written.map(([bodyId]) => ({ bodyId, consumed: false })),
      ...consumed.map((bodyId) => ({ bodyId, consumed: true }))
    ],
    featureWarnings,
    sketchProjections: {}
  };
}

describe('the export scope of a configuration row (F06)', () => {
  it('writes every body of a sound row and owes no note', () => {
    const { document, base, stock, round } = row();
    expect(
      rowExportScope(
        document,
        build(
          [
            [base, 'Base'],
            [round, 'Stock']
          ],
          [stock]
        )
      )
    ).toEqual({
      excludedBodyIds: [],
      written: 2,
      heldOut: 0,
      stale: 0,
      note: null
    });
  });

  it('holds back the input a failed step leaves standing', () => {
    const { document, base, stock, round } = row();
    const scope = rowExportScope(
      document,
      build(
        [
          [base, 'Base'],
          [round, 'Stock']
        ],
        [stock],
        [failure(document, 'Round')]
      )
    );
    expect(scope.excludedBodyIds).toEqual([round]);
    expect(scope).toMatchObject({ written: 1, heldOut: 1, stale: 0 });
    expect(scope.note).toBe(
      'Stock not exported: “Round” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.'
    );
  });

  it('names a body the row’s failed feature built nothing for', () => {
    const { document, base } = row();
    // The Stock failed, so nothing was built for it or for the Round.
    const scope = rowExportScope(
      document,
      build([[base, 'Base']], [], [failure(document, 'Stock')])
    );
    expect(scope.excludedBodyIds).toEqual([]);
    expect(scope).toMatchObject({ written: 1, heldOut: 1 });
    expect(scope.note).toContain('“Stock” failed to rebuild');
  });

  it('refuses a row a failure leaves nothing of, with the reason', () => {
    const { document, stock, round } = row();
    expect(() =>
      rowExportScope(
        document,
        build([[round, 'Stock']], [stock], [failure(document, 'Round')])
      )
    ).toThrow(
      'Stock not exported: “Round” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.'
    );
    // A row with no body at all is the kernel's to refuse, as before.
    expect(rowExportScope(document, build([], []))).toMatchObject({
      written: 0,
      heldOut: 0,
      note: null
    });
  });
});
