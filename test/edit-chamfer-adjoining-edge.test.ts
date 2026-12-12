import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  chamferEdges,
  createProjectDocument,
  importStepBody,
  listFeaturesInOrder,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type EdgeTopology } from '@openzcad/shared';
import { blendInputPredecessor } from '../apps/web/src/lib/inPlace/blendEdgeRemap';

/**
 * #2275: reopening a Chamfer and clicking an edge that meets the chamfered
 * one picked nothing. The chamfer shortens that edge, so its fingerprint on
 * the result is new and the input has no edge by that hash; the click was
 * refused as "reshaped". The shortened edge still lies along exactly one
 * input edge, which is the edge the edit must add.
 */

const user = toUserId('user_edit_chamfer_adjoining');
const ends = (edge: EdgeTopology) => {
  const p = edge.points;
  const n = p.length;
  return [
    [p[0]!, p[1]!, p[2]!],
    [p[n - 3]!, p[n - 2]!, p[n - 1]!]
  ];
};
const isAlong = (
  edge: EdgeTopology,
  from: [number, number, number],
  to: [number, number, number]
) => {
  const [a, b] = ends(edge);
  const same = (p: number[], q: number[]) =>
    p.every((value, index) => Math.abs(value - q[index]!) < 1e-6);
  return (same(a!, from) && same(b!, to)) || (same(a!, to) && same(b!, from));
};

describe('Edit Chamfer adds an adjoining edge', { timeout: 120_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 60_000);
  afterAll(() => adapter.dispose());

  it('maps the shortened neighbour to its input edge and builds both setbacks', async () => {
    // 60 (x) × 26 (y) × 44 (z); "top" is z = 44.
    const base = addPrimitiveFeature(
      createProjectDocument('Adjoining chamfer', user),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 26, depth: 44 }
      }
    );
    const inputId = base.bodyOrder[0]!;
    const first = await adapter.syncDocument(base);
    expect(first.warnings).toEqual([]);
    const inputEdges = first.bodyRepresentations[inputId]!.topology!.edges;
    const right = inputEdges.find((edge) =>
      isAlong(edge, [60, 0, 44], [60, 26, 44])
    )!;
    const front = inputEdges.find((edge) =>
      isAlong(edge, [0, 0, 44], [60, 0, 44])
    )!;
    expect(right).toBeDefined();
    expect(front).toBeDefined();

    const chamfered = chamferEdges(base, {
      name: 'Chamfer',
      targetBodyId: inputId,
      edgeHashes: [right.hash],
      edgeReferences: [right.reference!],
      size: 5,
      distance2: 2
    });
    const once = await adapter.syncDocument(chamfered.document);
    expect(once.warnings).toEqual([]);
    const resultEdges =
      once.bodyRepresentations[chamfered.bodyId]!.topology!.edges;
    // The front edge the viewport shows on the result, cut 5 mm short.
    const shortened = resultEdges.find((edge) =>
      isAlong(edge, [0, 0, 44], [55, 0, 44])
    )!;
    expect(shortened).toBeDefined();
    // Its fingerprint is new: the hash lookup the editor used finds nothing.
    expect(inputEdges.some((edge) => edge.hash === shortened.hash)).toBe(false);
    const input = { topology: { edges: inputEdges } };
    const predecessor = (edge: EdgeTopology) =>
      blendInputPredecessor(
        edge,
        [{ topology: { edges: resultEdges } }],
        input
      );
    expect(predecessor(shortened)).toBe(front);
    // No edge the chamfer made maps onto the input.
    const made = resultEdges.filter(
      (edge) => !inputEdges.some((input) => input.hash === edge.hash)
    );
    const mapped = made.filter((edge) => predecessor(edge) !== null);
    expect(mapped.map(ends).sort()).toEqual(
      [
        [
          [0, 0, 44],
          [55, 0, 44]
        ],
        [
          [55, 26, 44],
          [0, 26, 44]
        ],
        [
          [60, 0, 0],
          [60, 0, 42]
        ],
        [
          [60, 26, 42],
          [60, 26, 0]
        ]
      ].sort()
    );

    // The edit stores the mapped input edge beside the saved one.
    const chamferId = listFeaturesInOrder(chamfered.document).find(
      (feature) => feature.data.featureKind === 'chamfer'
    )!.featureId;
    const edited = updateFeature(chamfered.document, {
      featureId: chamferId,
      data: {
        edgeHashes: [right.hash, front.hash],
        edgeReferences: [right.reference!, front.reference!]
      }
    });
    const twice = await adapter.syncDocument(edited);
    expect(twice.warnings).toEqual([]);
    const body = twice.bodyRepresentations[chamfered.bodyId]!;
    // Both setbacks: 5 mm across the top, 2 mm down each side.
    // Both setbacks, 5 mm across the top and 2 mm down each side, and the
    // two oblique faces meeting at the corner.
    const edges = body.topology!.edges;
    expect(edges.some((edge) => isAlong(edge, [0, 5, 44], [55, 5, 44]))).toBe(
      true
    );
    expect(edges.some((edge) => isAlong(edge, [60, 0, 42], [0, 0, 42]))).toBe(
      true
    );
    expect(edges.some((edge) => isAlong(edge, [55, 5, 44], [60, 0, 42]))).toBe(
      true
    );
    // Box less two 5 × 2 bands (26 and 60 long) plus their mitred overlap.
    expect(body.volume).toBeCloseTo(60 * 26 * 44 - 5 * (26 + 60) + 50 / 3, 6);

    const step = await adapter.exportStep(edited, [chamfered.bodyId]);
    const imported = importStepBody(createProjectDocument('Round trip', user), {
      name: 'Chamfered',
      artifactId: 'adjoining-chamfer',
      sourceName: 'adjoining.step',
      stepText: step
    });
    const roundTrip = await adapter.syncDocument(imported.document);
    expect(roundTrip.warnings).toEqual([]);
    expect(roundTrip.bodyRepresentations[imported.bodyId]!.volume).toBeCloseTo(
      body.volume,
      6
    );
  });
});
