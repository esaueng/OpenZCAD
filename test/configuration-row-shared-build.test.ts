import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  activateConfiguration,
  addAssemblyComponents,
  addPrimitiveFeature,
  addSketchFeature,
  addSketchConstraint,
  assemblyInterferenceOperands,
  assemblyRowLeftOutParts,
  addConfigurationColumn,
  addConfigurationRow,
  attachDerivedState,
  bodyDependents,
  createSketchFeatureIds,
  booleanBodies,
  buildConfigurationRowWith,
  createConfigurations,
  createProjectDocument,
  findBodyNode,
  importMeshBody,
  setConfigurationCell,
  documentForConfiguration,
  extrudeSketch,
  listNodesByKind,
  mirrorBody,
  setParameter,
  updateAssemblyComponent,
  updateSketchObjects
} from '@openzcad/document-core';
import { commandFactories } from '@openzcad/command-system';
import { publishScript } from '@openzcad/scripting';
import {
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  IDENTITY_PLACEMENT,
  toSketchId,
  toUserId,
  type AssemblyInterferencePair,
  type BodyClashVerdict,
  type BodyId,
  type ModelPmiAnnotation,
  type ModelPmiId,
  type ProjectDocument
} from '@openzcad/shared';
import { buildConfigurationRowState } from '../apps/web/src/lib/useConfigurationRowGeometry';
import { workerRowBuild } from './support/worker-row-build';
import { prepareProjectInsert } from '../apps/web/src/lib/projectInsertPrepare';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { faceSketchAttachment } from '../apps/web/src/lib/faceSketchAttachment';
import { pmiFaceRef } from '../apps/web/src/lib/pmi/modelPmi';
import {
  resolveSketchesForValueChange,
  resolvedForDisplay,
  solvedConfigurationRow,
  type SolveSketch
} from '../apps/web/src/lib/sketch/parameterResolve';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { stepOccurrenceFrames } from './e2e/step-occurrence-frames';
import { drivenSketchesDocument } from './support/driven-sketches';
import { rowExportScopeModel } from './support/row-export-scope-fixture';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import {
  pinnedPegDocument,
  projectedEdgeDocument
} from './support/projected-edge';

/**
 * F06 (#2464): a configuration row beside the active one is built by one
 * function wherever it is read (`buildConfigurationRowWith`): Assemble's
 * viewport, an export's named and pinned rows, and an interference check's
 * pinned rows. It solves the sketches the row's parameter values drive
 * before it builds, so none of them reads the active row's stored sketch
 * geometry for another row.
 *
 * The fixture's Boss is a circle held `gap` from a locked origin and
 * extruded 5 mm: stored at x = 30 (Small, active), solving to x = 45 in
 * Large. A 4 mm Stop cube sits around x = 45, 11 mm clear of Small's boss
 * and holding Large's.
 */
let adapter: ExactKernelAdapter;
/**
 * An adapter whose row solve stores nothing, so every row is built from the
 * sketch geometry stored for the active one, as rows were before #2464.
 */
let unsolved: ExactKernelAdapter;
/** An adapter given no row solve at all: it builds no other row. */
let bare: ExactKernelAdapter;
let kernel: RemusKernel;
const solve: SolveSketch = (document, sketchId) =>
  adapter.solveSketch(document, sketchId);

/** An adapter of its own, as the app makes one, holding no row solve yet. */
function solvingAdapter() {
  return createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
}

beforeAll(async () => {
  adapter = await solvingAdapter();
  unsolved = await createExactKernelAdapter({
    solveConfigurationRowSketches: async (_source, row) => ({
      document: row,
      drivenSketchIds: [],
      updates: []
    })
  });
  bare = await createExactKernelAdapter();
  kernel = new RemusKernel();
}, 120_000);

afterAll(() => {
  adapter.dispose();
  unsolved.dispose();
  bare.dispose();
  kernel.free();
});

const ROW_SOLVE_MISSING = /created without solveConfigurationRowSketches/;

/** A project backup of `document`, as Insert Project reads one. */
function backupOf(document: ProjectDocument): Blob {
  return new Blob([
    JSON.stringify({
      format: 'openzcad-project',
      version: 1,
      document,
      files: [],
      sources: []
    })
  ]);
}

/** The sweep request the Interference section posts for one position. */
async function sweepRequest(
  exact: ExactKernelAdapter,
  document: ProjectDocument
) {
  const live = attachDerivedState(document, await exact.syncDocument(document));
  const { operands } = assemblyInterferenceOperands(live);
  return {
    live,
    components: operands.map(({ componentId, bodyId }) => ({
      componentId,
      bodyId
    })),
    position: {
      at: 0,
      matrices: Object.fromEntries(
        operands.map((operand) => [operand.componentId, operand.matrix])
      ),
      pairs: [['c_boss', 'c_stop'] as [string, string]]
    }
  };
}

/** The driven sketches with a Stop, and parts for the Boss and the Stop. */
function fixture(options: { pinned?: boolean; conflict?: boolean } = {}) {
  const driven = drivenSketchesDocument();
  let document = addPrimitiveFeature(driven.document, {
    name: 'Stop',
    bodyName: 'Stop',
    primitiveKind: 'box',
    dimensions: { width: 4, height: 4, depth: 4 }
  });
  const stop = document.bodyOrder.at(-1)!;
  if (options.conflict)
    // The circle is locked where Small has it: Large's 45 mm cannot hold.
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
  if (options.pinned ?? true)
    document = updateAssemblyComponent(document, {
      componentId: 'c_boss',
      configurationId: 'row_large'
    });
  return { document, boss: driven.circleBody, stop };
}

/** `document` with `bodyId` shown or hidden in each row, as `shown`. */
function withBodyShown(
  document: ProjectDocument,
  bodyId: BodyId,
  shown: Record<'row_small' | 'row_large', boolean>
): ProjectDocument {
  const column = { kind: 'body', bodyId } as const;
  let next = addConfigurationColumn(document, { column });
  for (const rowId of ['row_small', 'row_large'] as const)
    next = setConfigurationCell(next, { rowId, column, value: shown[rowId] });
  return next;
}

/**
 * A Plate and a Scan mesh reference under Narrow (active) and Wide, the
 * Scan shown in each as `shown` says, and a Scan part showing Wide.
 */
function scanPinnedDocument(shown: Record<'narrow' | 'wide', boolean>) {
  const document = addPrimitiveFeature(
    createProjectDocument('Plate and scan', toUserId('user_scan_pin')),
    {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 4 }
    }
  );
  const scanned = importMeshBody(document, {
    name: 'Scan',
    artifactId: 'artifact_scan_pin',
    sourceName: 'scan.stl',
    ...coincidentBoxSoup()
  });
  const scan = scanned.bodyId;
  const column = { kind: 'body', bodyId: scan } as const;
  let next = createConfigurations(scanned.document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  next = addConfigurationRow(next, { rowId: 'wide', name: 'Wide' });
  next = addConfigurationColumn(next, { column });
  for (const rowId of ['narrow', 'wide'] as const)
    next = setConfigurationCell(next, { rowId, column, value: shown[rowId] });
  next = addAssemblyComponents(next, {
    components: [
      { componentId: 'c_scan', name: 'Scan', bodyId: scan, grounded: true }
    ]
  });
  next = updateAssemblyComponent(next, {
    componentId: 'c_scan',
    configurationId: 'wide'
  });
  return { document: next, scan };
}

/** `document` with a part for `bodyId` that shows row `rowId`. */
function pinTo(
  document: ProjectDocument,
  componentId: string,
  name: string,
  bodyId: BodyId,
  rowId: string
): ProjectDocument {
  const next = addAssemblyComponents(document, {
    components: [{ componentId, name, bodyId, grounded: true }]
  });
  return updateAssemblyComponent(next, { componentId, configurationId: rowId });
}

/** The fixture's Stop body. */
function bodyOfStop(document: ProjectDocument): BodyId {
  return document.assembly!.components.find(
    (component) => component.id === 'c_stop'
  )!.bodyId;
}

/** Each solid of a STEP file as [minX, minY, minZ, maxX, maxY, maxZ]. */
async function stepBounds(step: string): Promise<number[][]> {
  const io = await loadRemusTranslators();
  return [
    ...kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
  ].map((solid) => Array.from(kernel.boundingBox(solid)));
}

/** The check as the Interference section runs it, on the synced model. */
async function interference(
  exact: ExactKernelAdapter,
  document: ProjectDocument
) {
  const live = attachDerivedState(document, await exact.syncDocument(document));
  const { operands } = assemblyInterferenceOperands(live);
  return exact.assemblyInterference(live, operands);
}

function verdictOf(
  pairs: AssemblyInterferencePair[],
  a: string,
  b: string
): BodyClashVerdict {
  const pair = pairs.find((p) => p.a === a && p.b === b);
  if (!pair) throw new Error(`no pair ${a}·${b}`);
  return pair.verdict;
}

/** The viewport's build of a row, as App asks the same exact kernel. */
function viewportRow(document: ProjectDocument, rowId: string) {
  return buildConfigurationRowState(
    document,
    rowId,
    workerRowBuild(adapter),
    new AbortController().signal
  );
}

