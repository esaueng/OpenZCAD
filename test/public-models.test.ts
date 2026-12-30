import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  assemblyInterferenceOperands,
  assertStorableDocument,
  convertDocumentUnits,
  gearMeshGearOfBody,
  listParameters,
  setParameter
} from '@openzcad/document-core';
import {
  assemblyExplodeOffset,
  solveAssembly,
  toUserId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  buildPublicModel,
  movePublicAssembly
} from '../apps/web/src/lib/buildPublicModel';
import { parameterDisplayName } from '../apps/web/src/lib/parameterDisplayName';
import { customHammerSettings } from '../apps/web/src/lib/printablesModels';
import {
  defaultsFor,
  publicModels,
  type ModelValues
} from '../apps/web/src/lib/publicModels';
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
            const inner = n * (Number(values.opening) + 2 * arm) + (n - 1) * 95;
            const screws =
              Number(values.spacing) + 2 * Number(values.hole_d) + 12;
            const w = screws > inner ? Math.max(inner + 28, screws) : inner;
            expect(width).toBeCloseTo(w, 4);
            expect(body.bbox.max.y - body.bbox.min.y).toBeCloseTo(arm + 36, 4);
            expect(body.bbox.max.z).toBeCloseTo(Number(values.reach) + 14, 4);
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

  describe('custom hammer holder', () => {
    const custom = publicModels.find((m) => m.slug === 'hammer-holder')!;
    const published = publicModels.find(
      (m) => m.slug === 'hammer-holder-wall-mount'
    )!;
    const build = async (
      model: typeof custom | typeof published,
      values: ModelValues = {}
    ) => {
      const { document } = await buildPublicModel(
        model,
        { ...defaultsFor(model), ...values },
        toUserId('local'),
        (candidate) => adapter.syncDocument(candidate),
        async (path) =>
          new Response(new Uint8Array(await readFile('apps/web/public' + path)))
      );
      return { document, ...measure(document.derived) };
    };

    function measure(derived: DerivedState) {
      expect(derived.warnings).toEqual([]);
      const bodies = Object.values(derived.bodyRepresentations).filter(
        (b) => !b.consumed
      );
      expect(bodies).toHaveLength(1);
      const body = bodies[0]!;
      if (!('volume' in body)) throw new Error('Missing solid volume');
      expect(meshEdgeUse(body.mesh.vertices, body.mesh.indices)).toMatchObject({
        boundaryEdges: 0,
        nonManifoldEdges: 0
      });
      const { min, max } = body.bbox;
      // Screw axes, from the left edge and down from the top one.
      const screws = body
        .topology!.faces.filter(
          ({ geometry: g }) =>
            g?.surfaceType === 'cylinder' && Math.abs(g.radius! - 2.5) < 1e-6
        )
        .map((face) => face.geometry!.axisStart!)
        .map((p) => [p.x - min.x, max.y - p.y])
        .sort((a, b) => a[0]! - b[0]!);
      return {
        volume: body.volume,
        size: [max.x - min.x, max.y - min.y, max.z - min.z],
        screws
      };
    }
    const close = (actual: number[], expected: number[]) =>
      actual.forEach((n, i) => expect(n).toBeCloseTo(expected[i]!, 3));

    it.each([36, 46, 56])(
      'follows the published %s mm holder',
      async (mm) => {
        const [ours, theirs] = [
          await build(custom, customHammerSettings(mm)),
          await build(published, { size: String(mm) })
        ];
        // The larger published sizes also have 3 mm taller arms.
        const taller = mm === 36 ? 0 : 3;
        const [width, height, out] = theirs.size;
        close(ours.size, [width!, height! - taller, out!]);
        expect(ours.screws).toHaveLength(2);
        ours.screws.forEach((at, i) => close(at, theirs.screws[i]!));
        if (!taller)
          expect(Math.abs(ours.volume / theirs.volume - 1)).toBeLessThan(0.01);
      },
      60_000
    );

    it.each([
      ['a rack for one hammer', {}],
      ['a rack for two hammers', { hammers: '2' }],
      ['a rack with ears', { spacing: '90' }]
    ])(
      'keeps %s whole as its dimensions are edited',
      async (_name, values: ModelValues) => {
        const { document } = await build(custom, values);
        for (const edit of [
          { opening: '50', reach: '70' },
          { arm: '8', corner_r: '2', hole_d: '4' }
        ] as ModelValues[]) {
          const edited = Object.entries(edit).reduce(
            (next, [name, expression]) =>
              setParameter(next, { name, expression }),
            document
          );
          const rebuilt = measure(await adapter.syncDocument(edited));
          const fresh = await build(custom, { ...values, ...edit });
          close(rebuilt.size, fresh.size);
          expect(rebuilt.volume).toBeCloseTo(fresh.volume, 2);
        }
      },
      60_000
    );

    // Joining the arms to the plate one by one failed at all but the last.
    it.each([
      { arm: '7.6', corner_r: '4.4', hole_d: '3' },
      { arm: '12', corner_r: '15' },
      { arm: '16', corner_r: '15' },
      { opening: '57.8', reach: '80', arm: '6.3', corner_r: '2.6' },
      { opening: '65', reach: '85', arm: '6', corner_r: '2' }
    ] as ModelValues[])(
      'builds at %o',
      async (values) => {
        const { size } = await build(custom, values);
        close(size.slice(1), [
          Number(values.arm) + 36,
          Number(values.reach ?? 34) + 14
        ]);
      },
      60_000
    );

    it.each(['20', '19'])(
      'keeps its rounded corners when edited down to a %s mm opening',
      async (opening) => {
        const { document } = await build(custom, {
          opening: '40',
          arm: '6',
          hole_d: '3',
          corner_r: '16'
        });
        const { size } = measure(
          await adapter.syncDocument(
            setParameter(document, { name: 'opening', expression: opening })
          )
        );
        close(size, [Number(opening) + 12, 42, 48]);
      },
      60_000
    );

    it('refuses an edit that would drill both screws in one place', async () => {
      const { document } = await build(custom, {
        opening: '50',
        arm: '6',
        hole_d: '9',
        corner_r: '4'
      });
      const { warnings } = await adapter.syncDocument(
        setParameter(document, { name: 'opening', expression: '18' })
      );
      expect(warnings[0]).toContain('Screw holes');
      expect(warnings[0]).toContain('must be at least 14');
    }, 60_000);

    it.each(['cm', 'inch'] as const)(
      'keeps its shape in a project converted to %s',
      async (unit) => {
        const { document, volume } = await build(custom);
        const converted = convertDocumentUnits(document, unit);
        if (!converted.ok) throw new Error('Conversion refused');
        const mm = unit === 'cm' ? 10 : 25.4;
        expect(
          measure(await adapter.syncDocument(converted.document)).volume *
            mm ** 3
        ).toBeCloseTo(volume, 1);
      },
      60_000
    );

    it('grows ears only for screws that do not fit between the arms', async () => {
      const width = async (spacing: string) =>
        (await build(custom, { spacing })).size[0];
      expect(await width('42')).toBeCloseTo(64, 4);
      expect(await width('43')).toBeCloseTo(92, 4);
      expect(await width('90')).toBeCloseTo(112, 4);
      // As the editor's parameter list names it.
      const spacingLabel = (document: ProjectDocument) =>
        parameterDisplayName(
          'spacing',
          listParameters(document).find((p) => p.name === 'spacing')!
            .description
        );
      // In the editor a rack keeps the layout it was made with, and says so.
      const eared = (await build(custom, { spacing: '43' })).document;
      const kept = measure(
        await adapter.syncDocument(
          setParameter(eared, { name: 'opening', expression: '40' })
        )
      );
      close(kept.size, [96, 50, 48]);
      expect(kept.screws[1]![0]! - kept.screws[0]![0]!).toBeCloseTo(43, 4);
      expect(spacingLabel(eared)).toBe('Screw spacing with fixed ears');
      const { document, volume, size } = await build(custom);
      const { screws, ...apart } = measure(
        await adapter.syncDocument(
          setParameter(document, { name: 'spacing', expression: '120' })
        )
      );
      expect(apart.volume).toBeCloseTo(volume, 2);
      close(apart.size, size);
      expect(screws[1]![0]! - screws[0]![0]!).toBeCloseTo(42, 4);
      expect(spacingLabel(document)).toBe('Screw spacing within the plate');
    }, 60_000);
  });
});
