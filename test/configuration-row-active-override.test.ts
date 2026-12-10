import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  mirrorBody,
  setConfigurationCell,
  addSketchConstraint,
  assemblyInterferenceOperands,
  attachDerivedState,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  PinnedRowRefusalError,
  ROW_SUBSTITUTION_HEADING,
  substitutableOf,
  type ActiveRowOverride,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { IDENTITY_PLACEMENT, type ProjectDocument } from '@openzcad/shared';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import {
  OPENZCAD_THREE_MF_NAMESPACE,
  THREE_MF_SUBSTITUTION_METADATA
} from '../packages/kernel-adapter/src/row-substitution-records';
import { drivenSketchesDocument } from './support/driven-sketches';

/**
 * #2463 (PR 4): an export refused because a part is pinned to a row that
 * cannot be built may, when the user explicitly chooses it, write that part
 * using the active configuration. The file records the substitution; the
 * choice is the export's alone (`ExactExportTarget.activeRowFor`).
 *
 * The fixture is #2477's: Boss, a circle held `gap` from a locked origin and
 * extruded 5 mm, at x = 30 in Small (active). Locked where Small has it, it
 * cannot reach Large's 45 mm, so Large fails to build. Boss is pinned to
 * Large; Stop, a 4 mm cube, follows the model.
 */
let adapter: ExactKernelAdapter;
let kernel: RemusKernel;

beforeAll(async () => {
  adapter = await createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
  kernel = new RemusKernel();
}, 120_000);

afterAll(() => {
  adapter.dispose();
  kernel.free();
});

function fixture() {
  const driven = drivenSketchesDocument();
  let document = addPrimitiveFeature(driven.document, {
    name: 'Stop',
    bodyName: 'Stop',
    primitiveKind: 'box',
    dimensions: { width: 4, height: 4, depth: 4 }
  });
  const stop = document.bodyOrder.at(-1)!;
  document = addSketchConstraint(document, {
    sketchId: driven.distanceSketch,
    constraint: {
      constraintKind: 'lock',
      point: { objectId: driven.circleId as never, point: 'center' },
      x: 30,
      y: 0
    }
  }).document;
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'c_boss',
        name: 'Boss',
        bodyId: driven.circleBody,
        grounded: true
      },
      {
        componentId: 'c_stop',
        name: 'Stop',
        bodyId: stop,
        grounded: true,
        placement: {
          ...IDENTITY_PLACEMENT,
          translation: { x: 43, y: -2, z: 0 }
        }
      }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_boss',
    configurationId: 'row_large'
  });
  return { document, boss: driven.circleBody, stop };
}

const BOSS: ActiveRowOverride = { componentId: 'c_boss', rowId: 'row_large' };
const BOSS_LINE =
  'Boss: pinned to configuration "Large", which cannot be built; exported using the active configuration "Small".';
const refused =
  /^Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /;

/** The strings of a STEP header's FILE_DESCRIPTION, decoded. */
function stepFileDescription(step: string): string[] {
  const header = step.slice(0, step.indexOf('\nDATA;'));
  const entry = /^FILE_DESCRIPTION\(\((.*)\), '2;1'\);$/m.exec(header);
  if (!entry) throw new Error('No FILE_DESCRIPTION in the header.');
  return [...entry[1]!.matchAll(/'((?:[^']|'')*)'/g)].map((match) =>
    match[1]!.replace(/''/g, "'")
  );
}

/** The model part of a 3MF package. */
function threeMfModel(data: Uint8Array): string {
  // fflate is the adapter's dependency, not the root's.
  const { unzipSync } = createRequire(
    new URL('../packages/kernel-adapter/package.json', import.meta.url)
  )('fflate') as {
    unzipSync: (data: Uint8Array) => Record<string, Uint8Array>;
  };
  const files = unzipSync(data);
  const model = Object.entries(files).find(([name]) =>
    /^3D\/.*\.model$/i.test(name)
  );
  if (!model) throw new Error('No 3MF model part.');
  return new TextDecoder().decode(model[1]);
}

/** A 3MF model's metadata entries, by name, their text decoded. */
function threeMfMetadata(model: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of model.matchAll(
    /<metadata\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/metadata>/g
  ))
    out.set(
      match[1]!,
      match[2]!
        .replace(/&#10;/g, '\n')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
    );
  return out;
}