describe(
  'the one configuration row build (#2464)',
  { timeout: 180_000 },
  () => {
    it('writes the solved boss in a STEP and an IGES of Large', async () => {
      const { document, boss } = fixture({ pinned: false });
      const step = await adapter.exportExact('step', document, {
        rowId: 'row_large'
      });
      expect(step.plan).toMatchObject({ refusal: null, rowName: 'Large' });
      const index = step.plan.bodyIds.indexOf(boss);
      expect(index).toBeGreaterThanOrEqual(0);
      const bounds = (await stepBounds(step.report.text))[index]!;
      // A 2 mm radius about x = 45, never about the stored x = 30.
      expect(bounds[0]).toBeCloseTo(43, 6);
      expect(bounds[3]).toBeCloseTo(47, 6);

      const iges = await adapter.exportExact('iges', document, {
        rowId: 'row_large'
      });
      const io = await loadRemusTranslators();
      const igesBounds = await stepBounds(
        new TextDecoder().decode(
          io.igesBrepAsStep(new TextEncoder().encode(iges.report.text))
        )
      );
      expect(igesBounds[index]![0]).toBeCloseTo(43, 6);
      expect(igesBounds[index]![3]).toBeCloseTo(47, 6);

      // The viewport's build of the same row puts the boss in the same place.
      const row = await viewportRow(document, 'row_large');
      const { bbox } = row.document.derived.bodyRepresentations[boss]!;
      expect(bbox.min.x).toBeCloseTo(bounds[0]!, 6);
      expect(bbox.max.x).toBeCloseTo(bounds[3]!, 6);
    });

    it('checks a part pinned to Large as Large solves it: the stop holds the boss', async () => {
      const { document } = fixture();
      const before = JSON.stringify(document);
      const report = await interference(adapter, document);
      const verdict = verdictOf(report.pairs, 'c_boss', 'c_stop');
      expect(verdict.kind).toBe('interference');
      if (verdict.kind !== 'interference') return;
      // The boss (r = 2) through the 4 mm stop: π · 2² · 4.
      expect(verdict.volume).toBeCloseTo(Math.PI * 16, 3);
      expect(report.configurations).toEqual({
        c_boss: { rowId: 'row_large', rowName: 'Large' }
      });
      expect(report.provisional).toBeUndefined();
      // The request's document is read, never changed.
      expect(JSON.stringify(document)).toBe(before);

      // Following the model, the boss is Small's: 11 mm short of the stop.
      const small = await interference(
        adapter,
        fixture({ pinned: false }).document
      );
      expect(verdictOf(small.pairs, 'c_boss', 'c_stop').kind).toBe('clear');
    });

    it('holds the solved row for a sweep, and checks every position against it', async () => {
      const { document } = fixture();
      const live = attachDerivedState(
        document,
        await adapter.syncDocument(document)
      );
      const { operands } = assemblyInterferenceOperands(live);
      const components = operands.map(({ componentId, bodyId }) => ({
        componentId,
        bodyId
      }));
      const position = {
        at: 0,
        matrices: Object.fromEntries(
          operands.map((operand) => [operand.componentId, operand.matrix])
        ),
        pairs: [['c_boss', 'c_stop'] as [string, string]]
      };
      for (let request = 0; request < 2; request += 1) {
        const report = await adapter.assemblyInterferenceSweep(
          live,
          components,
          [position],
          'sweep_solved_row'
        );
        expect(report.positions[0]!.pairs[0]!.verdict.kind).toBe(
          'interference'
        );
      }
    });

    it('never writes the model for a pinned row whose sketch does not settle: every export and check refuses', async () => {
      const { document, boss } = fixture({ conflict: true });

      // Assemble: the row is an error.
      const refusal = await viewportRow(document, 'row_large').then(
        () => null,
        (error: unknown) => (error as Error).message
      );
      expect(refusal).toMatch(/^Distance is /);

      // Small's boss at x = 30 is never written for the part: with or
      // without a failure reader, scoped or whole, the export is refused,
      // naming the part, its row and the reason.
      const refused =
        'Export refused: Boss is shown in configuration “Large”, which cannot be built: ' +
        refusal!;
      await expect(
        adapter.planExactExport(document, { rowId: null, bodyIds: [boss] })
      ).resolves.toMatchObject({ bodyIds: [], refusal: refused });
      await expect(adapter.exportStepBodies(document)).rejects.toThrow(refused);
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan).toMatchObject({ bodyIds: [], refusal: refused });
      // Mesh exports refuse the same way, in the same words.
      await expect(adapter.exportStl(document, [boss])).rejects.toThrow(
        refused
      );
      await expect(
        adapter.exportStl(document, [bodyOfStop(document), boss])
      ).rejects.toThrow(refused);

      // A named export of the row is refused with the sketch's reason.
      const named = await adapter.planExactExport(document, {
        rowId: 'row_large'
      });
      expect(named.bodyIds).toEqual([]);
      expect(named.refusal).toBe(
        `Configuration “Large” cannot be exported: ${refusal}`
      );
      await expect(
        adapter.exportExact('step', document, { rowId: 'row_large' })
      ).rejects.toThrow(named.refusal!);

      // The check refuses too, naming the part, the row and the reason.
      const checkRefused =
        'Interference check refused: Boss is shown in configuration “Large”, which cannot be built: ' +
        refusal!;
      await expect(interference(adapter, document)).rejects.toThrow(
        checkRefused
      );
      const { live, components, position } = await sweepRequest(
        adapter,
        document
      );
      await expect(
        adapter.assemblyInterferenceSweep(
          live,
          components,
          [position],
          'sweep_failed_row'
        )
      ).rejects.toThrow(checkRefused);

      // Insert Project reads the backup as the export does: refused, never
      // inserted at Small's x = 30.
      await expect(
        prepareProjectInsert(
          backupOf(document),
          toUserId('user_insert_pinned_row')
        )
      ).rejects.toThrow(refused);
    });

    it('decides scope and visibility before a failed pin: a part the rows hide is neither refused nor named', async () => {
      // Boss is hidden in Small and in Large, and pinned to Large, whose
      // Distance sketch does not settle. Nothing of Boss is in a file.
      const {
        document: base,
        boss: bossId,
        stop: stopId
      } = fixture({
        conflict: true
      });
      const document = withBodyShown(base, bossId, {
        row_small: false,
        row_large: false
      });
      // Without a reader: the export is written, not refused for Boss.
      const exported = await adapter.exportStepBodies(document);
      expect(exported.bodies.map((body) => body.bodyId)).toContain(stopId);
      expect(exported.bodies.map((body) => body.bodyId)).not.toContain(bossId);
      // With one: written, and Boss is not said to be dropped.
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).toContain(stopId);
      expect(plan.failures?.note ?? null).toBeNull();
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_hidden_pin')
      );
      expect(inserted.failureNote ?? null).toBeNull();
    });

    it('follows a pinned part to the body it shows, as Assemble does, and refuses for its failed row', async () => {
      // Alpha's part was made from body A, which a union consumed into B.
      // Large hides A and shows B, and its unrelated Distance sketch does
      // not settle. Assemble draws the part as B: the export is refused.
      const { document: base } = fixture({ pinned: false, conflict: true });
      let document = addPrimitiveFeature(base, {
        name: 'Alpha',
        bodyName: 'Alpha',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      });
      const alpha = document.bodyOrder.at(-1)!;
      document = addPrimitiveFeature(document, {
        name: 'Beta',
        bodyName: 'Beta',
        primitiveKind: 'box',
        dimensions: { width: 3, height: 3, depth: 9 }
      });
      const beta = document.bodyOrder.at(-1)!;
      const united = booleanBodies(document, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [alpha, beta]
      });
      document = withBodyShown(united.document, alpha, {
        row_small: true,
        row_large: false
      });
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_alpha',
            name: 'Alpha',
            bodyId: alpha,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_alpha',
        configurationId: 'row_large'
      });
      const alphaRefused =
        /^Export refused: Alpha is shown in configuration “Large”, which cannot be built: Distance is /;
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.bodyIds).toEqual([]);
      expect(plan.refusal).toMatch(alphaRefused);
      await expect(
        prepareProjectInsert(
          backupOf(document),
          toUserId('user_insert_consumed_pin')
        )
      ).rejects.toThrow(alphaRefused);
      // A scope naming the part by A, the body it was made from, or by B,
      // the union it shows, refuses the same way.
      for (const bodyIds of [[alpha, bodyOfStop(document)], [united.bodyId]]) {
        const scoped = await adapter.planExactExport(
          document,
          { rowId: null, bodyIds },
          { failures: exportFailureReader }
        );
        expect(scoped.refusal).toMatch(alphaRefused);
      }
    });

    it('refuses a copy of a part pinned to a failing row, as it carries the part (#2464 review)', async () => {
      // Alpha's part is pinned to the failing Large; Mirror is a copy of
      // Alpha. Its shape is Alpha's as the failed row would build it, so an
      // STL of the copy alone is refused as Alpha's own is.
      const { document: base } = fixture({ pinned: false, conflict: true });
      let document = addPrimitiveFeature(base, {
        name: 'Alpha',
        bodyName: 'Alpha',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      });
      const alpha = document.bodyOrder.at(-1)!;
      const mirrored = mirrorBody(document, {
        name: 'Mirror',
        targetBodyId: alpha,
        plane: { origin: { x: 20, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      });
      document = addAssemblyComponents(mirrored.document, {
        components: [
          {
            componentId: 'c_alpha',
            name: 'Alpha',
            bodyId: alpha,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_alpha',
        configurationId: 'row_large'
      });
      for (const bodyIds of [[mirrored.bodyId], [alpha]])
        await expect(adapter.exportStl(document, bodyIds)).rejects.toThrow(
          /^Export refused: Alpha is shown in configuration “Large”/
        );
    });

    it('names only the parts in scope when a failed pin refuses the export', async () => {
      // Boss and Plate both show Large, whose Distance sketch does not
      // settle. An STL of Boss alone names Boss alone.
      const { document: base, boss } = fixture({ conflict: true });
      let document = addPrimitiveFeature(base, {
        name: 'Plate',
        bodyName: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 2 }
      });
      const plate = document.bodyOrder.at(-1)!;
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_plate',
            name: 'Plate',
            bodyId: plate,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_plate',
        configurationId: 'row_large'
      });
      await expect(adapter.exportStl(document, [boss])).rejects.toThrow(
        /^Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /
      );
      await expect(adapter.exportStl(document, [plate])).rejects.toThrow(
        /^Export refused: Plate is shown in configuration “Large”, which cannot be built: /
      );
    });

    it('exports a row that suppresses its unsettled sketch, as the build skips it', async () => {
      // Suppressing Distance in Large is what the omission note advises:
      // the row's build skips the sketch, so its solve does too.
      const { document: base } = fixture({ conflict: true });
      const distance = listNodesByKind(base, 'feature').find(
        (node) => node.data.featureKind === 'sketch' && node.name === 'Distance'
      )!;
      const column = {
        kind: 'suppression',
        featureId: distance.featureId
      } as const;
      let document = addConfigurationColumn(base, { column });
      document = setConfigurationCell(document, {
        rowId: 'row_large',
        column,
        value: true
      });
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.refusal ?? '').not.toMatch(/Distance/);
      expect(plan.failures?.note ?? '').not.toMatch(/“Distance” in Large/);
      const named = await adapter.planExactExport(document, {
        rowId: 'row_large'
      });
      expect(named.refusal ?? '').not.toMatch(/Distance is /);
    });

    it('builds no other row on an adapter given no row solve, and says why', async () => {
      const { document, boss } = fixture();
      const named = await bare.planExactExport(
        fixture({ pinned: false }).document,
        { rowId: 'row_large' }
      );
      expect(named.bodyIds).toEqual([]);
      expect(named.refusal).toMatch(ROW_SOLVE_MISSING);
      // The pinned boss is never written from the stored x = 30.
      await expect(
        bare.exportExact('step', document, { rowId: null, bodyIds: [boss] })
      ).rejects.toThrow(ROW_SOLVE_MISSING);
      await expect(bare.exportStepBodies(document)).rejects.toThrow(
        ROW_SOLVE_MISSING
      );
      await expect(interference(bare, document)).rejects.toThrow(
        ROW_SOLVE_MISSING
      );
      // A model that pins no part builds nothing of another row.
      const free = fixture({ pinned: false }).document;
      await expect(bare.exportStepBodies(free)).resolves.toMatchObject({
        bodies: expect.any(Array) as unknown
      });
    });

    it('refuses a named export of a row whose linked sheet cannot follow its edge', async () => {
      const { document, blockId, pegId } = await projectedEdgeDocument(
        adapter,
        { lockCircle: true }
      );
      // Narrow, the model's row, builds the sheet and its peg.
      const narrow = await adapter.planExactExport(document, { rowId: null });
      expect(narrow.refusal).toBeNull();
      expect(narrow.bodyIds).toEqual(expect.arrayContaining([blockId, pegId]));
      // Wide moves the edge 12 mm past the locked circle.
      const wide = await adapter.planExactExport(document, {
        rowId: 'row_wide'
      });
      expect(wide.bodyIds).toEqual([]);
      expect(wide.refusal).toMatch(
        /^Configuration “Wide” cannot be exported: Above cannot be solved: /
      );
      for (const format of ['step', 'iges'] as const)
        await expect(
          adapter.exportExact(format, document, { rowId: 'row_wide' })
        ).rejects.toThrow(wide.refusal!);
    });

    it('inserts a project as its export reads it: a part its pinned row cannot build refuses both', async () => {
      // Peg is pinned to Wide, whose moved edge its locked sheet cannot
      // follow: Wide builds no Peg.
      const { document } = await pinnedPegDocument(adapter, {
        lockCircle: true
      });
      const pegRefused =
        /^Export refused: Peg is shown in configuration “Wide”, which cannot be built: Above cannot be solved: /;
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.bodyIds).toEqual([]);
      expect(plan.refusal).toMatch(pegRefused);
      // Narrow's Peg is never inserted for the part Wide failed to build,
      // and nothing is inserted without it.
      await expect(
        prepareProjectInsert(
          backupOf(document),
          toUserId('user_insert_failed_pin')
        )
      ).rejects.toThrow(pegRefused);
    });

    it('names a mesh reference Insert Project leaves out though only its pinned row shows it', async () => {
      // Narrow (active) hides the scan; its part shows Wide, which does
      // not. The scan has no exact solid: left out, and said so.
      const { document } = scanPinnedDocument({ narrow: false, wide: true });
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.meshReferences).toEqual(['Scan']);
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_scan_pin')
      );
      expect(inserted.bodies.map((body) => body.name)).toEqual(['Plate']);
      expect(inserted.skipped).toEqual([
        { name: 'Scan', reason: 'mesh-reference' }
      ]);
    });

    it('says a pinned row leaves out a mesh reference only where it hides it, not where it shows it without exact solids (#2914)', async () => {
      const probe = async (wide: boolean) => {
        const { document } = scanPinnedDocument({ narrow: true, wide });
        const live = attachDerivedState(
          document,
          await adapter.syncDocument(document)
        );
        return assemblyRowLeftOutParts(
          live,
          (doc, components, positions, sweep) =>
            adapter.assemblyInterferenceSweep(doc, components, positions, sweep)
        );
      };
      // Wide shows the scan: drawn and joined, though it has no exact
      // solid to check, so it is never taken as left out.
      expect([...(await probe(true))]).toEqual([]);
      // Wide's Show cell hides it: left out.
      expect([...(await probe(false))]).toEqual(['c_scan']);
    });

    it('says a pinned row that fails leaves out a part it hides as the model does (#2914, re-check)', async () => {
      // Boss shows Large, which cannot be built, and both rows hide it:
      // the check has nothing of it to pose, and no loop runs through it.
      const { document: base, boss } = fixture({ conflict: true });
      const document = withBodyShown(base, boss, {
        row_small: false,
        row_large: false
      });
      const live = attachDerivedState(
        document,
        await adapter.syncDocument(document)
      );
      const leftOut = await assemblyRowLeftOutParts(
        live,
        (doc, components, positions, sweep) =>
          adapter.assemblyInterferenceSweep(doc, components, positions, sweep)
      );
      expect([...leftOut]).toEqual(['c_boss']);
    });

    it('does not list a mesh reference its pinned row hides, as the STEP selection reads it', async () => {
      // Narrow (active) shows the scan; its part shows Wide, which hides it.
      const { document } = scanPinnedDocument({ narrow: true, wide: false });
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.meshReferences).toEqual([]);
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_scan_hidden')
      );
      expect(inserted.bodies.map((body) => body.name)).toEqual(['Plate']);
      expect(inserted.skipped).toEqual([]);
    });

    it('refuses every part of a pinned row whose linked sheet cannot follow its edge, healthy or not', async () => {
      // Peg and Plate show Wide. Unlocked, Wide builds both, and both are
      // written as Wide builds them. Locked, its sheet
      // cannot follow the edge, so Wide fails as a whole (#2464): the
      // refusal names both parts and the reason, and Plate is not taken
      // from a partial build of the row.
      const refusals: (string | null)[] = [];
      for (const lockCircle of [false, true]) {
        const { document: base } = await pinnedPegDocument(adapter, {
          lockCircle
        });
        let document = addPrimitiveFeature(base, {
          name: 'Plate',
          bodyName: 'Plate',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 2 }
        });
        const plate = document.bodyOrder.at(-1)!;
        document = addAssemblyComponents(document, {
          components: [
            {
              componentId: 'c_plate',
              name: 'Plate',
              bodyId: plate,
              grounded: true
            }
          ]
        });
        document = updateAssemblyComponent(document, {
          componentId: 'c_plate',
          configurationId: 'row_wide'
        });
        const plan = await adapter.planExactExport(
          document,
          { rowId: null },
          { failures: exportFailureReader }
        );
        expect(plan.bodyIds.length === 0).toBe(lockCircle);
        refusals.push(plan.refusal);
      }
      // Unlocked, both are written as Wide builds them (#2464).
      expect(refusals[0]).toBeNull();
      expect(refusals[1]).toMatch(
        /^Export refused: Peg and Plate are shown in configuration “Wide”, which cannot be built: Above cannot be solved: /
      );
    });

    it('names a feature that fails in a row whose linked sheet still solves, and writes the rest', async () => {
      // A back draft on a one-sided extrusion: Peg's extrusion is refused
      // in every row, while its sketch follows Wide's edge.
      const { document: base, blockId } = await projectedEdgeDocument(adapter);
      const extrude = listNodesByKind(base, 'feature').find(
        (node) => node.data.featureKind === 'extrude'
      )!;
      const document: ProjectDocument = {
        ...base,
        nodes: {
          ...base.nodes,
          [extrude.id]: {
            ...extrude,
            data: { ...extrude.data, backDraftAngleDeg: 5 }
          } as typeof extrude
        }
      };
      for (const rowId of [null, 'row_wide']) {
        const plan = await adapter.planExactExport(
          document,
          { rowId },
          { failures: exportFailureReader }
        );
        expect(plan.refusal).toBeNull();
        expect(plan.bodyIds).toEqual([blockId]);
        expect(plan.failures?.note).toMatch(/Peg/);
      }
    });

    it('refuses an export when the solver fails, and writes the row once it answers', async () => {
      const flaky = await solvingAdapter();
      try {
        const solveSketch = vi.spyOn(flaky, 'solveSketch');
        const lost = new Error('The sketch worker was lost.');
        const transient =
          'The sketches of configuration “Large” could not be solved just now (The sketch worker was lost.). Try again.';
        const { document: model, boss } = fixture({ pinned: false });

        // A named export: refused, and of this moment.
        solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
        await expect(
          flaky.planExactExport(model, { rowId: 'row_large' })
        ).resolves.toMatchObject({
          bodyIds: [],
          refusal: transient,
          transient: true
        });

        // A pinned part: refused, never written at the active row's x = 30.
        const { document: pinned, boss: pinnedBoss } = fixture();
        solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
        await expect(
          flaky.exportExact('step', pinned, {
            rowId: null,
            bodyIds: [pinnedBoss]
          })
        ).rejects.toThrow(transient);
        solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
        await expect(flaky.exportStepBodies(pinned)).rejects.toThrow(transient);

        // One failure is tried again; neither refusal was held.
        solveSketch.mockRejectedValueOnce(lost);
        const step = await flaky.exportExact('step', model, {
          rowId: 'row_large'
        });
        const [bounds] = (await stepBounds(step.report.text)).filter(
          (_box, index) => step.plan.bodyIds[index] === boss
        );
        expect(bounds![0]).toBeCloseTo(43, 6);
        expect(bounds![3]).toBeCloseTo(47, 6);
        await expect(
          flaky.planExactExport(pinned, { rowId: null, bodyIds: [pinnedBoss] })
        ).resolves.toMatchObject({ refusal: null, bodyIds: [pinnedBoss] });
      } finally {
        flaky.dispose();
      }
    });

    it('lets a solver failure refuse only an export it matters to', async () => {
      // Small and Large both hide the only pinned part, Boss; the solver
      // throws on both tries while Large solves. Nothing of Boss is in a
      // file of the model. (Round 7: a part is passed over as hidden only
      // when the model hides it too; Large's cells alone do not.)
      const flaky = await solvingAdapter();
      try {
        const solveSketch = vi.spyOn(flaky, 'solveSketch');
        const lost = new Error('The sketch worker was lost.');
        const { document: base, boss, stop } = fixture();
        const document = withBodyShown(base, boss, {
          row_small: false,
          row_large: false
        });
        solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
        const plan = await flaky.planExactExport(
          document,
          { rowId: null },
          { failures: exportFailureReader }
        );
        expect(plan.refusal).toBeNull();
        expect(plan.bodyIds).toContain(stop);
        expect(plan.bodyIds).not.toContain(boss);
        expect(plan.failures?.note ?? null).toBeNull();
        // Shown in Small alone, or in Large, Boss's file is refused as of
        // the moment: which Large would show is not guessed.
        for (const candidate of [
          withBodyShown(base, boss, { row_small: true, row_large: false }),
          base
        ]) {
          solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
          const shown = await flaky.planExactExport(
            candidate,
            { rowId: null },
            { failures: exportFailureReader }
          );
          expect(shown).toMatchObject({
            bodyIds: [],
            transient: true,
            refusal:
              'The sketches of configuration “Large” could not be solved just now (The sketch worker was lost.). Try again.'
          });
        }
      } finally {
        flaky.dispose();
      }
    });

    it('refuses for a pinned part the model suppresses when its row fails, and on a solver failure', async () => {
      // Small suppresses Alpha's box; Large builds and shows it, and Alpha
      // shows Large, whose unrelated Distance sketch does not settle. The
      // model has no body for Alpha: the export refuses, never drops it.
      const { document: base, stop } = fixture({
        pinned: false,
        conflict: true
      });
      let document = addPrimitiveFeature(base, {
        name: 'Alpha',
        bodyName: 'Alpha',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      });
      const alpha = document.bodyOrder.at(-1)!;
      const column = {
        kind: 'suppression',
        featureId: findBodyNode(document, alpha)!.featureId
      } as const;
      document = addConfigurationColumn(document, { column });
      for (const [rowId, value] of [
        ['row_small', true],
        ['row_large', false]
      ] as const)
        document = setConfigurationCell(document, { rowId, column, value });
      document = pinTo(document, 'c_alpha', 'Alpha', alpha, 'row_large');
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.bodyIds).not.toContain(stop);
      expect(plan.refusal).toMatch(
        /^Export refused: Alpha is shown in configuration “Large”, which cannot be built: Distance is /
      );
      await expect(
        prepareProjectInsert(
          backupOf(document),
          toUserId('user_insert_suppressed_pin')
        )
      ).rejects.toThrow(plan.refusal!);

      const flaky = await solvingAdapter();
      try {
        const lost = new Error('The sketch worker was lost.');
        vi.spyOn(flaky, 'solveSketch')
          .mockRejectedValueOnce(lost)
          .mockRejectedValueOnce(lost);
        await expect(
          flaky.planExactExport(
            document,
            { rowId: null },
            { failures: exportFailureReader }
          )
        ).resolves.toMatchObject({ bodyIds: [], transient: true });
      } finally {
        flaky.dispose();
      }
    });

    it('refuses for a pinned part its row may show by its source, though the model shows it by another body', async () => {
      // Small splits Alpha's box A and consumes it, so Alpha shows the
      // second half B there. Large suppresses the split, shows A and hides
      // B, and its unrelated Distance sketch does not settle: A is one of
      // Alpha's bodies, so the export is refused.
      const { document: base } = fixture({ pinned: false, conflict: true });
      let document = addPrimitiveFeature(base, {
        name: 'Alpha',
        bodyName: 'Alpha',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      });
      const alpha = document.bodyOrder.at(-1)!;
      const split = commandFactories.splitBody({
        name: 'Halved',
        targetBodyId: alpha,
        plane: { origin: { x: 3, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      });
      split.validate(document);
      document = split.apply(document);
      const second = document.bodyOrder.at(-1)!;
      const splitFeature = listNodesByKind(document, 'feature').find(
        (node) => node.data.featureKind === 'split'
      )!;
      const suppressSplit = {
        kind: 'suppression',
        featureId: splitFeature.featureId
      } as const;
      document = addConfigurationColumn(document, { column: suppressSplit });
      document = setConfigurationCell(document, {
        rowId: 'row_large',
        column: suppressSplit,
        value: true
      });
      document = withBodyShown(document, second, {
        row_small: true,
        row_large: false
      });
      document = pinTo(document, 'c_alpha', 'Alpha', alpha, 'row_large');
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.bodyIds).toEqual([]);
      expect(plan.refusal).toMatch(
        /^Export refused: Alpha is shown in configuration “Large”, which cannot be built: Distance is /
      );
    });

    it('checks a sweep row again once a failed solver answers', async () => {
      const flaky = await solvingAdapter();
      try {
        const solveSketch = vi.spyOn(flaky, 'solveSketch');
        const lost = new Error('The sketch worker was lost.');
        const { live, components, position } = await sweepRequest(
          flaky,
          fixture().document
        );
        solveSketch.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
        const first = await flaky.assemblyInterferenceSweep(
          live,
          components,
          [position],
          'sweep_flaky_solver'
        );
        expect(first.positions[0]!.pairs[0]!.verdict).toMatchObject({
          kind: 'unknown',
          reason: 'configuration_unavailable'
        });
        // Not final, and worth checking again: nothing failed in the model.
        expect(first.provisional).toBe(true);
        expect(first.unbuilt).toBeUndefined();
        const second = await flaky.assemblyInterferenceSweep(
          live,
          components,
          [position],
          'sweep_flaky_solver'
        );
        expect(second.positions[0]!.pairs[0]!.verdict.kind).toBe(
          'interference'
        );
        expect(second.provisional).toBeUndefined();
      } finally {
        flaky.dispose();
      }
    });

    it('solves a row once for a plan and its files, and once for repeated checks', async () => {
      let solves = 0;
      const counted = await createExactKernelAdapter({
        solveConfigurationRowSketches: (source, row, solveSketch) =>
          solvedConfigurationRow(source, row, (document, sketchId) => {
            solves += 1;
            return solveSketch(document, sketchId);
          })
      });
      try {
        // Large drives two sketches: the Boss's distance and the pattern.
        const { document: model } = fixture({ pinned: false });
        await counted.planExactExport(model, { rowId: 'row_large' });
        expect(solves).toBe(2);
        await counted.exportExact('step', model, { rowId: 'row_large' });
        await counted.exportExact('iges', structuredClone(model), {
          rowId: 'row_large'
        });
        expect(solves).toBe(2);

        const { document, boss } = fixture();
        await interference(counted, document);
        expect(solves).toBe(4);
        await interference(counted, structuredClone(document));
        // #2445's plan, reading failures as the app does, builds the pinned
        // row through the same solved row build: Large's boss, written as
        // Large solves it (#2464), and no solve again.
        await expect(
          counted.planExactExport(
            document,
            { rowId: null, bodyIds: [boss] },
            { failures: exportFailureReader }
          )
        ).resolves.toMatchObject({ bodyIds: [boss], refusal: null });
        const { live, components, position } = await sweepRequest(
          counted,
          document
        );
        for (const sweep of ['sweep_a', 'sweep_b'])
          await counted.assemblyInterferenceSweep(
            live,
            components,
            [position],
            sweep
          );
        expect(solves).toBe(4);
      } finally {
        counted.dispose();
      }
    });

    it('stores a row’s solve as applying each write in turn does', async () => {
      const { document } = fixture({ pinned: false });
      const applied = documentForConfiguration(document, 'row_large');
      const resolved = await resolveSketchesForValueChange(
        document,
        applied,
        solve
      );
      if (!resolved?.ok) throw new Error('Large did not solve');
      expect(resolved.commands.length).toBeGreaterThan(2);
      const inTurn = resolved.commands.reduce((current, command) => {
        command.validate(current);
        return command.apply(current);
      }, applied);
      expect(resolved.document).toEqual(inTurn);
      const row = await solvedConfigurationRow(document, applied, solve);
      expect(row.document).toEqual(inTurn);
      expect(updateSketchObjects(applied, row.updates)).toEqual(inTurn);
      expect(row.drivenSketchIds).toHaveLength(2);
    });

    it('builds a row no sketch depends on exactly as it was built without the solve', async () => {
      // The Stop is a primitive and `pitch` drives only the Copy: pinned to
      // Large, the Stop's row build solves nothing that it reads.
      const pinnedStop = updateAssemblyComponent(
        fixture({ pinned: false }).document,
        { componentId: 'c_stop', configurationId: 'row_large' }
      );
      const withSolve = await interference(adapter, pinnedStop);
      const without = await interference(unsolved, pinnedStop);
      expect(withSolve).toEqual(without);
      expect(verdictOf(withSolve.pairs, 'c_boss', 'c_stop').kind).toBe('clear');

      // An ordinary pinned row: a box sized by a parameter, no sketch at all.
      // The row's document passes through the solve as the same object, and
      // the file of the row is the same solid to the last coordinate.
      const { document: plain } = fixture({ pinned: false });
      const applied: ProjectDocument[] = [];
      const built = await buildConfigurationRowWith(plain, 'row_small', {
        solve: async (source, row) => {
          const solved = await resolvedForDisplay(source, row, solve);
          applied.push(row, solved);
          return solved;
        },
        build: async (row) => ({ built: row, clean: true, waiting: false })
      });
      expect(applied[1]).toBe(applied[0]);
      expect(built).toEqual({ kind: 'built', row: plain, built: plain });

      const stop = plain.bodyOrder.at(-1) as BodyId;
      const bounds = async (exact: ExactKernelAdapter) => {
        const written = await exact.exportExact('step', plain, {
          rowId: 'row_large'
        });
        const index = written.plan.bodyIds.indexOf(stop);
        return {
          plan: written.plan,
          stop: (await stepBounds(written.report.text))[index]
        };
      };
      const solved = await bounds(adapter);
      const stored = await bounds(unsolved);
      expect(solved.plan).toEqual(stored.plan);
      expect(solved.stop).toEqual(stored.stop);
    });
  }
);

