import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  assemblyInterferenceOperands,
  assertStorableDocument
} from '@openzcad/document-core';
import {
  assemblyExplodeOffset,
  solveAssembly,
  toUserId
} from '@openzcad/shared';
import {
  buildPublicModel,
  movePublicAssembly
} from '../apps/web/src/lib/buildPublicModel';
import { publicModels } from '../apps/web/src/lib/publicModels';
import { meshEdgeUse } from './parity/mesh-probe';

const assemblySize = {
  'spur-gear-drive': 3,
  'linear-slide': 5,
  'vented-enclosure': 3,
  'barrel-hinge': 3,
  'arbor-press': 4,
  'rotary-table': 3
};

describe('public library solids', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 60_000);
  afterAll(() => adapter.dispose());

  for (const model of publicModels) {
    const limits =
      model.category === 'Printables'
        ? (model.fields[0]?.choices ?? ['initial' as const])
        : (['min', 'initial', 'max'] as const);
    it.each([...limits])(
      model.slug + ' exports closed solids at %s dimensions',
      async (limit) => {
        const values = Object.fromEntries(
          model.fields.map((f) => [
            f.key,
            String(typeof limit === 'number' ? limit : f[limit])
          ])
        );
        const seed = await buildPublicModel(
          model,
          values,
          toUserId('local'),
          (candidate) => adapter.syncDocument(candidate),
          async (path) =>
            new Response(
              new Uint8Array(await readFile('apps/web/public' + path))
            )
        );
        const { document: part, saveStates } = seed;
        expect(saveStates).toHaveLength(part.checkpoints.length);
        expect(saveStates.every((s) => s.projectId === part.projectId)).toBe(
          true
        );
        expect(part.derived.warnings).toEqual([]);
        const bodies = Object.values(part.derived.bodyRepresentations).filter(
          (b) => !b.consumed
        );
        const count =
          model.category === 'Assemblies' ? assemblySize[model.slug] : 1;
        expect(bodies).toHaveLength(count);
        for (const body of bodies) {
          expect(body.exportableStep).toBe(true);
          expect(
            meshEdgeUse(body.mesh.vertices, body.mesh.indices)
          ).toMatchObject({
            boundaryEdges: 0,
            nonManifoldEdges: 0
          });
          if (!('volume' in body)) throw new Error('Missing solid volume');
          expect(body.volume).toBeGreaterThan(0);
        }
        const step = await adapter.exportStep(
          part,
          bodies.map((b) => b.bodyId)
        );
        expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(count);
        if (model.category === 'Assemblies') {
          assertStorableDocument(part);
          const set = part.assembly!;
          expect(set.components).toHaveLength(count);
          expect(set.joints).toHaveLength(count - 1);
          expect(set.components.filter((c) => c.grounded)).toHaveLength(1);
          for (const component of set.components) {
            expect(assemblyExplodeOffset(set, component.id)).toBeTruthy();
          }
          const solved = solveAssembly(set);
          expect(solved.unsolved.size).toBe(0);
          expect(solved.poses.size).toBe(count);
          const position = Number(values.position);
          const driver = set.joints.find((joint) => joint.kind !== 'rigid')!;
          expect(solved.values.get(driver.id)).toEqual([position]);
          if (model.slug === 'spur-gear-drive') {
            expect(solved.values.get('wheel-joint')?.[0]).toBeCloseTo(
              -position / 2
            );
          }
          if (model.slug === 'arbor-press') {
            for (const id of ['ram', 'handle', 'foot']) {
              expect(solved.poses.get(id)?.t.z).toBeCloseTo(-position);
            }
          }
          const { operands, missing } = assemblyInterferenceOperands(part);
          expect(missing).toEqual([]);
          const report = await adapter.assemblyInterference(part, operands);
          expect(report.pairs).toHaveLength((count * (count - 1)) / 2);
          for (const pair of report.pairs)
            expect(pair.verdict.kind).toBe('clear');
          if (limit === 'initial') {
            const moved = movePublicAssembly(seed, 1.5);
            assertStorableDocument(moved.document);
            expect(moved.document.derived.bodyRepresentations).toBe(
              part.derived.bodyRepresentations
            );
            expect(moved.document.assembly).toEqual(
              moved.saveStates.at(-1)?.assembly
            );
            const pose = solveAssembly(moved.document.assembly!);
            expect(pose.values.get(driver.id)).toEqual([1.5]);
            if (model.slug === 'spur-gear-drive')
              expect(pose.values.get('wheel-joint')).toEqual([-0.75]);
            expect(driver.values).toEqual([position]);
          }
          return;
        }
        const body = bodies[0]!;
        if (model.category === 'Printables') {
          assertStorableDocument(part);
          expect(body.bbox.min.z).toBeCloseTo(0, 4);
          const width = body.bbox.max.x - body.bbox.min.x;
          const widths = {
            'walking-stick-foot': Number(values.size) + 15,
            'hammer-holder-wall-mount': Number(values.size) + 28,
            'apple-tv-4k-wall-mount': 105,
            'diy-core-one-filter': 174,
            'easy-classic-clothes-pin': 100,
            'security-camera-weather-shield': 107.98113
          };
          expect(width).toBeCloseTo(widths[model.slug], 4);
          expect(await adapter.exportStl(part, [body.bodyId])).toContain(
            'facet normal'
          );
        }
        if (model.slug === 'heat-sink') {
          expect(body.bbox.max.z - body.bbox.min.z).toBeCloseTo(
            6 + Number(values.fin_h),
            4
          );
        }
        if (!('volume' in body)) throw new Error('Missing solid volume');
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
      },
      60_000
    );
  }
});