/** Each solid of a STEP file as [minX, minY, minZ, maxX, maxY, maxZ]. */
async function stepBounds(step: string): Promise<number[][]> {
  const io = await loadRemusTranslators();
  return [
    ...kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
  ].map((solid) => Array.from(kernel.boundingBox(solid)));
}

async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => null,
    (error: unknown) => error
  );
}

describe(
  '#2463: exporting a part pinned to a failed row using the active configuration',
  { timeout: 240_000 },
  () => {
    it('still refuses without the explicit choice, and offers exactly the parts it refuses for', async () => {
      const { document, boss } = fixture();
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [boss]
      });
      expect(plan.refusal).toMatch(refused);
      expect(plan.bodyIds).toEqual([]);
      expect(plan.substitutions).toBeUndefined();
      expect(plan.substitutable).toEqual([
        expect.objectContaining({
          componentId: 'c_boss',
          componentName: 'Boss',
          rowId: 'row_large',
          rowName: 'Large',
          activeRowName: 'Small',
          kind: 'failed'
        })
      ]);
      // The solve's sketch and status, for the configuration table's words
      // ("sketch Distance can't be solved — …").
      const failure = plan.substitutable?.[0]?.failure;
      expect(failure?.stage).toMatch(/^(solve|build)$/);
      expect(typeof failure?.sketchId).toBe('string');
      expect(typeof failure?.status).toBe('string');
      const step = await refusalOf(
        adapter.exportExact('step', document, { rowId: null, bodyIds: [boss] })
      );
      expect(step).toBeInstanceOf(PinnedRowRefusalError);
      expect((step as Error).message).toMatch(refused);
      expect(substitutableOf(step).map((part) => part.componentId)).toEqual([
        'c_boss'
      ]);
      const threeMf = await refusalOf(
        adapter.exportMesh(document, [boss], { format: '3mf', deflection: 0.2 })
      );
      expect((threeMf as Error).message).toMatch(refused);
      expect(substitutableOf(threeMf)).toEqual(substitutableOf(step));
    });

    it('writes STEP with the part as in the active row and names it in the header', async () => {
      const { document, boss } = fixture();
      const target = { rowId: null, bodyIds: [boss], activeRowFor: [BOSS] };
      const plan = await adapter.planExactExport(document, target);
      expect(plan).toMatchObject({ refusal: null, bodyIds: [boss] });
      expect(plan.substitutions?.map((part) => part.componentName)).toEqual([
        'Boss'
      ]);
      const written = await adapter.exportExact('step', document, target);
      expect(written.plan.substitutions).toEqual(plan.substitutions);
      const description = stepFileDescription(written.report.text);
      expect(description).toEqual([
        'OpenZCAD STEP export',
        ROW_SUBSTITUTION_HEADING,
        BOSS_LINE
      ]);
      // Small's boss, at x = 28 to 32: the active row's geometry.
      const [box] = await stepBounds(written.report.text);
      expect(box![0]).toBeCloseTo(28, 6);
      expect(box![3]).toBeCloseTo(32, 6);
    });

    it('checks the request the export is given: refused unchosen, the 3MF chosen, refused where no record is kept (#2860)', async () => {
      const { document, boss } = fixture();
      for (const failures of [undefined, exportFailureReader]) {
        const reading = failures ? { failures } : {};
        // Not chosen, the export refuses Boss, and so does its check, with
        // the parts the refusal offers: never a verdict on the active row.
        const unchosen = await refusalOf(
          adapter.meshQuality(document, [boss], 0.2, {
            ...reading,
            formats: ['3mf']
          })
        );
        expect((unchosen as Error).message).toMatch(refused);
        expect(unchosen).toMatchObject({ exportRefusal: true });
        expect(
          substitutableOf(unchosen).map((part) => part.componentId)
        ).toEqual(['c_boss']);
        // Chosen, a 3MF records it: the check measures that file.
        const report = await adapter.meshQuality(document, [boss], 0.2, {
          ...reading,
          activeRowFor: [BOSS],
          formats: ['3mf']
        });
        expect(report.bodies.map((body) => body.bodyId)).toEqual([boss]);
        expect(report.watertight).toBe(true);
        const data = await adapter.exportMesh(document, [boss], {
          format: '3mf',
          deflection: 0.2,
          activeRowFor: [BOSS],
          ...reading
        });
        expect(report.triangleCount).toBe(
          [...threeMfModel(data).matchAll(/<triangle\b/g)].length
        );
        // STL and OBJ keep no record of it: they refuse even chosen, and so
        // does the check of any package with one, in the same words.
        for (const format of ['stl-ascii', 'stl-binary', 'obj'] as const) {
          const written = await refusalOf(
            adapter.exportMesh(document, [boss], {
              format,
              deflection: 0.2,
              activeRowFor: [BOSS],
              ...reading
            })
          );
          expect(written, format).toBeInstanceOf(Error);
          const checked = await refusalOf(
            adapter.meshQuality(document, [boss], 0.2, {
              ...reading,
              activeRowFor: [BOSS],
              formats: ['3mf', format]
            })
          );
          expect((checked as Error).message, format).toBe(
            (written as Error).message
          );
          expect(checked, format).toMatchObject({ exportRefusal: true });
        }
      }
    });

    it('records the substitution in a 3MF package’s metadata', async () => {
      const { document, boss } = fixture();
      let reported: readonly unknown[] = [];
      const data = await adapter.exportMesh(document, [boss], {
        format: '3mf',
        deflection: 0.2,
        activeRowFor: [BOSS],
        onSubstituted: (parts) => {
          reported = parts;
        }
      });
      expect(reported).toEqual([
        expect.objectContaining({ componentId: 'c_boss', rowName: 'Large' })
      ]);
      const model = threeMfModel(data);
      expect(/<model\b[^>]*>/.exec(model)![0]).toContain(
        `xmlns:openzcad="${OPENZCAD_THREE_MF_NAMESPACE}"`
      );
      // Metadata comes before the resources, as the core schema orders it.
      expect(model.indexOf('<metadata')).toBeLessThan(
        model.indexOf('<resources')
      );
      expect(threeMfMetadata(model).get(THREE_MF_SUBSTITUTION_METADATA)).toBe(
        `${ROW_SUBSTITUTION_HEADING}\n${BOSS_LINE}`
      );
    });

    it('records the substitution in the IGES start section', async () => {
      const { document, boss } = fixture();
      const written = await adapter.exportExact('iges', document, {
        rowId: null,
        bodyIds: [boss],
        activeRowFor: [BOSS]
      });
      const lines = written.report.text.split(/\r?\n/).filter(Boolean);
      expect(lines.every((line) => line.length === 80)).toBe(true);
      const start = lines.filter((line) => line[72] === 'S');
      // Numbered 1… in order, and counted by the Terminate section.
      start.forEach((line, index) =>
        expect(Number(line.slice(73))).toBe(index + 1)
      );
      const terminate = lines.find((line) => line[72] === 'T')!;
      expect(Number(terminate.slice(1, 8))).toBe(start.length);
      // The Start lines read back as written: pieces joined as they are.
      const text = start.map((line) => line.slice(0, 72).trimEnd()).join('');
      expect(text).toContain(ROW_SUBSTITUTION_HEADING);
      expect(text).toContain(BOSS_LINE);
    });

    it('records no substitution for a part the file leaves out (review P2)', async () => {
      // Boss is hidden in Small, the active row, and shown in Large, which
      // fails: the export refuses and offers Boss. Substituted, Boss is
      // written as Small has it, hidden: the file holds Stop alone, and
      // must not claim to hold Boss.
      const { document: base, boss, stop } = fixture();
      const column = { kind: 'body', bodyId: boss } as const;
      let document = addConfigurationColumn(base, { column });
      document = setConfigurationCell(document, {
        rowId: 'row_small',
        column,
        value: false
      });
      document = setConfigurationCell(document, {
        rowId: 'row_large',
        column,
        value: true
      });
      const refusedPlan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [boss, stop]
      });
      expect(
        refusedPlan.substitutable?.map((part) => part.componentId)
      ).toEqual(['c_boss']);
      const written = await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [boss, stop],
        activeRowFor: [BOSS]
      });
      expect(written.plan.bodyIds).toEqual([stop]);
      expect(written.plan.substitutions).toBeUndefined();
      expect(stepFileDescription(written.report.text)).toEqual([
        'OpenZCAD STEP export'
      ]);
      let reported: readonly unknown[] = [];
      const data = await adapter.exportMesh(document, [boss, stop], {
        format: '3mf',
        deflection: 0.2,
        activeRowFor: [BOSS],
        onSubstituted: (parts) => {
          reported = parts;
        }
      });
      // The package holds Stop alone.
      expect(threeMfModel(data).match(/<object /g)).toHaveLength(1);
      expect(reported).toEqual([]);
      expect(
        threeMfMetadata(threeMfModel(data)).has(THREE_MF_SUBSTITUTION_METADATA)
      ).toBe(false);
    });

    it('records no substitution for a body written from its own healthy row (re-check P2)', async () => {
      // Boss is pinned to Large, which fails; Mirror, made from Boss, is a
      // part of its own pinned to Medium, which builds. A file of Mirror
      // alone is written from Medium's build: none of its geometry comes
      // from the active row, so substituting Boss must not be claimed.
      const { document: base, boss } = fixture();
      const medium = addConfigurationRow(base, {
        rowId: 'row_medium',
        name: 'Medium'
      });
      const mirrored = mirrorBody(medium, {
        name: 'Mirror',
        targetBodyId: boss,
        plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      });
      const mirror = mirrored.bodyId;
      let document = addAssemblyComponents(mirrored.document, {
        components: [
          {
            componentId: 'c_mirror',
            name: 'Mirror',
            bodyId: mirror,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_mirror',
        configurationId: 'row_medium'
      });
      const refusedPlan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [mirror]
      });
      expect(
        refusedPlan.substitutable?.map((part) => part.componentId)
      ).toEqual(['c_boss']);
      const written = await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [mirror],
        activeRowFor: [BOSS]
      });
      expect(written.plan.bodyIds).toEqual([mirror]);
      expect(written.plan.substitutions).toBeUndefined();
      expect(stepFileDescription(written.report.text)).toEqual([
        'OpenZCAD STEP export'
      ]);
      let reported: readonly unknown[] = [];
      const data = await adapter.exportMesh(document, [mirror], {
        format: '3mf',
        deflection: 0.2,
        activeRowFor: [BOSS],
        onSubstituted: (parts) => {
          reported = parts;
        }
      });
      expect(reported).toEqual([]);
      expect(
        threeMfMetadata(threeMfModel(data)).has(THREE_MF_SUBSTITUTION_METADATA)
      ).toBe(false);
    });

    it('refuses STL with the substitution chosen, which it could not record', async () => {
      const { document, boss } = fixture();
      await expect(
        adapter.exportStl(document, [boss], undefined, {
          activeRowFor: [BOSS]
        })
      ).rejects.toThrow(/STL files cannot record which parts/);
      await expect(
        adapter.exportMesh(document, [boss], {
          format: 'stl-binary',
          deflection: 0.2,
          activeRowFor: [BOSS]
        })
      ).rejects.toThrow(/STL files cannot record which parts/);
    });

    it('substitutes only a part still pinned to the row the choice named', async () => {
      const { document, boss } = fixture();
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [boss],
        activeRowFor: [{ componentId: 'c_boss', rowId: 'row_other' }]
      });
      expect(plan.refusal).toMatch(refused);
      expect(plan.substitutions).toBeUndefined();
    });

    it('keeps nothing: the next export without the choice refuses again', async () => {
      const { document, boss } = fixture();
      await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [boss],
        activeRowFor: [BOSS]
      });
      await expect(
        adapter.exportExact('step', document, { rowId: null, bodyIds: [boss] })
      ).rejects.toThrow(refused);
    });

    it('leaves the interference check alone: it still refuses the failed row', async () => {
      const { document, boss } = fixture();
      await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [boss],
        activeRowFor: [BOSS]
      });
      const live = attachDerivedState(
        document,
        await adapter.syncDocument(document)
      );
      const { operands } = assemblyInterferenceOperands(live);
      await expect(
        adapter.assemblyInterference(live, operands)
      ).rejects.toThrow(
        /^Interference check refused: Boss is shown in configuration “Large”/
      );
    });

    it('writes nothing different for a part whose row builds', async () => {
      // Without the lock, Large solves Boss to x = 45: the choice names it,
      // but nothing refuses, so nothing is substituted and the file holds
      // Large's boss with no record.
      const driven = drivenSketchesDocument();
      let document: ProjectDocument = addAssemblyComponents(driven.document, {
        components: [
          {
            componentId: 'c_boss',
            name: 'Boss',
            bodyId: driven.circleBody,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const written = await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [driven.circleBody],
        activeRowFor: [BOSS]
      });
      expect(written.plan.substitutions).toBeUndefined();
      expect(stepFileDescription(written.report.text)).toEqual([
        'OpenZCAD STEP export'
      ]);
      const [box] = await stepBounds(written.report.text);
      expect(box![0]).toBeCloseTo(43, 6);
      expect(box![3]).toBeCloseTo(47, 6);
    });
  }
);
