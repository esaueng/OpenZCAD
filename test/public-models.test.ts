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
        if (!('volume' in body)) throw new Error('Missing solid volume');
        expect(body.volume).toBeGreaterThan(0);
        if (model.slug === 'parts-tray' || model.slug === 'divided-tray') {
          const walls = model.slug === 'parts-tray' ? 2 : 4;
          const w = Number(values.width),
            d = Number(values.depth),
            h = Number(values.height),
            t = Number(values.wall);
          expect(body.volume).toBeCloseTo(
            w * d * h - (w - walls * t) * (d - 2 * t) * (h - t),
            4
          );
        }
        if (model.slug === 'pcb-carrier') {
          const w = Number(values.pitch_x) + 14;
          const d = Number(values.pitch_y) + 14;
          const base = Number(values.base);
          const height = Number(values.height);
          const radius = Number(values.hole_d) / 2;
          // All four holes must pass through the standoffs and the base.
          const boss = Math.PI * (radius + 2.5) ** 2 * height;
          const bore = Math.PI * radius ** 2 * (height + base);
          expect(body.volume).toBeCloseTo(w * d * base + 4 * (boss - bore), 4);
        }
        if (model.slug === 'phone-stand') {
          const w = Number(values.width);
          const h = Number(values.height);
          const slot = Number(values.slot);
          const tilt = (12 * Math.PI) / 180;
          const midDepth = h - 8 + (slot * Math.sin(tilt)) / 2;
          const cutArea = (slot * midDepth) / Math.cos(tilt);
          expect(body.volume).toBeCloseTo(
            w * (Number(values.depth) * h - cutArea),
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
