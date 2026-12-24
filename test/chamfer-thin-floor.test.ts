import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type BodyId } from '@openzcad/shared';

/**
 * esaueng/remus#2915, fixed in Remus 2026.3.51: a chamfer on the floor edge of
 * a blind hole fills the corner inside the hole, whatever lies behind it.
 * Where the floor was thinner than the chamfer, the kernel cut a groove into
 * the wall or let a ring stick out below the part, both closed, valid solids.
 */
let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

it.each([0.2, 0.9, 1.5])(
  'fills the corner of a blind hole over a floor of %f mm',
  async (floor) => {
    const depth = 6 + floor;
    let document = addPrimitiveFeature(
      createProjectDocument('Thin floor', toUserId('user_thin_floor')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 28, height: 28, depth }
      }
    );
    const block = document.bodyOrder[0]!;
    document = addPrimitiveFeature(document, {
      name: 'Bore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 4, height: 10 }
    });
    const bore = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Place bore',
      targetBodyId: bore,
      translation: { x: 14, y: 14, z: floor }
    }).document;
    const cut = booleanBodies(document, {
      name: 'Hole',
      operation: 'subtract',
      targetBodyIds: [block, bore]
    });
    const built = async (from: typeof document, bodyId: BodyId) => {
      const synced = await adapter.syncDocument(from);
      expect(synced.warnings).toEqual([]);
      return synced.bodyRepresentations[bodyId]!;
    };
    const rim = (await built(cut.document, cut.bodyId)).topology!.edges.find(
      (edge) =>
        edge.points.length > 6 &&
        edge.points.every(
          (value, index) => index % 3 !== 2 || Math.abs(value - floor) < 1e-6
        )
    )!;
    expect(rim).toBeDefined();
    const chamfer = chamferEdges(cut.document, {
      name: 'Floor chamfer',
      targetBodyId: cut.bodyId,
      edgeHashes: [rim.hash],
      size: 1
    });
    const chamfered = await built(chamfer.document, chamfer.bodyId);
    // The hole loses a ring with a 1 x 1 right-triangle section.
    expect(chamfered.volume).toBeCloseTo(
      28 * 28 * depth - 16 * Math.PI * 6 + Math.PI * (4 - 1 / 3),
      6
    );
  }
);
