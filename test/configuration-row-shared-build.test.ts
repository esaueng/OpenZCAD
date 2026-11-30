import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addAssemblyComponents,
  addPrimitiveFeature,
  addSketchConstraint,
  assemblyInterferenceOperands,
  addConfigurationColumn,
  addConfigurationRow,
  attachDerivedState,
  booleanBodies,
  buildConfigurationRowWith,
  createConfigurations,
  createProjectDocument,
  findBodyNode,
  importMeshBody,
  setConfigurationCell,
  documentForConfiguration,
  listNodesByKind,
  mirrorBody,
  updateAssemblyComponent,
  updateSketchObjects
} from '@openzcad/document-core';
import { commandFactories } from '@openzcad/command-system';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  IDENTITY_PLACEMENT,
  toUserId,
  type AssemblyInterferencePair,
  type BodyClashVerdict,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { buildConfigurationRowState } from '../apps/web/src/lib/configurationRowGeometry';
import { prepareProjectInsert } from '../apps/web/src/lib/projectInsertPrepare';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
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
import { drivenSketchesDocument } from './support/driven-sketches';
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

/** The viewport's build of a row, over the same exact kernel. */
function viewportRow(document: ProjectDocument, rowId: string) {
  return buildConfigurationRowState(
    document,
    rowId,
    async (candidate) => {
      const derived = await adapter.syncDocument(candidate);
      return {
        status: 'ready',
        bodyRepresentations: derived.bodyRepresentations,
        warnings: derived.warnings
      } as never;
    },
    new AbortController().signal,
    solve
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

    it('never writes the model for a pinned row whose sketch does not settle: names it, or refuses', async () => {
      const { document, boss, stop } = fixture({ conflict: true });

      // Assemble: the row is an error, so the part is drawn as the model
      // has it.
      const refusal = await viewportRow(document, 'row_large').then(
        () => null,
        (error: unknown) => (error as Error).message
      );
      expect(refusal).toMatch(/^Distance is /);

      // The export (round 4): Small's boss at x = 30 is never written for
      // the part. Without a failure reader, nothing can name it: refused.
      const unnamed =
        'Export refused: Boss is shown in configuration “Large”, which cannot be built: ' +
        refusal!;
      await expect(
        adapter.planExactExport(document, { rowId: null, bodyIds: [boss] })
      ).resolves.toMatchObject({ bodyIds: [], refusal: unnamed });
      await expect(adapter.exportStepBodies(document)).rejects.toThrow(unnamed);
      // With the reader, the part is left out and named by its sketch.
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).toContain(stop);
      expect(plan.bodyIds).not.toContain(boss);
      expect(plan.failures?.note).toMatch(
        /^Boss not exported: “Distance” in Large failed to rebuild/
      );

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

      // The check: the part's geometry is unknown, never called clear,
      // and the report alone says it is not final: the row fails as the
      // model stands, so checking again changes nothing until it is fixed.
      const report = await interference(adapter, document);
      expect(verdictOf(report.pairs, 'c_boss', 'c_stop')).toMatchObject({
        kind: 'unknown',
        reason: 'configuration_unavailable',
        message: 'the Large configuration of Boss could not be built'
      });
      expect(report).toMatchObject({ provisional: true, unbuilt: true });

      // Insert Project reads the backup as the export does: the failed
      // pin's part is left out and named, never inserted at Small's x = 30
      // (round 2 inserted it there; round 4 changes that).
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_pinned_row')
      );
      const written = (await stepBounds(inserted.stepText)).filter(
        (box) => box[0]! > 20 && box[0]! < 40
      );
      expect(written).toEqual([]);
      expect(inserted.bodies).toHaveLength(plan.bodyIds.length);
      expect(inserted.failureNote).toBe(plan.failures!.note);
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

    it('follows a pinned part to the body it shows, as Assemble does, before a failed row is judged', async () => {
      // Alpha's part was made from body A, which a union consumed into B.
      // Large hides A and shows B, and its unrelated Distance sketch does
      // not settle. Assemble draws the part as B: B is left out and named.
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
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).not.toContain(united.bodyId);
      expect(plan.failures?.note).toMatch(
        /^Alpha not exported: “Distance” in Large failed to rebuild/
      );
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_consumed_pin')
      );
      expect(inserted.failureNote).toBe(plan.failures!.note);
      // A scope naming the part by A, the body it was made from, says the
      // same: the omission is the part's, under whichever body.
      const scoped = await adapter.planExactExport(
        document,
        { rowId: null, bodyIds: [alpha, bodyOfStop(document)] },
        { failures: exportFailureReader }
      );
      expect(scoped.refusal).toBeNull();
      expect(scoped.failures?.note).toBe(plan.failures!.note);
    });

    it('does not take a copy for the part it was made from when a failed pin is scoped', async () => {
      // Alpha's part is pinned to the failing Large; Mirror is an
      // independent copy of Alpha that follows the model. An STL of the
      // copy alone is written: Alpha is not in it.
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
      await expect(
        adapter.exportStl(document, [mirrored.bodyId])
      ).resolves.toMatch(/^solid /);
      await expect(adapter.exportStl(document, [alpha])).rejects.toThrow(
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

    it('inserts a project as its export reads it: a part its pinned row cannot build is left out and named', async () => {
      // Peg is pinned to Wide, whose moved edge its locked sheet cannot
      // follow: Wide builds no Peg.
      const { document, blockId, pegId } = await pinnedPegDocument(adapter, {
        lockCircle: true
      });
      const plan = await adapter.planExactExport(
        document,
        { rowId: null },
        { failures: exportFailureReader }
      );
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).toEqual([blockId]);
      expect(plan.failures?.note).toMatch(/Peg/);

      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_failed_pin')
      );
      // Narrow's Peg is never inserted for the part Wide failed to build.
      expect(inserted.bodies).toHaveLength(1);
      expect(await stepBounds(inserted.stepText)).toHaveLength(1);
      expect(inserted.failureNote).toBe(plan.failures!.note);
      expect(pegId).not.toBe(blockId);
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

    it('reads a healthy part of a partly built pinned row as it reads a fully built one', async () => {
      // Peg and Plate show Wide. Unlocked, Wide builds both; locked, its
      // sheet cannot follow the edge and Wide builds Plate alone. Either
      // way Plate is an exact body of another row: the same F06 refusal,
      // which the partial build neither causes nor changes.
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
        expect(plan.bodyIds).toEqual([]);
        refusals.push(plan.refusal);
      }
      expect(refusals[0]).toMatch(
        /^Export refused: Assemble shows Peg in Wide and Plate in Wide,/
      );
      expect(refusals[1]).toMatch(
        /^Export refused: Assemble shows Plate in Wide,/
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
        ).resolves.toMatchObject({
          refusal: expect.stringMatching(/Large/) as unknown
        });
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

    it('names a pinned part the model suppresses when its row fails, and refuses on a solver failure', async () => {
      // Small suppresses Alpha's box; Large builds and shows it, and Alpha
      // shows Large, whose unrelated Distance sketch does not settle. The
      // model has no body for Alpha: it is named, never dropped unsaid.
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
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).toContain(stop);
      expect(plan.failures?.note).toMatch(
        /^Alpha not exported: “Distance” in Large failed to rebuild/
      );
      const inserted = await prepareProjectInsert(
        backupOf(document),
        toUserId('user_insert_suppressed_pin')
      );
      expect(inserted.failureNote).toBe(plan.failures!.note);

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

    it('names a pinned part its row may show by its source, though the model shows it by another body', async () => {
      // Small splits Alpha's box A and consumes it, so Alpha shows the
      // second half B there. Large suppresses the split, shows A and hides
      // B, and its unrelated Distance sketch does not settle: A is one of
      // Alpha's bodies, so Alpha is named.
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
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).not.toContain(second);
      expect(plan.failures?.note).toMatch(
        /^Alpha not exported: “Distance” in Large failed to rebuild/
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
        // row through the same solved row build: Large's boss, refused as
        // another row's part, and no solve again.
        await expect(
          counted.planExactExport(
            document,
            { rowId: null, bodyIds: [boss] },
            { failures: exportFailureReader }
          )
        ).resolves.toMatchObject({
          bodyIds: [],
          refusal: expect.stringMatching(
            /Assemble shows Boss in Large/
          ) as unknown
        });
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
      expect(built).toEqual({
        row: plain,
        built: plain,
        standIn: false,
        waiting: false
      });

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
    expect(built).toEqual({
      row: solved,
      built: 'geometry',
      standIn: false,
      waiting: false
    });
  });

  it('builds nothing for a row that cannot be applied or solved', async () => {
    let builds = 0;
    const build = async () => {
      builds += 1;
      return { built: null, clean: true, waiting: false };
    };
    await expect(
      buildConfigurationRowWith(document, 'row_missing', { build })
    ).rejects.toThrow();
    await expect(
      buildConfigurationRowWith(document, 'row_large', {
        solve: async () => {
          throw new Error('Distance is Constraints conflict.');
        },
        build
      })
    ).rejects.toThrow('Distance is Constraints conflict.');
    expect(builds).toBe(0);
  });

  it('marks a build that is not clean, or that waited, as a stand-in', async () => {
    const state = (clean: boolean, waiting: boolean) =>
      buildConfigurationRowWith(document, 'row_large', {
        build: async () => ({ built: null, clean, waiting })
      }).then(({ standIn, waiting }) => ({ standIn, waiting }));
    expect(await state(true, false)).toEqual({
      standIn: false,
      waiting: false
    });
    expect(await state(false, false)).toEqual({
      standIn: true,
      waiting: false
    });
    expect(await state(true, true)).toEqual({ standIn: true, waiting: true });
    expect(await state(false, true)).toEqual({ standIn: true, waiting: true });
  });
});
