import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  listFeaturesInOrder,
  transformBody
} from './index';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type * as NodeQueries from './node-queries';
import { affectedFeatureTargets } from './affected-feature-targets';
import type * as SketchReadProvenance from './sketch-read-provenance';

/** Each whole-document sketch lookup and stale-read check the walk makes. */
const counts = vi.hoisted(() => ({ scans: 0, reads: 0 }));

vi.mock('./node-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeQueries>();
  return {
    ...actual,
    findSketch: (...args: Parameters<typeof actual.findSketch>) => {
      counts.scans += 1;
      return actual.findSketch(...args);
    },
    listNodesByKind: (...args: Parameters<typeof actual.listNodesByKind>) => {
      counts.scans += 1;
      return actual.listNodesByKind(...args);
    }
  };
});
vi.mock('./sketch-read-provenance', async (importOriginal) => {
  const actual = await importOriginal<typeof SketchReadProvenance>();
  return {
    ...actual,
    featureReadsStaleSketch: (
      ...args: Parameters<typeof actual.featureReadsStaleSketch>
    ) => {
      counts.reads += 1;
      return actual.featureReadsStaleSketch(...args);
    }
  };
});

describe('the affected-feature walk over many projecting sketches (#2445)', () => {
  it('stays linear in the history', () => {
    const SKETCHES = 250;
    const PRIMITIVES = 250;
    let document = addPrimitiveFeature(
      createProjectDocument('Many sketches', toUserId('user_lookups')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    const blockId = document.bodyOrder[0]!;
    document = transformBody(document, {
      name: 'Scale',
      targetBodyId: blockId,
      translation: { x: 0, y: 0, z: 0 },
      scale: 2
    }).document;
    const projections: string[] = [];
    for (let i = 0; i < SKETCHES; i += 1) {
      const added = addSketchFeature(document, {
        name: `Sketch ${i}`,
        planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
        objects: [
          {
            objectKind: 'line',
            x1: -10,
            y1: 5,
            x2: 10,
            y2: 5,
            construction: true
          }
        ]
      });
      document = added.document;
      const sketch = Object.values(document.nodes).find(
        (node) => node.kind === 'sketch' && node.sketchId === added.sketchId
      );
      if (sketch?.kind === 'sketch') projections.push(...sketch.objectIds);
    }
    for (let i = 0; i < PRIMITIVES; i += 1)
      document = addPrimitiveFeature(document, {
        name: `Part ${i}`,
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      });
    // Each sketch's line is an unused construction projection of the Block.
    const projected: ProjectDocument = structuredClone(document);
    for (const objectId of projections) {
      const node = projected.nodes[objectId];
      if (node?.kind !== 'sketch-object') throw new Error('No line.');
      (node.data as { projection?: unknown }).projection = {
        mode: 'linked',
        source: { bodyId: blockId, edgeReference: {} }
      };
    }
    const scale = listFeaturesInOrder(projected).find(
      (feature) => feature.name === 'Scale'
    )!;
    counts.scans = 0;
    counts.reads = 0;
    expect(
      affectedFeatureTargets(projected, scale.featureId).map(
        (target) => target.featureName
      )
    ).toEqual(['Scale']);
    // One index of the sketches, not one scan per sketch per later feature
    // (62,750 before #2445), and no stale-read check for a feature that
    // names none of the projecting sketches.
    // Exactly one: the mocks reach the walk's own imports.
    expect(counts.scans).toBe(1);
    expect(counts.reads).toBe(0);
  });
});
