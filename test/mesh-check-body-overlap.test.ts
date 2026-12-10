import { beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  getLatestBodyId,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toBodyId, toUserId, type ProjectDocument } from '@openzcad/shared';
import { bodyMeshOverlap } from '../packages/kernel-adapter/src/exact-shape-utils';

/**
 * #2367: the printability check measured each body's watertightness and
 * nothing between bodies, so three closed boxes stacked into one another
 * read "ready for slicing" while their meshes shared 12 mm³. The check now
 * runs the exact clash query on every pair, where the files place them.
 */

type Placed = {
  name: string;
  primitiveKind: 'box' | 'cylinder';
  dimensions: Record<string, number>;
  translation: { x: number; y: number; z: number };
};

function placedBodies(bodies: Placed[]): {
  document: ProjectDocument;
  ids: Record<string, string>;
} {
  let document = createProjectDocument('Overlap', toUserId('user_overlap'));
  const ids: Record<string, string> = {};
  for (const body of bodies) {
    document = addPrimitiveFeature(document, {
      name: body.name,
      primitiveKind: body.primitiveKind,
      dimensions: body.dimensions
    });
    const bodyId = getLatestBodyId(document)!;
    ids[body.name] = bodyId;
    document = transformBody(document, {
      name: `Place ${body.name}`,
      targetBodyId: bodyId,
      translation: body.translation
    }).document;
  }
  return { document, ids };
}

/** A 4 × 6 mm footprint, `depth` tall along z, its base at `z`. */
const slab = (name: string, z: number, depth: number): Placed => ({
  name,
  primitiveKind: 'box',
  dimensions: { width: 4, height: 6, depth },
  translation: { x: 0, y: 0, z }
});

describe('printability check: overlap between bodies (#2367)', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  async function check(
    bodies: Placed[],
    options: Parameters<ExactKernelAdapter['meshQuality']>[3] = {}
  ) {
    const placed = placedBodies(bodies);
    const document = {
      ...placed.document,
      derived: await adapter.syncDocument(placed.document)
    };
    const report = await adapter.meshQuality(
      document,
      [...document.derived.exportableBodyIds],
      0.08,
      { formats: ['3mf'], ...options }
    );
    const name = (bodyId: string) =>
      Object.entries(placed.ids).find(([, id]) => id === bodyId)?.[0];
    return {
      report,
      pairs: (report.overlaps ?? []).map((pair) => ({
        pair: [name(pair.a), name(pair.b)],
        kind: pair.kind,
        volume: pair.volume
      }))
    };
  }

  const issueModel: Placed[] = [
    slab('A', -1, 1.5),
    slab('B', 0, 0.5),
    slab('C', 0, 2),
    {
      name: 'Pin',
      primitiveKind: 'cylinder',
      dimensions: { radius: 2, height: 3 },
      translation: { x: 50, y: 0, z: 0 }
    }
  ];

  it('reports each overlapping pair with its shared volume, every body still watertight', async () => {
    const { report, pairs } = await check(issueModel);
    expect(report.watertight).toBe(true);
    expect(report.bodies).toHaveLength(4);
    // The three slabs share z 0..0.5 over the 4 × 6 footprint: 12 mm³ a
    // pair. The disjoint pin is proven apart and listed nowhere.
    expect(pairs.map(({ pair, kind }) => ({ pair, kind }))).toEqual([
      { pair: ['A', 'B'], kind: 'overlap' },
      { pair: ['A', 'C'], kind: 'overlap' },
      { pair: ['B', 'C'], kind: 'overlap' }
    ]);
    for (const { volume } of pairs) expect(volume).toBeCloseTo(12, 6);
  });

  it('measures the shared volume in mm³ whatever unit the files are meshed in', async () => {
    const { pairs } = await check(issueModel, { units: 'cm' });
    expect(pairs).toHaveLength(3);
    for (const { volume } of pairs) expect(volume).toBeCloseTo(12, 6);
  });

  it('tells touching bodies from overlapping ones, and lists nothing for bodies apart', async () => {
    const touching = await check([slab('Low', 0, 1), slab('High', 1, 1)]);
    expect(touching.pairs).toEqual([
      { pair: ['Low', 'High'], kind: 'touching', volume: null }
    ]);
    const apart = await check([slab('Low', 0, 1), slab('High', 3, 1)]);
    expect(apart.report.overlaps).toEqual([]);
  });

  it('gives no figure for an overlap measured only in part', () => {
    const a = toBodyId('body_a');
    const b = toBodyId('body_b');
    const verdict = {
      kind: 'interference' as const,
      volume: 12,
      proof: 'point' as const,
      point: null,
      bounds: null,
      complete: false
    };
    // One solid pair measured 12, another proven but unmeasured: 12 is a
    // lower bound, and "share 12 mm³" would understate it.
    expect(bodyMeshOverlap(a, b, verdict, 1)).toEqual({
      a,
      b,
      kind: 'overlap',
      volume: null
    });
    expect(
      bodyMeshOverlap(a, b, { ...verdict, complete: true }, 1000)
    ).toMatchObject({ volume: 12_000 });
  });

  it('checks the bodies of one file per body against each other too', async () => {
    const { pairs } = await check(issueModel, { perBody: true });
    expect(pairs.map(({ kind }) => kind)).toEqual([
      'overlap',
      'overlap',
      'overlap'
    ]);
  });
});
