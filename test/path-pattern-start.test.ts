import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  findSketch,
  patternBody
} from '@openzcad/document-core';
import { pathPatternCurves } from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type SketchObjectData } from '@openzcad/shared';
import {
  IN_PLACE_TOOL_SPECS,
  type InPlaceContext
} from '../apps/web/src/lib/inPlace/tools';

/**
 * Where a new Path pattern starts, built: the tool measures its copies where
 * it thinks the build puts them, moved along the path and, following it,
 * turned about its start. Copies the exact kernel makes whole and apart have
 * every face and all the volume of as many bodies.
 */

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

/** A box at the origin's corner, patterned at the tool's own start. */
async function builtAtStart(
  size: { x: number; y: number; z: number },
  objects: SketchObjectData[],
  count: number,
  orient: 'moved' | 'tangent'
) {
  const block = addPrimitiveFeature(
    createProjectDocument('Start', toUserId('user_path_start')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: size.x, height: size.y, depth: size.z }
    }
  );
  const bodyId = block.bodyOrder.at(-1)!;
  const { document, sketchId } = addSketchFeature(block, {
    name: 'Path',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects
  });
  const spec = IN_PLACE_TOOL_SPECS['path-pattern'];
  const ctx: InPlaceContext = {
    sketchViews: [],
    datumAxes: {},
    datumLabel: () => '',
    linearSnap: null,
    units: 'mm',
    sketchPath: (_sketchId, entityIds) => {
      const curves = pathPatternCurves(
        document,
        { sketchId, entityIds: [...entityIds] },
        (value) => Number(value)
      );
      return typeof curves === 'string'
        ? curves
        : {
            curves,
            basis: {
              origin: { x: 0, y: 0, z: 0 },
              u: { x: 1, y: 0, z: 0 },
              v: { x: 0, y: 1, z: 0 },
              normal: { x: 0, y: 0, z: 1 }
            }
          };
    }
  };
  const slots = {
    profiles: [],
    axis: null,
    guide: [],
    faces: [],
    plane: null,
    edges: [],
    refs: [],
    image: null,
    bodies: [{ bodyId, min: { x: 0, y: 0, z: 0 }, max: size }],
    path: findSketch(document, sketchId)!.objectIds.map((id) => ({
      sketchId,
      entityId: String(id)
    }))
  };
  const options = { repeat: 'body', orient, start: 'near' };
  const { spacing } = spec.defaults!(slots, ctx, { count }, options);
  const numbers = { count, spacing: spacing! };
  const request = spec.request(slots, numbers, options, ctx, numbers);
  if (request?.tool !== 'pattern' || !request.path) {
    throw new Error('The path pattern made no request.');
  }
  const patterned = patternBody(document, {
    name: 'Path pattern',
    targetBodyId: bodyId,
    patternKind: 'path',
    axis: 'x',
    count,
    spacing: spacing!,
    path: request.path
  }).document;
  const derived = await adapter.syncDocument(patterned);
  const body = derived.bodyRepresentations[patterned.bodyOrder.at(-1)!]!;
  return { spacing, body };
}

describe('a new Path pattern, built where it starts', () => {
  it('stands apart where its copies turn a corner with the path', async () => {
    const { spacing, body } = await builtAtStart(
      { x: 10, y: 10, z: 10 },
      [
        { objectKind: 'line', x1: 5, y1: -45, x2: 55, y2: -45 },
        { objectKind: 'line', x1: 55, y1: -45, x2: 55, y2: 5 }
      ],
      3,
      'tangent'
    );
    expect(spacing).toBe(43);
    expect(body.topology!.faces).toHaveLength(3 * 6);
    expect(body.volume).toBeCloseTo(3 * 1000, 6);
    // 43 along the first line, then 36 up the second, a quarter turned.
    expect(body.bbox.min.x).toBeCloseTo(0, 6);
    expect(body.bbox.max.x).toBeCloseTo(53, 6);
    expect(body.bbox.min.y).toBeCloseTo(-14, 6);
    expect(body.bbox.max.y).toBeCloseTo(10, 6);
  });

  it('stands apart round an arc, whichever way its copies face', async () => {
    const arc: SketchObjectData[] = [
      {
        objectKind: 'arc',
        centerX: 3,
        centerY: 48,
        radius: 45,
        startAngleDeg: -90,
        endAngleDeg: 170
      }
    ];
    for (const orient of ['moved', 'tangent'] as const) {
      const { body } = await builtAtStart(
        { x: 30, y: 6, z: 6 },
        arc,
        5,
        orient
      );
      expect(body.topology!.faces, orient).toHaveLength(5 * 6);
      expect(body.volume, orient).toBeCloseTo(5 * 30 * 6 * 6, 5);
    }
  });
});