describe(
  'a part pinned to a row that fails refuses every export it is in (#2464)',
  { timeout: 180_000 },
  () => {
    /** The fixture with Large failing, and Alpha, a 6 mm box. */
    function withAlpha() {
      const { document: base } = fixture({ pinned: false, conflict: true });
      const document = addPrimitiveFeature(base, {
        name: 'Alpha',
        bodyName: 'Alpha',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      });
      return { document, alpha: document.bodyOrder.at(-1)! };
    }

    /** `document` with `bodyId` split in two at x = 3: the halves' ids. */
    function splitAt3(document: ProjectDocument, bodyId: BodyId) {
      const split = commandFactories.splitBody({
        name: 'Halved',
        targetBodyId: bodyId,
        plane: { origin: { x: 3, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      });
      split.validate(document);
      const next = split.apply(document);
      const feature = listNodesByKind(next, 'feature').find(
        (node) => node.data.featureKind === 'split'
      )!;
      if (feature.data.featureKind !== 'split') throw new Error('no split');
      return {
        document: next,
        first: feature.bodyId as BodyId,
        second: feature.data.secondBodyId
      };
    }

    const refusedFor = (part: string) =>
      new RegExp(
        `^Export refused: ${part} is shown in configuration “Large”, which cannot be built: Distance is `
      );

    it('refuses a split body whose sibling half is pinned to a failing row, and drops nothing', async () => {
      const { document: base, alpha } = withAlpha();
      const halves = splitAt3(base, alpha);
      // The second half's part shows Large, which fails.
      const document = pinTo(
        halves.document,
        'c_half',
        'Half',
        halves.second,
        'row_large'
      );
      const refused = refusedFor('Half');
      for (const failures of [undefined, exportFailureReader]) {
        const plan = await adapter.planExactExport(
          document,
          { rowId: null },
          failures ? { failures } : {}
        );
        // The first half is never written alone, as if the model were whole.
        expect(plan.bodyIds).toEqual([]);
        expect(plan.refusal).toMatch(refused);
        expect(plan.failures?.note ?? null).toBeNull();
      }
      await expect(
        adapter.exportExact('step', document, {
          rowId: null,
          bodyIds: [halves.first, halves.second]
        })
      ).rejects.toThrow(refused);
      await expect(
        adapter.exportStl(document, [halves.first, halves.second])
      ).rejects.toThrow(refused);
      await expect(adapter.exportStepBodies(document)).rejects.toThrow(refused);
      // The first half alone is not the part: written as the model has it.
      await expect(
        adapter.exportStl(document, [halves.first])
      ).resolves.toMatch(/^solid /);

      // A part made from the body before the split stands for both halves:
      // either half alone refuses.
      const whole = pinTo(
        halves.document,
        'c_alpha',
        'Alpha',
        alpha,
        'row_large'
      );
      for (const half of [halves.first, halves.second])
        await expect(adapter.exportStl(whole, [half])).rejects.toThrow(
          refusedFor('Alpha')
        );
    });

    it('refuses a union whose second operand is pinned to a failing row, and never writes that operand from the active row', async () => {
      const { document: base, alpha } = withAlpha();
      let document = addPrimitiveFeature(base, {
        name: 'Beta',
        bodyName: 'Beta',
        primitiveKind: 'box',
        dimensions: { width: 3, height: 3, depth: 9 }
      });
      const beta = document.bodyOrder.at(-1)!;
      const united = booleanBodies(document, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [alpha, beta]
      });
      document = pinTo(united.document, 'c_beta', 'Beta', beta, 'row_large');
      const refused = refusedFor('Beta');
      // The union holds Beta: STEP, IGES and every mesh format refuse it,
      // scoped to the union alone or with the model whole, in one wording.
      const plan = await adapter.planExactExport(
        document,
        { rowId: null, bodyIds: [united.bodyId] },
        { failures: exportFailureReader }
      );
      expect(plan.bodyIds).toEqual([]);
      expect(plan.refusal).toMatch(refused);
      const step = await adapter
        .exportExact('step', document, {
          rowId: null,
          bodyIds: [united.bodyId]
        })
        .then(
          () => null,
          (error: unknown) => (error as Error).message
        );
      const stl = await adapter.exportStl(document, [united.bodyId]).then(
        () => null,
        (error: unknown) => (error as Error).message
      );
      expect(step).toMatch(refused);
      // Mesh and STEP say the same of the same failed row.
      expect(stl).toBe(step);
      await expect(
        adapter.exportExact('iges', document, {
          rowId: null,
          bodyIds: [united.bodyId]
        })
      ).rejects.toThrow(step!);
      await expect(adapter.exportStepBodies(document)).rejects.toThrow(refused);
      // Without the pin, the union is written.
      await expect(
        adapter.exportStl(united.document, [united.bodyId])
      ).resolves.toMatch(/^solid /);
    });

    it('names every failed part, each with its row and reason, in one refusal', async () => {
      const { document: base, alpha } = withAlpha();
      let document = addPrimitiveFeature(base, {
        name: 'Beta',
        bodyName: 'Beta',
        primitiveKind: 'box',
        dimensions: { width: 3, height: 3, depth: 9 }
      });
      const beta = document.bodyOrder.at(-1)!;
      document = pinTo(document, 'c_alpha', 'Alpha', alpha, 'row_large');
      document = pinTo(document, 'c_beta', 'Beta', beta, 'row_large');
      await expect(adapter.exportStl(document, [alpha, beta])).rejects.toThrow(
        /^Export refused: Alpha and Beta are shown in configuration “Large”, which cannot be built: Distance is /
      );
    });
  }
);

describe(
  'review of #2477: every export decides a pinned row the same way',
  { timeout: 180_000 },
  () => {
    /** Each vertex's x in an ASCII STL. */
    const stlXs = (stl: string) =>
      [...stl.matchAll(/vertex\s+(\S+)\s+\S+\s+\S+/g)].map((match) =>
        Number(match[1])
      );
    const bossRefused =
      /^Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /;

    it('refuses a union that keeps its tools when the kept tool is pinned to a failing row (P1)', async () => {
      // A 30 mm block united with Boss, the tools kept. Boss shows Large,
      // whose Distance sketch does not settle.
      const { document: base, boss } = fixture({
        pinned: false,
        conflict: true
      });
      const blocked = addPrimitiveFeature(base, {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 6, depth: 6 }
      });
      const block = blocked.bodyOrder.at(-1)!;
      const united = booleanBodies(blocked, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [block, boss],
        keepOriginals: 'tools'
      });
      // Following the model, the union holds Small's boss, out to x = 32.
      const free = await stepBounds(
        await adapter.exportStep(united.document, [united.bodyId])
      );
      expect(Math.max(...free.map((box) => box[3]!))).toBeCloseTo(32, 6);
      // Pinned to the failing row, no file of the union is written.
      const document = updateAssemblyComponent(united.document, {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [united.bodyId]
      });
      expect(plan).toMatchObject({ bodyIds: [] });
      expect(plan.refusal).toMatch(bossRefused);
      await expect(
        adapter.exportExact('step', document, {
          rowId: null,
          bodyIds: [united.bodyId]
        })
      ).rejects.toThrow(bossRefused);
      await expect(
        adapter.exportStep(document, [united.bodyId])
      ).rejects.toThrow(bossRefused);
      await expect(
        adapter.exportStl(document, [united.bodyId])
      ).rejects.toThrow(bossRefused);
    });

    it('writes a part pinned to a row that solves at the solved geometry through the assembled export (P2)', async () => {
      // Small is active; Boss shows Large, which solves it to x = 45.
      const { document, boss } = fixture();
      const planned = await adapter.exportExact('step', document, {
        rowId: null,
        bodyIds: [boss]
      });
      expect(planned.plan).toMatchObject({ refusal: null, bodyIds: [boss] });
      const [box] = await stepBounds(planned.report.text);
      expect(box![0]).toBeCloseTo(43, 6);
      expect(box![3]).toBeCloseTo(47, 6);
      // The direct writers, the whole model and a mesh agree.
      const [direct] = await stepBounds(
        await adapter.exportStep(document, [boss])
      );
      expect(direct![0]).toBeCloseTo(43, 6);
      expect(direct![3]).toBeCloseTo(47, 6);
      const whole = await adapter.exportStepBodies(document);
      expect(whole.bodies.map((body) => body.bodyId)).toContain(boss);
      const xs = stlXs(await adapter.exportStl(document, [boss]));
      expect(Math.min(...xs)).toBeCloseTo(43, 1);
      expect(Math.max(...xs)).toBeCloseTo(47, 1);
      // Following the model, it is Small's boss at x = 30.
      const free = fixture({ pinned: false });
      const [small] = await stepBounds(
        await adapter.exportStep(free.document, [free.boss])
      );
      expect(small![0]).toBeCloseTo(28, 6);
      expect(small![3]).toBeCloseTo(32, 6);
    });

    it('checks the rest when a part pinned to a failing row is hidden in the model and the row, as an export does (P2)', async () => {
      const { document: base, boss, stop } = fixture({ conflict: true });
      const document = withBodyShown(base, boss, {
        row_small: false,
        row_large: false
      });
      const exported = await adapter.exportStepBodies(document);
      expect(exported.bodies.map((body) => body.bodyId)).toEqual([
        expect.anything(),
        stop
      ]);
      const report = await interference(adapter, document);
      expect(report.missing).toContain('c_boss');
      const { live, components, position } = await sweepRequest(
        adapter,
        document
      );
      const swept = await adapter.assemblyInterferenceSweep(
        live,
        components,
        [position],
        'sweep_hidden_failed_pin'
      );
      expect(swept.positions).toHaveLength(1);
      // Shown in either, it refuses both, as the export does.
      const shown = withBodyShown(base, boss, {
        row_small: true,
        row_large: false
      });
      await expect(interference(adapter, shown)).rejects.toThrow(
        /^Interference check refused: Boss is shown in configuration “Large”/
      );
    });

    it('refuses a mesh file of a row whose linked sheet fails with the reason STEP gives (P2)', async () => {
      const { document } = await projectedEdgeDocument(adapter, {
        lockCircle: true
      });
      const step = await adapter.planExactExport(document, {
        rowId: 'row_wide'
      });
      expect(step.refusal).toMatch(
        /^Configuration “Wide” cannot be exported: Above cannot be solved: /
      );
      await expect(
        adapter.exportConfigurationRow(document, 'row_wide')
      ).rejects.toThrow(step.refusal!);
      // The model's own row is the model; a row that solves is that row.
      await expect(
        adapter.exportConfigurationRow(
          document,
          document.configurations!.activeRowId
        )
      ).resolves.toBe(document);
      const model = fixture({ pinned: false });
      const large = await adapter.exportConfigurationRow(
        model.document,
        'row_large'
      );
      expect(large.configurations?.activeRowId).toBe('row_large');
      const xs = stlXs(await adapter.exportStl(large, [model.boss]));
      expect(Math.max(...xs)).toBeCloseTo(47, 1);
    });

    it('inserts a project that pins no part to another row as before, a failed step’s stand-in included (P2)', async () => {
      // Broken fails Pocket's cut, so the uncut Stock stands under its id,
      // and Pad builds nothing. Main inserts Base and that stand-in.
      const { document } = rowExportScopeModel();
      const broken = activateConfiguration(document, { rowId: 'broken' });
      const inserted = await prepareProjectInsert(
        backupOf(broken),
        toUserId('user_insert_broken_row')
      );
      expect(inserted.bodies).toHaveLength(2);
      expect(inserted.failureNote ?? null).toBeNull();
    });
  }
);

