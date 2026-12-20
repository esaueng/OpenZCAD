import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  getLatestBodyId
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId } from '@openzcad/shared';
import { formatBodySize } from '../apps/web/src/lib/liveLabels';

/**
 * #2251: an R13 rim projected at 89.99° tilt is an exact ellipse of
 * semi-axes 13 mm and 13·cos(89.99°) ≈ 0.002268928 mm. Extruded 8 mm it is
 * a valid closed solid 0.004537856 mm thick, which the selected-body
 * summary used to round to `26 × 0 × 8 mm`. The kernel's bounding box was
 * never the problem: it holds the positive extent, and the summary now
 * keeps it.
 */

const MINOR = 13 * Math.cos((89.99 * Math.PI) / 180);

let kernel: ExactKernelAdapter;

beforeAll(async () => {
  kernel = await createExactKernelAdapter();
}, 120_000);

afterAll(() => {
  kernel.dispose();
});

describe('a thin exact ellipse extrusion (#2251)', () => {
  it('measures its positive thickness and the size summary shows it', async () => {
    const { document: sketched, sketchId } = addSketchFeature(
      createProjectDocument('ThinEllipse', toUserId('user_test')),
      {
        name: 'Rim',
        plane: 'XY',
        offset: 0,
        object: {
          objectKind: 'ellipse',
          centerX: 0,
          centerY: 0,
          radiusX: 13,
          radiusY: MINOR,
          rotationDeg: 0
        }
      }
    );
    const objectIds = [...(findSketch(sketched, sketchId)?.objectIds ?? [])];
    const document = extrudeSketch(sketched, {
      name: 'Extrude',
      sketchId,
      distance: 8,
      profiles: [{ all: true, sourceEntityIds: objectIds }]
    }).document;
    const derived = await kernel.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const body = derived.bodyRepresentations[getLatestBodyId(document)!]!;
    const { min, max } = body.bbox;
    const extents = [max.x - min.x, max.y - min.y, max.z - min.z] as const;
    expect(extents[0]).toBeCloseTo(26, 6);
    expect(extents[1]).toBeGreaterThan(0);
    expect(Math.abs(extents[1] / (2 * MINOR) - 1)).toBeLessThan(1e-3);
    expect(extents[2]).toBeCloseTo(8, 6);

    expect(formatBodySize(extents, 1, 'mm')).toBe('26 × 0.00454 × 8 mm');
  }, 120_000);
});
