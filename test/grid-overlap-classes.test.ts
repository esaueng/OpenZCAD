import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  patternBody,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId } from '@openzcad/shared';
import * as gridHelpers from '../packages/kernel-adapter/src/exact-grid-row-fusion';
import { gridTranslationPairClass } from '../packages/kernel-adapter/src/exact-grid-row-fusion';
import { sharedSolidVolume } from '../packages/kernel-adapter/src/exact-boolean-helpers';
import { transformMatrix } from '../packages/kernel-adapter/src/exact-math';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { barGrid } from './support/large-pattern-bar';

const ORIGIN = { x: 0, y: 0, z: 0 };

/** The grid arm's column-major placement: ordinal = column * rows + row. */
function gridMatrix(rows: number, spacing: number, spacing2: number) {
  return (ordinal: number) =>
    transformMatrix(
      {
        x: Math.floor(ordinal / rows) * spacing,
        y: (ordinal % rows) * spacing2,
        z: 0
      },
      ORIGIN
    );
}

describe('translation-equivalent grid overlap measurements', () => {
  it('preserves the full exact pair sum with several sources and a skipped copy', () => {
    const kernel = new RemusKernel();
    try {
      const columns = 4,
        rows = 3,
        width = 2;
      const matrix = gridMatrix(rows, 8, 12);
      const sources = [kernel.makeBox(20, 20, 10), kernel.makeBox(6, 5, 4)];
      kernel.transformSolid(
        sources[1]!,
        transformMatrix({ x: 3, y: 2, z: 2 }, ORIGIN)
      );
      // Ordinal 5 skipped: kept ordinals are not contiguous.
      const kept = Array.from({ length: columns * rows }, (_, i) => i).filter(
        (ordinal) => ordinal !== 5
      );
      const solids = kept.flatMap((ordinal) =>
        sources.map((solid) =>
          ordinal === 0
            ? solid
            : kernel.copyAndTransformSolid(solid, matrix(ordinal))
        )
      );
      const queries = vi.spyOn(kernel, 'booleanWithQuality');
      const reference = sharedSolidVolume(kernel, solids);
      const uncached = queries.mock.calls.length;
      queries.mockClear();
      const pairClass = gridTranslationPairClass(kept, width, rows, matrix, 20);
      expect(pairClass).toBeDefined();
      const cached = sharedSolidVolume(kernel, solids, pairClass);
      expect(reference).toBeGreaterThan(0);
      expect(Math.abs(cached - reference) / reference).toBeLessThan(1e-9);
      expect(queries.mock.calls.length).toBeLessThan(uncached / 3);
      for (const solid of solids) expect(kernel.validateSolid(solid)).toBe(0);
      queries.mockRestore();
    } finally {
      kernel.free();
    }
  }, 60_000);

  it('separates pairs by source slot, column and row offset', () => {
    const matrix = gridMatrix(3, 10, 10);
    const pairClass = gridTranslationPairClass(
      [0, 1, 2, 3, 4, 5],
      1,
      3,
      matrix,
      20
    )!;
    // (0,1) and (4,5): one row up in the same column.
    expect(pairClass(0, 1)).toBe(pairClass(4, 5));
    // (2,3): next column, two rows down — not the same placement as (0,1).
    expect(pairClass(2, 3)).not.toBe(pairClass(0, 1));
    expect(pairClass(1, 3)).toBe(pairClass(2, 4));
    const twoSources = gridTranslationPairClass([0, 1, 2], 2, 3, matrix, 20)!;
    expect(twoSources(0, 2)).not.toBe(twoSources(1, 3));
    expect(twoSources(0, 2)).toBe(twoSources(2, 4));
  });

  it('declines distant sources and placements even for boxes', () => {
    expect(
      gridTranslationPairClass([0, 1], 1, 1, gridMatrix(1, 10, 10), 1e10)
    ).toBeUndefined();
    expect(
      gridTranslationPairClass([0, 1], 1, 1, gridMatrix(1, 1e10, 10), 20)
    ).toBeUndefined();
  });

  it('declines a placement that is not a pure translation', () => {
    const turned = (ordinal: number) =>
      transformMatrix(
        { x: ordinal * 10, y: 0, z: 0 },
        { x: 0, y: 0, z: ordinal }
      );
    expect(
      gridTranslationPairClass([0, 1, 2], 1, 1, turned, 20)
    ).toBeUndefined();
  });

  // The pattern build must produce byte-identical results whether or not the
  // pair classes are used: same mesh, topology, volume, warnings and STEP.
  it.each([
    ['a complete grid of overlapping rows', {}],
    ['a grid with a skipped copy', { skippedInstances: ['1-1'] }],
    ['a grid whose rows overlap too', { spacing2: 12 }]
  ])(
    'builds %s exactly as the unclassed measurement does',
    async (_name, extra) => {
      let doc = addPrimitiveFeature(
        createProjectDocument('Grid', toUserId('maker')),
        {
          name: 'Stock',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 18, depth: 5 }
        }
      );
      doc = patternBody(doc, {
        ...barGrid(doc.bodyOrder[0]!, 4, 3),
        ...extra
      }).document;
      const id = doc.bodyOrder.at(-1)!;
      const original = gridHelpers.gridTranslationPairClass;
      const route = vi.spyOn(gridHelpers, 'gridTranslationPairClass');
      const intersections = vi.spyOn(
        RemusKernel.prototype,
        'booleanWithQuality'
      );
      const run = async (classed: boolean) => {
        route.mockImplementation(classed ? original : () => undefined);
        intersections.mockClear();
        const adapter = await createExactKernelAdapter();
        try {
          const frame = await adapter.syncDocument(doc);
          const queries = intersections.mock.calls.length;
          const body = frame.bodyRepresentations[id]!;
          return {
            queries,
            result: {
              warnings: frame.warnings,
              volume: body.volume,
              topology: body.topology,
              mesh: body.mesh,
              step: await adapter.exportStep(doc, [id], {
                timestamp: '2026-01-01T00:00:00Z'
              })
            }
          };
        } finally {
          adapter.dispose();
        }
      };
      try {
        const plain = await run(false);
        const classed = await run(true);
        expect(route).toHaveBeenCalled();
        expect(plain.result.warnings).toEqual([]);
        expect(classed.result).toEqual(plain.result);
        expect(classed.queries).toBeLessThan(plain.queries);
      } finally {
        route.mockRestore();
        intersections.mockRestore();
      }
    },
    60_000
  );
});

it('retains the failed-merge warning for shallow cylinder overlaps far from the origin', async () => {
  let doc = addPrimitiveFeature(
    createProjectDocument('Grid', toUserId('maker')),
    {
      name: 'Cylinder',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5, height: 10 }
    }
  );
  const targetBodyId = doc.bodyOrder[0]!;
  doc = transformBody(doc, {
    name: 'Move',
    targetBodyId,
    translation: { x: 1e10, y: 0, z: 0 }
  }).document;
  doc = patternBody(doc, {
    ...barGrid(targetBodyId, 4, 2),
    spacing: 9.999,
    spacing2: 12
  }).document;
  const adapter = await createExactKernelAdapter();
  try {
    const frame = await adapter.syncDocument(doc);
    expect(JSON.stringify(frame.warnings)).toContain(
      'counts shared material more than once'
    );
  } finally {
    adapter.dispose();
  }
}, 60_000);
