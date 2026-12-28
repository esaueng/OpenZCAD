import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId } from '@openzcad/shared';
import { buildPublicModel } from '../apps/web/src/lib/buildPublicModel';
import { publicModels } from '../apps/web/src/lib/publicModels';
import { meshEdgeUse } from './parity/mesh-probe';

describe('public library solids', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 60_000);
  afterAll(() => adapter.dispose());

  for (const model of publicModels) {
    it.each(['min', 'initial', 'max'] as const)(
      model.slug + ' exports one closed solid at %s dimensions',
      async (limit) => {
        const values = Object.fromEntries(
          model.fields.map((f) => [f.key, String(f[limit])])
        );
        const { document: part, saveStates } = await buildPublicModel(
          model,
          values,
          toUserId('local'),
          (candidate) => adapter.syncDocument(candidate)
        );
        expect(saveStates).toHaveLength(part.checkpoints.length);
        expect(saveStates.every((s) => s.projectId === part.projectId)).toBe(
          true
        );
        expect(part.derived.warnings).toEqual([]);
        const bodies = Object.values(part.derived.bodyRepresentations).filter(
          (b) => !b.consumed
        );
        expect(bodies).toHaveLength(1);
        const body = bodies[0]!;
        expect(body.exportableStep).toBe(true);
        expect(
          meshEdgeUse(body.mesh.vertices, body.mesh.indices)
        ).toMatchObject({
          boundaryEdges: 0,
          nonManifoldEdges: 0
        });
        if (model.slug === 'heat-sink') {
          expect(body.bbox.max.z - body.bbox.min.z).toBeCloseTo(
            6 + Number(values.fin_h),
            4
          );
        }
        if (model.slug === 'parts-tray') {
          if (!('volume' in body)) throw new Error('Missing tray volume');
          const w = Number(values.width),
            d = Number(values.depth),
            h = Number(values.height),
            t = Number(values.wall);
          expect(body.volume).toBeCloseTo(
            w * d * h - (w - 2 * t) * (d - 2 * t) * (h - t),
            4
          );
        }
        expect(await adapter.exportStep(part, [body.bodyId])).toContain(
          'MANIFOLD_SOLID_BREP'
        );
      },
      60_000
    );
  }
});