describe(
  'review of #2477 at 1db5b3f: a pinned part is read from its own row throughout',
  { timeout: 180_000 },
  () => {
    const stlXs = (stl: string) =>
      [...stl.matchAll(/vertex\s+(\S+)\s+\S+\s+\S+/g)].map((match) =>
        Number(match[1])
      );
    const AP242 = {
      protocol: 'ap242',
      timestamp: '2026-11-30T00:00:00'
    } as const;

    /** `document` with part `componentId` moved `x` along X. */
    function placedAt(
      document: ProjectDocument,
      componentId: string,
      x: number
    ): ProjectDocument {
      const set = document.assembly!;
      return {
        ...document,
        assembly: {
          ...set,
          components: set.components.map((component) =>
            component.id === componentId
              ? {
                  ...component,
                  placement: {
                    ...IDENTITY_PLACEMENT,
                    translation: { x, y: 0, z: 0 }
                  }
                }
              : component
          )
        }
      };
    }

    /** The built face of `bodyId` whose outward normal is +Z. */
    async function capOf(document: ProjectDocument, bodyId: BodyId) {
      const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
      const face = bodies[bodyId]!.topology!.faces.find(
        (candidate) =>
          candidate.geometry?.surfaceType === 'plane' &&
          (candidate.geometry.normal?.z ?? 0) > 0.999
      )!;
      return { bodies, face };
    }

    it('places a part pinned to a row that builds by its own row, though the active row hides it (P1)', async () => {
      // Boss shows Large (x = 45), moved 100 mm along X in the assembly,
      // and Small, the active row, hides it.
      const { document: base, boss } = fixture();
      const document = withBodyShown(placedAt(base, 'c_boss', 100), boss, {
        row_small: false,
        row_large: true
      });
      const xs = stlXs(await adapter.exportStl(document, [boss]));
      expect(Math.min(...xs)).toBeCloseTo(143, 1);
      expect(Math.max(...xs)).toBeCloseTo(147, 1);
      // STEP keeps the part's occurrence: its frame is the pose's inverse.
      const frames = stepOccurrenceFrames(
        await adapter.exportStep(document, [boss])
      );
      expect(frames.map((frame) => frame.origin[0])).toEqual([
        expect.closeTo(-100, 6)
      ]);
      const planned = await adapter.exportExact('iges', document, {
        rowId: null,
        bodyIds: [boss]
      });
      expect(planned.plan).toMatchObject({ refusal: null, bodyIds: [boss] });
    });

    it('refuses a body sketched on the face of a part pinned to a failing row (P1)', async () => {
      // A stud sketched on Boss's cap, its own body. Boss shows Large,
      // whose Distance sketch does not settle.
      const { document: model, boss } = fixture({
        pinned: false,
        conflict: true
      });
      const { face } = await capOf(model, boss);
      const attached = faceSketchAttachment({
        bodyId: boss,
        pickedHash: face.hash,
        face
      });
      if (!attached.ok || attached.attachment !== 'associative')
        throw new Error('Expected an associative cap.');
      const sketched = addSketchFeature(model, {
        name: 'Stud sketch',
        planeRef: attached.planeRef,
        objects: [{ objectKind: 'circle', radius: 1, centerX: 0, centerY: 0 }]
      });
      const stud = extrudeSketch(sketched.document, {
        name: 'Stud',
        sketchId: sketched.sketchId,
        distance: 3
      });
      // Following the model, the stud stands on Small's boss at x = 30.
      const free = stlXs(await adapter.exportStl(stud.document, [stud.bodyId]));
      expect(Math.max(...free)).toBeCloseTo(31, 1);
      const document = updateAssemblyComponent(stud.document, {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const refused =
        /^Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /;
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [stud.bodyId]
      });
      expect(plan).toMatchObject({ bodyIds: [] });
      expect(plan.refusal).toMatch(refused);
      await expect(adapter.exportStl(document, [stud.bodyId])).rejects.toThrow(
        refused
      );
    });

    it('places model PMI against the bodies the file writes, and says what a row-written part leaves out (P2)', async () => {
      // Boss (pinned to Large, which builds) is written before Stop.
      const { document: base, boss, stop } = fixture();
      const { bodies, face: stopTop } = await capOf(base, stop);
      const { face: bossCap } = await capOf(base, boss);
      const annotation = (
        name: string,
        letter: string,
        bodyId: BodyId,
        hash: number
      ): ModelPmiAnnotation => ({
        pmiId: `pmi_${name}` as ModelPmiId,
        kind: 'datum-feature',
        face: pmiFaceRef(bodies, bodyId, hash)!,
        anchor: { x: 0, y: 0, z: 0 },
        letter
      });
      const document: ProjectDocument = {
        ...base,
        pmi: {
          annotations: [
            annotation('stop', 'A', stop, stopTop.hash),
            annotation('boss', 'B', boss, bossCap.hash)
          ]
        }
      };
      const both = await adapter.exportStepReport(
        document,
        [boss, stop],
        AP242
      );
      expect(both.text).toMatch(/DATUM\('datum A'/);
      expect(both.text).not.toMatch(/DATUM\('datum B'/);
      expect(both.warnings).toEqual([
        expect.stringMatching(
          /B.* — its part is written as another configuration builds it/
        )
      ]);
      const alone = await adapter.exportStepReport(document, [boss], AP242);
      expect(alone.warnings).toEqual(both.warnings);
    });

    it('passes over a hidden failed pin though a copy of it is shown outside the check (P2)', async () => {
      const { document: base, boss } = fixture({ conflict: true });
      const hidden = withBodyShown(base, boss, {
        row_small: false,
        row_large: false
      });
      // A visible mirror of Boss that no part of the assembly shows.
      const document = mirrorBody(hidden, {
        name: 'Boss mirror',
        targetBodyId: boss,
        plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      }).document;
      const report = await interference(adapter, document);
      expect(report.missing).toContain('c_boss');
      const { live, components, position } = await sweepRequest(
        adapter,
        document
      );
      const swept = await adapter.assemblyInterferenceSweep(
        live,
        components,
        [position],
        'sweep_hidden_pin_with_copy'
      );
      expect(swept.positions).toHaveLength(1);
      // An export of the copy carries Boss, so it still refuses.
      await expect(adapter.exportStepBodies(document)).rejects.toThrow(
        /^Export refused: Boss is shown in configuration “Large”/
      );
    });
  }
);

describe(
  'review of #2477 at b69f3d6: dependents, placement and resolution are the document’s own',
  { timeout: 180_000 },
  () => {
    const stlXs = (stl: string) =>
      [...stl.matchAll(/vertex\s+(\S+)\s+\S+\s+\S+/g)].map((match) =>
        Number(match[1])
      );

    /** `document` with part `componentId` moved `x` along X. */
    function placedAt(
      document: ProjectDocument,
      componentId: string,
      x: number
    ): ProjectDocument {
      const set = document.assembly!;
      return {
        ...document,
        assembly: {
          ...set,
          components: set.components.map((component) =>
            component.id === componentId
              ? {
                  ...component,
                  placement: {
                    ...IDENTITY_PLACEMENT,
                    translation: { x, y: 0, z: 0 }
                  }
                }
              : component
          )
        }
      };
    }

    const mirrorX = {
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 }
    };

    it('places a mirror pinned to a row that builds by its own part, never its hidden source’s (P1)', async () => {
      // Boss is hidden in both rows and its part sits 200 mm along X. Its
      // mirror is a part of its own, pinned to Large, which shows it.
      const { document: base, boss } = fixture({ pinned: false });
      const hidden = withBodyShown(placedAt(base, 'c_boss', 200), boss, {
        row_small: false,
        row_large: false
      });
      const mirrored = mirrorBody(hidden, {
        name: 'Mirror',
        targetBodyId: boss,
        plane: mirrorX
      });
      const pinned = pinTo(
        mirrored.document,
        'c_mirror',
        'Mirror',
        mirrored.bodyId,
        'row_large'
      );
      // Boss's part last in display order, where it would win a body both
      // parts resolve to: the model resolves it to the mirror, as Boss is
      // hidden, but Assemble draws the mirror for its own part.
      const set = pinned.assembly!;
      const document: ProjectDocument = {
        ...pinned,
        assembly: {
          ...set,
          components: [
            ...set.components.filter((component) => component.id !== 'c_boss'),
            set.components.find((component) => component.id === 'c_boss')!
          ]
        }
      };
      // Large's boss is at x = 45, so its mirror is at -47..-43, unmoved.
      const xs = stlXs(await adapter.exportStl(document, [mirrored.bodyId]));
      expect(Math.min(...xs)).toBeCloseTo(-47, 1);
      expect(Math.max(...xs)).toBeCloseTo(-43, 1);
      const frames = stepOccurrenceFrames(
        await adapter.exportStep(document, [mirrored.bodyId])
      );
      expect(
        frames.some(
          (frame) => Math.abs(Math.abs(frame.origin[0]!) - 200) < 1e-6
        )
      ).toBe(false);
    });

    it('refuses the check for a failing pin whose part the resolver may draw as a shown body down a mirror and split chain (P2)', async () => {
      // Boss shows Large, which fails. M1 mirrors Boss; a split consumes
      // Boss; M2 mirrors M1. Everything but M2 is hidden in both rows: once
      // Boss is consumed, Assemble's resolver may draw the part as M2.
      const { document: base, boss } = fixture({ conflict: true });
      const m1 = mirrorBody(base, {
        name: 'M1',
        targetBodyId: boss,
        plane: mirrorX
      });
      const split = commandFactories.splitBody({
        name: 'Halved',
        targetBodyId: boss,
        plane: { origin: { x: 30, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      });
      split.validate(m1.document);
      let document = split.apply(m1.document);
      const splitFeature = listNodesByKind(document, 'feature').find(
        (node) => node.data.featureKind === 'split'
      )!;
      if (splitFeature.data.featureKind !== 'split') throw new Error('split');
      const halves = [
        splitFeature.bodyId as BodyId,
        splitFeature.data.secondBodyId
      ];
      document = mirrorBody(document, {
        name: 'M2',
        targetBodyId: m1.bodyId,
        plane: { origin: { x: 0, y: 20, z: 0 }, normal: { x: 0, y: 1, z: 0 } }
      }).document;
      for (const bodyId of [boss, m1.bodyId, ...halves])
        document = withBodyShown(document, bodyId, {
          row_small: false,
          row_large: false
        });
      const refused =
        /^Interference check refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /;
      await expect(interference(adapter, document)).rejects.toThrow(refused);
      const { live, components, position } = await sweepRequest(
        adapter,
        document
      );
      await expect(
        adapter.assemblyInterferenceSweep(
          live,
          components,
          [position],
          'sweep_mirror_split_chain'
        )
      ).rejects.toThrow(refused);
    });

    it('exports a body drawn from an unlinked projection of a failing pin’s edge, which keeps its own geometry (P2)', async () => {
      const { document: model, boss } = fixture({
        pinned: false,
        conflict: true
      });
      const derived = await adapter.syncDocument(model);
      const rim = (
        derived.bodyRepresentations[boss]?.topology?.edges ?? []
      ).find((edge) => {
        const zs = edge.points.filter((_value, index) => index % 3 === 2);
        return zs.length > 3 && zs.every((z) => Math.abs(z - 5) < 1e-6);
      });
      if (!rim?.reference) throw new Error('no top rim of Boss');
      const plane = { type: 'canonical', plane: 'XY', offset: 10 } as const;
      const projected = projectEdgeToSketch(
        projectableCurveFromTopology(rim),
        frameForPlaneRef(plane, (value) => Number(value))
      );
      if (projected.status !== 'projected') throw new Error(projected.reason);
      const sketched = addSketchFeature(model, {
        name: 'Copied rim',
        planeRef: plane,
        objects: [
          {
            ...projected.data,
            projection: {
              mode: 'unlinked',
              source: { bodyId: boss, edgeReference: rim.reference }
            }
          }
        ]
      });
      const copy = extrudeSketch(sketched.document, {
        name: 'Rim copy',
        sketchId: sketched.sketchId,
        distance: 2
      });
      const document = updateAssemblyComponent(copy.document, {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [copy.bodyId]
      });
      expect(plan).toMatchObject({ refusal: null, bodyIds: [copy.bodyId] });
      const xs = stlXs(await adapter.exportStl(document, [copy.bodyId]));
      expect(Math.min(...xs)).toBeCloseTo(28, 1);
      expect(Math.max(...xs)).toBeCloseTo(32, 1);
      // Boss itself still refuses.
      await expect(adapter.exportStl(document, [boss])).rejects.toThrow(
        /^Export refused: Boss is shown in configuration “Large”/
      );
    });
  }
);

describe(
  'review of #2477 at 70a7142: the body-seeded walk reads every step of the history',
  { timeout: 180_000 },
  () => {
    it('refuses a suppressed trim that passes a union holding a failing pin through (P1)', async () => {
      // A 30 mm block united with Boss, the tool kept; Boss shows Large,
      // which fails. The union stands under the suppressed Trim's result
      // id, Small's Boss out to x = 32.
      const { document: base, boss } = fixture({
        pinned: false,
        conflict: true
      });
      const blocked = addPrimitiveFeature(base, {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 6, depth: 6 }
      });
      const block = blocked.bodyOrder.at(-1)!;
      const united = booleanBodies(blocked, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [block, boss],
        keepOriginals: 'tools'
      });
      // "Trim" subtracts a cutter from the union, but is suppressed: it
      // hands the union on under its own result id (ADR-017).
      const cut = addPrimitiveFeature(united.document, {
        name: 'Cutter',
        bodyName: 'Cutter',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      });
      const cutter = cut.bodyOrder.at(-1)!;
      const trim = booleanBodies(cut, {
        name: 'Trim',
        operation: 'subtract',
        targetBodyIds: [united.bodyId, cutter]
      });
      const trimmed = trim.bodyId;
      const trimFeature = listNodesByKind(trim.document, 'feature').find(
        (node) => node.bodyId === trimmed
      )!;
      let document: ProjectDocument = {
        ...trim.document,
        nodes: {
          ...trim.document.nodes,
          [trimFeature.id]: {
            ...trimFeature,
            metadata: { ...trimFeature.metadata, suppressed: true }
          }
        }
      };
      // Following the model, the Trim's id holds the whole union.
      const free = await stepBounds(
        await adapter.exportStep(document, [trimmed])
      );
      expect(Math.max(...free.map((box) => box[3]!))).toBeCloseTo(32, 6);
      document = updateAssemblyComponent(document, {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const refused =
        /^Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is /;
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [trimmed]
      });
      expect(plan).toMatchObject({ bodyIds: [] });
      expect(plan.refusal).toMatch(refused);
      await expect(adapter.exportStl(document, [trimmed])).rejects.toThrow(
        refused
      );
    });

    it('exports past a scripted custom feature on another body, a dependent only of its own target (P2)', async () => {
      // Boss shows Large, which builds. A rounded tray is scripted on a
      // separate plate later in history.
      const { document: base, boss, stop } = fixture();
      const plated = addPrimitiveFeature(base, {
        name: 'Plate',
        bodyName: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 30, depth: 20 }
      });
      const plate = plated.bodyOrder.at(-1)!;
      const published = publishScript(
        [
          'script "openzcad.test/rounded-tray" "1.0.0" api 1 {',
          '  input round: length = `5 mm`',
          '  input wall: length = `2 mm`',
          '  pick corners: edges 4 = edges().type("line").axis("z")',
          '  step fillet { edges: #corners, radius: `round` }',
          '  pick top: face = faces().normal("z").max("z")',
          '  step shell { faces: #top, thickness: `wall` }',
          '}'
        ].join('\n')
      );
      expect(
        published.diagnostics.filter((entry) => entry.severity === 'error')
      ).toEqual([]);
      const tray = commandFactories.customFeature({
        name: 'Tray',
        targetBodyId: plate,
        script: published.script!,
        inputs: {}
      });
      tray.validate(plated);
      const document = tray.apply(plated);
      const trayFeature = listNodesByKind(document, 'feature').find(
        (node) => node.data.featureKind === 'custom-feature'
      )!;
      // Stop alone is written.
      await expect(adapter.exportStl(document, [stop])).resolves.toMatch(
        /^solid /
      );
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [stop]
      });
      expect(plan).toMatchObject({ refusal: null, bodyIds: [stop] });
      // The tray depends on the plate, never on Boss; on its own target it
      // is a dependent, as a fillet would be.
      expect(
        bodyDependents(document, boss).bodies.has(trayFeature.bodyId!)
      ).toBe(false);
      expect(
        bodyDependents(document, plate).bodies.has(trayFeature.bodyId!)
      ).toBe(true);
    });

    it('exports a plate whose scripted input is keyed sketchId, though its text names a sketch projecting a failing pin (#2541)', async () => {
      // Boss shows Large, which fails. A sketch projects Boss's top rim,
      // linked, so what reads that sketch depends on Boss. A scripted
      // round on a separate plate has an input keyed `sketchId` whose
      // expression, the parameter `rim_round` (5 mm), is that sketch's id
      // as text: a value, never a reference to the sketch.
      const { document: model, boss } = fixture({
        pinned: false,
        conflict: true
      });
      const derived = await adapter.syncDocument(model);
      const rim = (
        derived.bodyRepresentations[boss]?.topology?.edges ?? []
      ).find((edge) => {
        const zs = edge.points.filter((_value, index) => index % 3 === 2);
        return zs.length > 3 && zs.every((z) => Math.abs(z - 5) < 1e-6);
      });
      if (!rim?.reference) throw new Error('no top rim of Boss');
      const plane = { type: 'canonical', plane: 'XY', offset: 10 } as const;
      const projected = projectEdgeToSketch(
        projectableCurveFromTopology(rim),
        frameForPlaneRef(plane, (value) => Number(value))
      );
      if (projected.status !== 'projected') throw new Error(projected.reason);
      const sketched = addSketchFeature(model, {
        name: 'Traced rim',
        planeRef: plane,
        ids: {
          ...createSketchFeatureIds(1),
          sketchId: toSketchId('rim_round')
        },
        objects: [
          {
            ...projected.data,
            projection: {
              mode: 'linked',
              source: { bodyId: boss, edgeReference: rim.reference }
            }
          }
        ]
      });
      expect(sketched.sketchId).toBe('rim_round');
      let document = setParameter(sketched.document, {
        name: 'rim_round',
        expression: '5 mm',
        quantity: 'length'
      });
      document = addPrimitiveFeature(document, {
        name: 'Plate',
        bodyName: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 30, depth: 20 }
      });
      const plate = document.bodyOrder.at(-1)!;
      const published = publishScript(
        [
          'script "openzcad.test/rounded-plate" "1.0.0" api 1 {',
          '  input sketchId: length = `2 mm`',
          '  pick corners: edges 4 = edges().type("line").axis("z")',
          '  step fillet { edges: #corners, radius: `sketchId` }',
          '}'
        ].join('\n')
      );
      expect(
        published.diagnostics.filter((entry) => entry.severity === 'error')
      ).toEqual([]);
      const round = commandFactories.customFeature({
        name: 'Round',
        targetBodyId: plate,
        script: published.script!,
        inputs: { sketchId: 'rim_round' }
      });
      round.validate(document);
      document = updateAssemblyComponent(round.apply(document), {
        componentId: 'c_boss',
        configurationId: 'row_large'
      });
      const rounded = listNodesByKind(document, 'feature').find(
        (node) => node.data.featureKind === 'custom-feature'
      )!.bodyId!;
      // The round builds at 5 mm in the active row.
      const built = await adapter.syncDocument(document);
      expect(
        (built.featureWarnings ?? []).filter(
          (warning) => warning.featureName === 'Round'
        )
      ).toEqual([]);
      expect(bodyDependents(document, boss).bodies.has(rounded)).toBe(false);
      const plan = await adapter.planExactExport(
        document,
        { rowId: null, bodyIds: [rounded] },
        { failures: exportFailureReader }
      );
      expect(plan).toMatchObject({
        refusal: null,
        bodyIds: [rounded],
        failures: { heldOut: 0, stale: 0, note: null }
      });
      const step = await adapter.exportExact(
        'step',
        document,
        { rowId: null, bodyIds: [rounded] },
        { failures: exportFailureReader }
      );
      expect(step.report.bodyCount).toBe(1);
      const solids = await stepBounds(step.report.text);
      expect(solids).toHaveLength(1);
      expect(solids[0]![3]! - solids[0]![0]!).toBeCloseTo(40, 6);
      // Boss itself still refuses.
      await expect(
        adapter.planExactExport(document, { rowId: null, bodyIds: [boss] })
      ).resolves.toMatchObject({
        bodyIds: [],
        refusal: expect.stringMatching(
          /^Export refused: Boss is shown in configuration “Large”/
        ) as unknown
      });
    });
  }
);

