import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  assemblyInterferenceOperands,
  assertStorableDocument,
  gearMeshGearOfBody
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
            const draft = await buildPublicModel(
              model,
              values,
              toUserId('local'),
              (candidate) => adapter.syncDocument(candidate),
              undefined,
              true
            );
            const volume = (from: typeof part, id: string) => {
              const { bodyId } = from.assembly!.components.find(
                (c) => c.id === id
              )!;
              const body = from.derived.bodyRepresentations[bodyId]!;
              if (!('volume' in body)) throw new Error('Missing solid volume');
              return body.volume;
            };
            // A timing mark is 1 mm deep, and leaves the gear a gear.
            for (const [id, teeth, radius] of [
              ['pinion', 20, 2.5],
              ['wheel', 40, 3]
            ] as const) {
              expect(volume(draft.document, id) - volume(part, id)).toBeCloseTo(
                Math.PI * radius ** 2,
                3
              );
              const { bodyId } = set.components.find((c) => c.id === id)!;
              expect(gearMeshGearOfBody(part, bodyId)).toMatchObject({ teeth });
            }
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
        if (!('volume' in body)) throw new Error('Missing solid volume');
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
        if (model.slug === 'gridfinity-bin' || model.slug === 'hammer-holder') {
          assertStorableDocument(part);
          expect(body.bbox.min.z).toBeCloseTo(0, 4);
          expect(await adapter.exportStl(part, [body.bodyId])).toContain(
            'facet normal'
          );
          const width = body.bbox.max.x - body.bbox.min.x;
          if (model.slug === 'hammer-holder') {
            const arm = Number(values.arm),
              n = Number(values.hammers);
            const pair = Number(values.opening) + 2 * arm;
            const w = Math.max(
              Number(values.spacing) + 24,
              n * pair + (n - 1) * 95 + 12
            );
            expect(width).toBeCloseTo(w, 4);
            expect(body.bbox.max.z).toBeCloseTo(Number(values.reach) + 13, 4);
            const plate =
              54 * w -
              (4 - Math.PI) * Number(values.corner_r) ** 2 -
              2 * Math.PI * (Number(values.hole_d) / 2) ** 2;
            const fork = arm * arm * (Number(values.reach) + 6) + arm * 9 * 6;
            expect(body.volume).toBeCloseTo(plate * 7 + 2 * n * fork, 3);
          } else {
            const cells = Number(values.wide) * Number(values.deep);
            const w = 42 * Number(values.wide) - 0.5,
              d = 42 * Number(values.deep) - 0.5,
              h = 7 * Number(values.high);
            expect(width).toBeCloseTo(w, 4);
            expect(body.bbox.max.y - body.bbox.min.y).toBeCloseTo(d, 4);
            expect(body.bbox.max.z).toBeCloseTo(h, 4);
            // Integrate each tapered segment with Simpson's rule (quadratic area).
            const pad = (r: number) => 34 ** 2 + 136 * r + Math.PI * r * r;
            const taper = (a: number, b: number, z: number) =>
              (z * (pad(a) + 4 * pad((a + b) / 2) + pad(b))) / 6;
            const foot =
              taper(0.8, 1.6, 0.8) + 1.8 * pad(1.6) + taper(1.6, 3.7, 2.15);
            const sockets =
              Number(values.magnets) * 4 * Math.PI * 3.25 ** 2 * 2.4;
            const cols = Number(values.columns),
              rows = Number(values.rows);
            const pocket =
              ((w - 1.6) / cols - 1.6) * ((d - 1.6) / rows - 1.6) -
              (4 - Math.PI) * 2.15 ** 2;
            const outside = (w * d - (4 - Math.PI) * 3.75 ** 2) * (h - 4.75);
            expect(body.volume).toBeCloseTo(
              outside +
                cells * (foot - sockets) -
                pocket * cols * rows * (h - 7),
              2
            );
          }
        }
        if (model.slug === 'heat-sink') {
          expect(body.bbox.max.z - body.bbox.min.z).toBeCloseTo(
            6 + Number(values.fin_h),
            4
          );
        }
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