describe('buildConfigurationRowWith', () => {
  const { document } = fixture({ pinned: false });

  it('applies the row, solves it, then builds what the solve returned', async () => {
    const steps: string[] = [];
    const solved = { ...document, name: 'Solved' };
    const built = await buildConfigurationRowWith(document, 'row_large', {
      solve: async (source, row) => {
        steps.push('solve');
        expect(source).toBe(document);
        expect(row.configurations?.activeRowId).toBe('row_large');
        return solved;
      },
      build: async (row) => {
        steps.push('build');
        expect(row).toBe(solved);
        return { built: 'geometry', clean: true, waiting: false };
      }
    });
    expect(steps).toEqual(['solve', 'build']);
    expect(built).toEqual({ kind: 'built', row: solved, built: 'geometry' });
  });

  it('fails a row that cannot be applied, solved or built, with the reason and no geometry', async () => {
    let builds = 0;
    const build = async () => {
      builds += 1;
      return { built: 'geometry', clean: true, waiting: false };
    };
    const missing = await buildConfigurationRowWith(document, 'row_missing', {
      build
    });
    expect(missing).toMatchObject({
      kind: 'failed',
      rowId: 'row_missing',
      stage: 'apply'
    });
    const conflict = new Error('Distance is Constraints conflict.');
    const unsolved = await buildConfigurationRowWith(document, 'row_large', {
      solve: async () => {
        throw conflict;
      },
      build
    });
    expect(unsolved).toEqual({
      kind: 'failed',
      rowId: 'row_large',
      stage: 'solve',
      reason: 'Distance is Constraints conflict.',
      error: conflict
    });
    expect(builds).toBe(0);
    const unbuilt = await buildConfigurationRowWith(document, 'row_large', {
      build: async () => {
        throw new Error('Above cannot be solved: the edge moved.');
      }
    });
    expect(unbuilt).toMatchObject({
      kind: 'failed',
      stage: 'build',
      reason: 'Above cannot be solved: the edge moved.'
    });

    // The type itself: a failed row has a reason and no geometry, so a
    // caller cannot read one without first ruling `failed` out.
    if (unsolved.kind === 'failed') {
      const reason: string = unsolved.reason;
      expect(reason).toBe('Distance is Constraints conflict.');
      // @ts-expect-error a failed row carries no geometry
      expect(unsolved.built).toBeUndefined();
      // @ts-expect-error nor a row document to build one from
      expect(unsolved.row).toBeUndefined();
    }
    // @ts-expect-error geometry is unreachable before `failed` is ruled out
    expect(unsolved.built).toBeUndefined();
    if (unsolved.kind !== 'failed') {
      const geometry: string = unsolved.built;
      expect(geometry).toBe('never');
    }
  });

  it('rethrows what says nothing of the row, as it is', async () => {
    const cancelled = new Error('cancelled');
    await expect(
      buildConfigurationRowWith(document, 'row_large', {
        build: async () => {
          throw cancelled;
        },
        rethrow: (error) => error === cancelled
      })
    ).rejects.toBe(cancelled);
  });

  it('marks a build that is not clean, or that waited, as a stand-in', async () => {
    const state = (clean: boolean, waiting: boolean) =>
      buildConfigurationRowWith(document, 'row_large', {
        build: async () => ({ built: null, clean, waiting })
      }).then((result) =>
        result.kind === 'stand-in'
          ? { kind: result.kind, waiting: result.waiting }
          : { kind: result.kind }
      );
    expect(await state(true, false)).toEqual({ kind: 'built' });
    expect(await state(false, false)).toEqual({
      kind: 'stand-in',
      waiting: false
    });
    expect(await state(true, true)).toEqual({
      kind: 'stand-in',
      waiting: true
    });
    expect(await state(false, true)).toEqual({
      kind: 'stand-in',
      waiting: true
    });
  });
});
