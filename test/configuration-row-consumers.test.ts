import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addConfigurationColumn,
  addConfigurationRow,
  addSketchConstraint,
  createConfigurations,
  filletEdges,
  listParameters,
  setConfigurationCell,
  setParameter
} from '@openzcad/document-core';
import {
  HistoryCacheIntegrityError,
  createExactKernelAdapter,
  type DrawRowRequest,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import { geometryContentKey } from '../apps/web/src/worker/exactRebuildCache';
import {
  configurationRowFailureOf,
  rowHealthFromBuild,
  type ConfigurationRowHealth
} from '../apps/web/src/lib/configurationRowHealth';
import { describeRowHealth } from '../apps/web/src/lib/configurationRowHealthWords';
import {
  buildConfigurationRowState,
  evaluateConfigurationRow
} from '../apps/web/src/lib/useConfigurationRowGeometry';
import { assemblyComponentRows } from '../apps/web/src/lib/assembly/componentRowDraw';
import { listFeaturesInOrder } from '@openzcad/document-core';
import { readDrawRow } from '../apps/web/src/lib/drawing/evaluateDrawingRow';
import {
  failedRowMessage,
  type DrawingRowBuild
} from '../apps/web/src/lib/drawing/rowBuild';
import { rowContentKey } from '../apps/web/src/lib/drawing/viewConfigurations';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { drivenSketchesDocument } from './support/driven-sketches';
import {
  ARC_RADIUS,
  onPlateTop,
  plateDocument
} from './support/crossed-fillet';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import {
  pinnedPegDocument,
  projectedEdgeDocument
} from './support/projected-edge';
import { workerRowBuild } from './support/worker-row-build';
import type * as ExactDrawingSection from '../packages/kernel-adapter/src/exact-drawing-section';
import { wholeRowRequest } from '../apps/web/src/lib/configurationRowGeometry';
import { rowExportScopeModel } from './support/row-export-scope-fixture';

/**
 * F06 (#2463, PR 3): every reader of a configuration row other than the
 * active one gets that row from the one row build
 * (`buildConfigurationRowWith`): an export writes it, Assemble draws it, a
 * drawing view projects it and the mass readout weighs it. For one model
 * with several rows, each reader gets the same status for each row and, for
 * a row that builds, the same bodies: the same row document, the same
 * bounds and the same volume. None of them falls back to the active row's
 * geometry for a row that fails.
 *
 * The model: Boss, a circle held `gap` from a locked origin and extruded,
 * and Copy, the last copy of a circle patterned at `pitch * 2`, both under
 * a table of three rows. The Boss circle is also locked where Small has it
 * (x = 30), so:
 * - Small (active): gap 30, pitch 12. Copy at x = 58.
 * - Pitch: gap 30, pitch 15. Its pattern sketch must be solved again: Copy
 *   moves to x = 70, which the active row's stored geometry does not say.
 * - Large: gap 45, pitch 15. The lock holds the circle at 30: its sketch
 *   cannot be solved, so the row fails, with the solver's reason.
 */

/**
 * #2554: a cut at this depth is refused as over the reply's allowance,
 * having taken far more of it than the whole allowance: as an over-budget
 * cut does part way. Every other cut is the kernel's own.
 */
const OVER_BUDGET_DEPTH = 987_654.321;

vi.mock(
  '../packages/kernel-adapter/src/exact-drawing-section',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ExactDrawingSection>();
    return {
      ...actual,
      drawingSectionOfShape: (
        ...args: Parameters<typeof actual.drawingSectionOfShape>
      ) => {
        const [, , plane, budget] = args;
        if (plane.depth === OVER_BUDGET_DEPTH && budget) {
          budget.remainingBytes -= 1024 * 1024 * 1024;
          throw new Error('The cut exceeds the drawing memory budget.');
        }
        return actual.drawingSectionOfShape(...args);
      }
    };
  }
);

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
  let document = addSketchConstraint(driven.document, {
    sketchId: driven.distanceSketch,
    constraint: {
      constraintKind: 'lock',
      point: { objectId: driven.circleId as never, point: 'center' },
      x: 30,
      y: 0
    }
  }).document;
  document = addConfigurationRow(document, {
    rowId: 'row_pitch',
    name: 'Pitch'
  });
  document = setConfigurationCell(document, {
    rowId: 'row_pitch',
    column: driven.columnOf('gap'),
    value: '30 mm'
  });
  document = setConfigurationCell(document, {
    rowId: 'row_pitch',
    column: driven.columnOf('pitch'),
    value: '15 mm'
  });
  return {
    document,
    boss: driven.circleBody,
    copy: driven.copyBody,
    columnOf: driven.columnOf
  };
}

interface Shape {
  /** [minX, minY, minZ, maxX, maxY, maxZ]. */
  bounds: number[];
  volume: number;
}

/** Bounds and enclosed volume of an indexed triangle mesh. */
function meshShape(
  vertices: ArrayLike<number>,
  indices: ArrayLike<number>
): Shape {
  const bounds = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity
  ];
  for (let i = 0; i < vertices.length; i += 3)
    for (let axis = 0; axis < 3; axis += 1) {
      bounds[axis] = Math.min(bounds[axis]!, vertices[i + axis]!);
      bounds[axis + 3] = Math.max(bounds[axis + 3]!, vertices[i + axis]!);
    }
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!].map(
      (index) => [
        vertices[index * 3]!,
        vertices[index * 3 + 1]!,
        vertices[index * 3 + 2]!
      ]
    ) as [number[], number[], number[]];
    volume +=
      (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) -
        a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) +
        a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) /
      6;
  }
  return { bounds, volume: Math.abs(volume) };
}

/** What each reader made of one row. */
interface Reading {
  status: 'built' | 'stand-in' | 'failed';
  reason: string | null;
  /** The row's document, as the reader built it (none for a failed row). */
  row: ProjectDocument | null;
  bodies: Map<BodyId, Shape>;
}

/** The export: a STEP of the row, as Export writes it. */
async function exportReading(
  document: ProjectDocument,
  rowId: string,
  bodyIds: readonly BodyId[]
): Promise<Reading> {
  const plan = await adapter.planExactExport(document, { rowId });
  if (plan.refusal !== null)
    return {
      status: 'failed',
      reason: plan.refusal,
      row: null,
      bodies: new Map()
    };
  const step = await adapter.exportExact('step', document, { rowId });
  const io = await loadRemusTranslators();
  const solids = [
    ...kernel.deserializeSolids(
      io.importStep(new TextEncoder().encode(step.report.text))
    )
  ];
  const bodies = new Map<BodyId, Shape>();
  for (const bodyId of bodyIds) {
    const index = step.plan.bodyIds.indexOf(bodyId);
    const solid = solids[index]!;
    bodies.set(bodyId, {
      bounds: Array.from(kernel.boundingBox(solid)),
      volume: kernel.volume(solid, 0.001)
    });
  }
  return {
    status: step.plan.failures?.note ? 'stand-in' : 'built',
    reason: null,
    row: null,
    bodies
  };
}

/**
 * Export's words for its row build: a row that cannot be built is refused
 * as such; a feature that failed in it withholds its body (a stand-in);
 * otherwise it writes the row.
 */
async function exportStatus(
  document: ProjectDocument,
  rowId: string
): Promise<Reading['status']> {
  const plan = await adapter.planExactExport(
    document,
    { rowId },
    { failures: exportFailureReader }
  );
  return /cannot be built|cannot be exported/.test(plan.refusal ?? '')
    ? 'failed'
    : plan.refusal !== null || plan.failures?.note
      ? 'stand-in'
      : 'built';
}

/**
 * Assemble: the row as App asks the worker for it (`workerRowBuild`), as it
 * draws a pinned part.
 */
async function assembleReading(
  document: ProjectDocument,
  rowId: string,
  bodyIds: readonly BodyId[]
): Promise<Reading> {
  const result = await evaluateConfigurationRow(
    document,
    rowId,
    workerRowBuild(adapter),
    new AbortController().signal
  );
  const health = rowHealthFromBuild(result);
  if (result.kind === 'failed')
    return {
      status: 'failed',
      reason: health.kind === 'failed' ? health.failure.reason : null,
      row: null,
      bodies: new Map()
    };
  const bodies = new Map<BodyId, Shape>();
  for (const bodyId of bodyIds) {
    const body = result.built.bodyRepresentations[bodyId]!;
    bodies.set(bodyId, meshShape(body.mesh.vertices, body.mesh.indices));
  }
  return { status: result.kind, reason: null, row: result.row, bodies };
}

/**
 * The configuration table's health of a row: the background check, as
 * `ConfigurationRowsHost` runs it.
 */
async function healthReading(
  document: ProjectDocument,
  rowId: string
): Promise<ConfigurationRowHealth> {
  const build = workerRowBuild(adapter);
  return rowHealthFromBuild(
    await evaluateConfigurationRow(
      document,
      rowId,
      (source, id, options) =>
        build(source, id, { ...options, background: true }),
      new AbortController().signal
    )
  );
}

/** A row's health in the table's words, as Draw words a failed row. */
function healthWords(
  document: ProjectDocument,
  rowName: string,
  health: ConfigurationRowHealth
): string {
  return describeRowHealth(listFeaturesInOrder(document), rowName, health);
}

/**
 * Draw's request of a row, as the worker answers it: ONE build of the row
 * (`drawConfigurationRow`), with its status, its views' meshes and its
 * bodies' mass all from that build.
 */
let drawRequests = 0;
const answers = new Map<string, Promise<DrawingRowBuild>>();
/** The section views a test's Draw request cuts, as Draw asks for them. */
let drawSections: DrawRowRequest['sections'] = [];
function drawRow(
  document: ProjectDocument,
  rowId: string,
  bodyIds: readonly BodyId[]
): Promise<DrawingRowBuild> {
  const key = `${rowId}\u0001${rowContentKey(document)}`;
  let answer = answers.get(key);
  if (!answer) {
    drawRequests += 1;
    answer = adapter
      .drawConfigurationRow(document, rowId, {
        bodyIds: [...bodyIds],
        sections: drawSections
      })
      .then((result) => readDrawRow(result, rowId));
    answers.set(key, answer);
  }
  return answer;
}

/** A drawing view on the row: what it projects, from the row's answer. */
async function drawingReading(
  document: ProjectDocument,
  rowId: string,
  bodyIds: readonly BodyId[]
): Promise<Reading> {
  const result = await drawRow(document, rowId, bodyIds);
  if (result.kind === 'failed')
    return {
      status: 'failed',
      reason: failedRowMessage(document, result),
      row: null,
      bodies: new Map()
    };
  // The canonical drawing tessellation the answer holds.
  const bodies = new Map<BodyId, Shape>();
  for (const bodyId of bodyIds) {
    const meshed = result.built.tessellations[bodyId]!;
    bodies.set(bodyId, meshShape(meshed.vertices, meshed.indices));
  }
  return { status: result.kind, reason: null, row: result.row, bodies };
}

/** The mass readout of a view on the row: the same answer, weighed. */
async function massReading(
  document: ProjectDocument,
  rowId: string,
  bodyIds: readonly BodyId[]
): Promise<Reading> {
  const result = await drawRow(document, rowId, bodyIds);
  if (result.kind === 'failed')
    return {
      status: 'failed',
      reason: failedRowMessage(document, result),
      row: null,
      bodies: new Map()
    };
  const bodies = new Map<BodyId, Shape>();
  for (const bodyId of bodyIds) {
    const read = result.built.mass[bodyId]!;
    if (read.status !== 'ready') throw new Error(read.reason);
    // Bounds from the centre of mass: a round boss centres on its axis.
    const { x, y, z } = read.properties.centerOfMass;
    bodies.set(bodyId, { bounds: [x, y, z], volume: read.volume });
  }
  return { status: result.kind, reason: null, row: result.row, bodies };
}

const center = (bounds: number[]) => [
  (bounds[0]! + bounds[3]!) / 2,
  (bounds[1]! + bounds[4]!) / 2,
  (bounds[2]! + bounds[5]!) / 2
];

describe(
  'every reader of a configuration row gets the one row build (#2463)',
  { timeout: 300_000 },
  () => {
    it('gives export, Assemble, a drawing view and the mass readout the same status and bodies per row', async () => {
      answers.clear();
      drawRequests = 0;
      const { document, boss, copy } = fixture();
      // A section view across the boss's axis, as Draw asks for it.
      drawSections = [
        {
          key: 'boss-x',
          plane: { normal: { x: 1, y: 0, z: 0 }, depth: 30 },
          bodyIds: [boss]
        }
      ];
      const bodyIds = [boss, copy];
      expect(document.configurations!.activeRowId).toBe('row_small');

      // Pitch: built, with its pattern solved again.
      const pitch = {
        exported: await exportReading(document, 'row_pitch', bodyIds),
        assembled: await assembleReading(document, 'row_pitch', bodyIds),
        drawn: await drawingReading(document, 'row_pitch', bodyIds),
        weighed: await massReading(document, 'row_pitch', bodyIds)
      };
      for (const reading of Object.values(pitch))
        expect(reading.status).toBe('built');
      // Assemble and Draw build the same row document: one row build.
      expect(geometryContentKey(pitch.drawn.row!)).toBe(
        geometryContentKey(pitch.assembled.row!)
      );
      // The drawing and its mass readout read one answer: one build.
      expect(pitch.weighed.row).toBe(pitch.drawn.row);
      expect(drawRequests).toBe(1);
      // And its section view's cut is of that build: the boss cut at x = 30.
      const answer = await drawRow(document, 'row_pitch', bodyIds);
      expect(answer.kind).toBe('built');
      if (answer.kind === 'built') {
        const cut = answer.built.sections['boss-x'];
        expect(cut && 'bodies' in cut).toBe(true);
        if (cut && 'bodies' in cut)
          expect(cut.bodies[boss]!.cutFaces.length).toBeGreaterThan(0);
      }

      for (const bodyId of bodyIds) {
        const exported = pitch.exported.bodies.get(bodyId)!;
        const assembled = pitch.assembled.bodies.get(bodyId)!;
        const drawn = pitch.drawn.bodies.get(bodyId)!;
        const weighed = pitch.weighed.bodies.get(bodyId)!;
        // The same place: bounds agree to the mesh's chord, and the
        // centre of mass is the solid's centre.
        for (const mesh of [assembled, drawn])
          for (let axis = 0; axis < 6; axis += 1)
            expect(mesh.bounds[axis]!).toBeCloseTo(exported.bounds[axis]!, 2);
        const middle = center(exported.bounds);
        for (let axis = 0; axis < 3; axis += 1)
          expect(weighed.bounds[axis]!).toBeCloseTo(middle[axis]!, 3);
        // The same volume: the exact readings agree, and the meshes come
        // within their chords of it.
        expect(weighed.volume).toBeCloseTo(exported.volume, 2);
        for (const mesh of [assembled, drawn])
          expect(Math.abs(mesh.volume - exported.volume)).toBeLessThan(
            exported.volume * 0.02
          );
      }
      // The Pitch row's own geometry, not the active row's: Copy at
      // x = 10 + 4 × 15 = 70 (Small's is at 58), and Boss at x = 30.
      expect(center(pitch.exported.bodies.get(copy)!.bounds)[0]).toBeCloseTo(
        70,
        3
      );
      expect(center(pitch.drawn.bodies.get(copy)!.bounds)[0]).toBeCloseTo(
        70,
        1
      );
      expect(pitch.weighed.bodies.get(copy)!.bounds[0]!).toBeCloseTo(70, 3);
      expect(pitch.weighed.bodies.get(boss)!.bounds[0]!).toBeCloseTo(30, 3);
      // Boss: π · 2² · 5; Copy: π · 1² · 5.
      expect(pitch.weighed.bodies.get(boss)!.volume).toBeCloseTo(
        Math.PI * 20,
        2
      );
      expect(pitch.weighed.bodies.get(copy)!.volume).toBeCloseTo(
        Math.PI * 5,
        2
      );

      // Large: failed by every reader, with no geometry from any of them.
      const large = {
        exported: await exportReading(document, 'row_large', bodyIds),
        assembled: await assembleReading(document, 'row_large', bodyIds),
        drawn: await drawingReading(document, 'row_large', bodyIds),
        weighed: await massReading(document, 'row_large', bodyIds)
      };
      for (const reading of Object.values(large)) {
        expect(reading.status).toBe('failed');
        expect(reading.row).toBeNull();
        expect(reading.bodies.size).toBe(0);
      }
      // One reason, the solver's, whoever says it.
      const reason = large.assembled.reason!;
      expect(reason).toMatch(/^Distance is /);
      expect(large.exported.reason).toContain(reason);
      // The configuration table's health fails it too, with that reason.
      const largeHealth = await healthReading(document, 'row_large');
      expect(largeHealth).toMatchObject({
        kind: 'failed',
        failure: { reason }
      });
      // Draw words it as the configuration table does.
      expect(large.drawn.reason).toMatch(
        /^Failed — Large: sketch Distance can't be solved — /
      );
      expect(large.weighed.reason).toBe(large.drawn.reason);
      // Draw built each row once, for the view and its readout together.
      expect(drawRequests).toBe(2);
      drawSections = [];
    });

    it('fails a row for Assemble, the row health, Draw and its mass readout as STEP export fails it, when a sketch fails after the rebuild through a linked edge (#2552)', async () => {
      answers.clear();
      // Wide moves the Block's edge 12 mm past the circle the sketch Above
      // locks: Above solves for the row's values, then cannot follow the
      // moved edge in the row's rebuild. STEP export refuses the row.
      const { document, blockId, pegId } = await projectedEdgeDocument(
        adapter,
        { lockCircle: true }
      );
      const bodyIds = [blockId, pegId];
      const exported = await exportReading(document, 'row_wide', bodyIds);
      expect(exported.status).toBe('failed');
      expect(exported.reason).toMatch(/Above cannot be solved: /);
      // Draw and the readout fail it too, with nothing drawn or weighed:
      // never the upstream Block as a stand-in.
      const drawn = await drawingReading(document, 'row_wide', bodyIds);
      const weighed = await massReading(document, 'row_wide', bodyIds);
      for (const reading of [drawn, weighed]) {
        expect(reading.status).toBe('failed');
        expect(reading.row).toBeNull();
        expect(reading.bodies.size).toBe(0);
      }
      expect(drawn.reason).toMatch(
        /^Failed — Wide: sketch Above can't be solved — /
      );
      expect(weighed.reason).toBe(drawn.reason);
      // #2552: Assemble and the configuration table's health fail it too,
      // from the same row build: never a stand-in of the upstream Block.
      const assembled = await assembleReading(document, 'row_wide', bodyIds);
      expect(assembled.status).toBe('failed');
      expect(assembled.row).toBeNull();
      expect(assembled.bodies.size).toBe(0);
      expect(exported.reason).toContain(assembled.reason!);
      const health = await healthReading(document, 'row_wide');
      expect(health.kind).toBe('failed');
      // In the words Draw uses for it.
      expect(`Failed — ${healthWords(document, 'Wide', health)}`).toBe(
        drawn.reason
      );
      // Assemble draws nothing of the row: its build is refused.
      await expect(
        buildConfigurationRowState(
          document,
          'row_wide',
          workerRowBuild(adapter),
          new AbortController().signal
        )
      ).rejects.toThrow(/Above cannot be solved: /);
      // A part pinned to Wide, as Assemble reports it from that build: left
      // out and listed as refused with the row's failure, drawn from
      // nothing (never the upstream Block in the Peg's place).
      const { document: pinned, pegId: pinnedPeg } = await pinnedPegDocument(
        adapter,
        { lockCircle: true }
      );
      const pinnedRow = await evaluateConfigurationRow(
        pinned,
        'row_wide',
        workerRowBuild(adapter),
        new AbortController().signal
      );
      expect(pinnedRow.kind).toBe('failed');
      if (pinnedRow.kind !== 'failed') return;
      const parts = assemblyComponentRows(
        pinned,
        {
          builds: new Map(),
          failures: new Map([
            ['row_wide', configurationRowFailureOf(pinnedRow)]
          ]),
          contentKey: geometryContentKey(pinned)
        },
        new Map([['row_wide', rowHealthFromBuild(pinnedRow)]])
      );
      expect(parts.unavailable.get('c_peg')).toMatchObject({
        rowId: 'row_wide',
        failure: {
          reason: expect.stringMatching(/Above cannot be solved: /) as unknown
        }
      });
      expect(parts.bom.get('c_peg')).toMatchObject({
        bodyId: null,
        document: null
      });
      expect(parts.swaps.get(pinnedPeg) ?? null).toBeNull();
      // The model's own row builds, for all of them.
      const narrow = await adapter.planExactExport(document, { rowId: null });
      expect(narrow.refusal).toBeNull();
    });

    it('draws and weighs a stand-in solid as Assemble draws it, and says it is one', async () => {
      answers.clear();
      // Broken's Pocket cut fails (`h` is 0): the uncut Stock stands under
      // Pocket's id. Draw draws it, as Assemble does, so the readout weighs
      // it, from the same answer: the Stock's 20 × 10 × 6, uncut.
      const { document, pocket } = rowExportScopeModel();
      const assembled = await evaluateConfigurationRow(
        document,
        'broken',
        workerRowBuild(adapter),
        new AbortController().signal
      );
      const drawn = await drawRow(document, 'broken', [pocket]);
      expect(assembled.kind).toBe('stand-in');
      expect(drawn.kind).toBe('stand-in');
      // #2552: every reader agrees it is a stand-in, export and the
      // configuration table's health too, naming the feature that failed.
      expect(await exportStatus(document, 'broken')).toBe('stand-in');
      const health = await healthReading(document, 'broken');
      expect(health).toMatchObject({
        kind: 'stand-in',
        features: expect.arrayContaining([
          expect.objectContaining({ name: 'Pocket' })
        ]) as unknown
      });
      if (assembled.kind !== 'stand-in' || drawn.kind !== 'stand-in') return;
      expect(assembled.built.bodyRepresentations[pocket]).toBeDefined();
      expect(drawn.built.bodies[pocket]?.consumed).toBe(false);
      expect(drawn.built.tessellations[pocket]).toBeDefined();
      expect(drawn.built.failedBodies.get(pocket)?.featureName).toBe('Pocket');
      const read = drawn.built.mass[pocket]!;
      expect(read.status).toBe('ready');
      if (read.status === 'ready')
        expect(read.volume).toBeCloseTo(20 * 10 * 6, 3);
    });

    it('stops a row’s solve part way once cancelled, and holds nothing of it (#2552)', async () => {
      // Content of its own, so no earlier test's solve of the row is held.
      const base = fixture();
      const document = setConfigurationCell(base.document, {
        rowId: 'row_pitch',
        column: base.columnOf('pitch'),
        value: '16 mm'
      });
      const solves = vi.spyOn(adapter, 'solveSketch');
      let turns = 0;
      let cancelled = false;
      try {
        // A background check cancelled while its row solves: the worker's
        // first turn delivers the cancel, and no sketch is solved after it.
        await expect(
          adapter.drawConfigurationRow(
            document,
            'row_pitch',
            wholeRowRequest(),
            {
              cancellation: { isCancelled: () => cancelled },
              yieldControl: () => {
                turns += 1;
                cancelled = true;
              }
            }
          )
        ).rejects.toMatchObject({ category: 'cancelled' });
        expect(turns).toBe(1);
        expect(solves).not.toHaveBeenCalled();
      } finally {
        solves.mockRestore();
      }
      // Never held as the row's failure: asked again, it builds.
      const again = await adapter.drawConfigurationRow(
        document,
        'row_pitch',
        wholeRowRequest()
      );
      expect(again.kind).toBe('built');
    });

    it('classifies the clean retry’s own build when a broken history cache is rebuilt (#2463)', async () => {
      // The first build of the row finds the history cache it would reuse
      // broken; the sync drops it and builds again from scratch. The row is
      // classified by that retry's build, as STEP export classifies it: the
      // linked-edge row still fails, and Pitch still builds.
      const { document: linked, blockId } = await projectedEdgeDocument(
        adapter,
        { lockCircle: true }
      );
      const { document: pitched, copy } = fixture();
      const internals = adapter as unknown as {
        buildWithHistoryCache: (...args: unknown[]) => Promise<unknown>;
      };
      const original = internals.buildWithHistoryCache.bind(adapter);
      let broken = 0;
      internals.buildWithHistoryCache = (...args: unknown[]) => {
        if (broken < 2) {
          broken += 1;
          return Promise.reject(
            new HistoryCacheIntegrityError('The retained history is broken.')
          );
        }
        return original(...args);
      };
      try {
        broken = 1;
        const failed = await adapter.drawConfigurationRow(linked, 'row_wide', {
          bodyIds: [blockId],
          sections: []
        });
        expect(failed.kind).toBe('failed');
        if (failed.kind === 'failed')
          expect(failed.reason).toMatch(/Above cannot be solved: /);
        broken = 1;
        const built = await adapter.drawConfigurationRow(pitched, 'row_pitch', {
          bodyIds: [copy],
          sections: []
        });
        expect(built.kind).toBe('built');
        if (built.kind !== 'failed')
          expect(built.mass[copy]).toMatchObject({ status: 'ready' });
        expect(broken).toBe(2);
      } finally {
        internals.buildWithHistoryCache = original;
      }
    });

    it('classifies a crossed fillet as STEP export does: Draw never weighs a blend the checked replay rejects (#2463)', async () => {
      answers.clear();
      // A fillet on the plate's S-curve, `r` in each row: Small's 0.1 builds,
      // Large's 0.5 crosses the fused hub, which the checked blend path
      // STEP export replays refuses.
      const { document: plate, bodyId } = plateDocument();
      const base = await adapter.syncDocument(plate);
      const sCurve = base.bodyRepresentations[bodyId]!.topology!.edges.filter(
        (edge) =>
          onPlateTop(edge) &&
          edge.curve?.type === 'CIRCLE' &&
          Math.abs((edge.curve.circle?.radius ?? 0) - ARC_RADIUS) < 1e-6
      );
      expect(sCurve).toHaveLength(2);
      let document = setParameter(plate, { name: 'r', expression: '0.1' });
      const filleted = filletEdges(document, {
        name: 'S-curve fillet',
        targetBodyId: bodyId,
        edgeHashes: sCurve.map((edge) => edge.hash),
        size: 'r'
      });
      document = createConfigurations(filleted.document, {
        rowId: 'row_small',
        name: 'Small'
      });
      const column = {
        kind: 'parameter' as const,
        parameterId: listParameters(document).find((p) => p.name === 'r')!
          .parameterId
      };
      document = addConfigurationColumn(document, { column });
      document = addConfigurationRow(document, {
        rowId: 'row_large',
        name: 'Large'
      });
      document = setConfigurationCell(document, {
        rowId: 'row_large',
        column,
        value: '0.5'
      });
      const body = filleted.bodyId;
      // Export's status of the row: the checked replay's.
      const plan = await adapter.planExactExport(
        document,
        { rowId: 'row_large' },
        { failures: exportFailureReader }
      );
      // Export's words for its row build: a row that cannot be built is
      // refused as such; a feature that failed in it withholds its body
      // (a stand-in); otherwise it writes the row.
      const exported = /cannot be built/.test(plan.refusal ?? '')
        ? 'failed'
        : plan.refusal !== null || plan.failures?.note
          ? 'stand-in'
          : 'built';
      expect(plan.refusal ?? '').toContain(
        '“S-curve fillet” failed to rebuild'
      );
      // The row's one build for Draw takes the checked blend path, as the
      // export's does: the display-only switch a live drag uses, which skips
      // the crossed-loop and volume checks, is never turned on for it.
      const blends = RemusKernel.prototype as unknown as {
        setDisplayOnlyBlends: (enabled: boolean) => void;
      };
      const original = blends.setDisplayOnlyBlends;
      const switched: boolean[] = [];
      blends.setDisplayOnlyBlends = function (this: unknown, enabled: boolean) {
        switched.push(enabled);
        return original.call(this, enabled);
      };
      let drawn: DrawingRowBuild;
      try {
        drawn = await drawRow(document, 'row_large', [body]);
      } finally {
        blends.setDisplayOnlyBlends = original;
      }
      expect(switched).not.toContain(true);
      expect(drawn.kind).toBe(exported);
      // Not a sound row for either: the blend is refused, not weighed as
      // a valid solid.
      expect(drawn.kind).not.toBe('built');
      if (drawn.kind === 'stand-in')
        expect(drawn.built.failedFeatures).toContain('S-curve fillet');
      // Small builds for both.
      const small = await drawRow(document, 'row_small', [body]);
      expect(small.kind).toBe('built');
    });

    it('leaves the live model and its export as they were after a draw-row request with a cut (#2463)', async () => {
      const { document, boss, copy } = fixture();
      const stamp = { timestamp: '2026-12-01T00:00:00', fileName: 'live' };
      const before = await adapter.exportExact(
        'step',
        document,
        { rowId: null },
        stamp
      );
      const live = await adapter.syncDocument(document);
      const answer = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss, copy],
        sections: [
          {
            key: 'boss-x',
            plane: { normal: { x: 1, y: 0, z: 0 }, depth: 30 },
            bodyIds: [boss]
          }
        ]
      });
      expect(answer.kind).toBe('built');
      // The live model builds as before, and exports the same bytes.
      const again = await adapter.syncDocument(document);
      for (const id of [boss, copy])
        expect(again.bodyRepresentations[id]!.bbox).toEqual(
          live.bodyRepresentations[id]!.bbox
        );
      const after = await adapter.exportExact(
        'step',
        document,
        { rowId: null },
        stamp
      );
      expect(after.report.text).toBe(before.report.text);
    });

    it('tells a row’s section that misses its bodies from one that fails (#2900)', async () => {
      const { document, boss } = fixture();
      const answer = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: [
          {
            key: 'past',
            plane: { normal: { x: 1, y: 0, z: 0 }, depth: 10_000 },
            bodyIds: [boss]
          },
          {
            key: 'unbuilt',
            plane: { normal: { x: 1, y: 0, z: 0 }, depth: 30 },
            bodyIds: ['body_missing' as BodyId]
          }
        ]
      });
      expect(answer.kind).toBe('built');
      if (answer.kind === 'failed') return;
      expect(answer.sections.past).toEqual({
        refusal: 'The section line does not cut any body in this view.',
        missed: true
      });
      expect(answer.sections.unbuilt).toEqual({
        refusal: expect.stringMatching(/no exact geometry/) as unknown,
        missing: {
          body_missing: expect.stringMatching(/no exact geometry/) as unknown
        }
      });
      // A plane through the boss's middle cuts it, and says so (review).
      const { min, max } = answer.geometry.bodyRepresentations[boss]!.bbox;
      const through = await adapter.drawConfigurationRow(
        document,
        'row_pitch',
        {
          bodyIds: [boss],
          sections: [
            {
              key: 'through',
              plane: {
                normal: { x: 1, y: 0, z: 0 },
                depth: (min.x + max.x) / 2
              },
              bodyIds: [boss]
            }
          ]
        }
      );
      if (through.kind === 'failed') throw new Error(through.reason);
      const cut = through.sections.through!;
      expect('bodies' in cut && cut.bodies[boss]!.crossed).toBe(true);
      // An inclined plane across the corner of the round boss's bounding
      // box, clear of the boss itself and before it: the kernel cuts it
      // exactly, but takes no material, and the row never says crossed
      // (re-check).
      const radius = (max.x - min.x) / 2;
      expect(max.y - min.y).toBeCloseTo(2 * radius, 6);
      const centre = (min.x + max.x + min.y + max.y) / 2 / Math.SQRT2;
      const corner = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: [
          {
            key: 'corner',
            plane: {
              normal: { x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 },
              depth: centre - 1.2 * radius
            },
            bodyIds: [boss]
          }
        ]
      });
      if (corner.kind === 'failed') throw new Error(corner.reason);
      const clear = corner.sections.corner!;
      expect('bodies' in clear).toBe(true);
      if (!('bodies' in clear)) return;
      // Cut exactly, and kept whole: never a cut made only from its mesh.
      expect(clear.bodies[boss]!.approximate).toBeUndefined();
      expect(clear.bodies[boss]!.indices.length).toBeGreaterThan(0);
      expect(clear.bodies[boss]!.crossed).toBeUndefined();
    });

    it('cuts the bodies a row builds and names the one it does not, not refusing the plane (#2554)', async () => {
      const { document, boss } = fixture();
      const probe = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: []
      });
      if (probe.kind === 'failed') throw new Error(probe.reason);
      const { min, max } = probe.geometry.bodyRepresentations[boss]!.bbox;
      const plane = {
        normal: { x: 1, y: 0, z: 0 },
        depth: (min.x + max.x) / 2
      };
      const answer = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: [
          {
            key: 'shared',
            plane,
            bodyIds: [boss, 'body_missing' as BodyId]
          }
        ]
      });
      if (answer.kind === 'failed') throw new Error(answer.reason);
      const cut = answer.sections.shared!;
      expect('bodies' in cut).toBe(true);
      if (!('bodies' in cut)) return;
      // The boss is cut as it would be alone; the body the row has no
      // geometry for is named, and left out.
      expect(cut.bodies[boss]!.crossed).toBe(true);
      expect(cut.bodies[boss]!.indices.length).toBeGreaterThan(0);
      expect(Object.keys(cut.bodies)).toEqual([boss]);
      expect(cut.missing).toEqual({
        body_missing: expect.stringMatching(/no exact geometry/) as unknown
      });
    });

    it('gives back what a refused cut took of the reply’s allowance, so a later cut still fits (#2554)', async () => {
      const { document, boss } = fixture();
      const probe = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: []
      });
      if (probe.kind === 'failed') throw new Error(probe.reason);
      const { min, max } = probe.geometry.bodyRepresentations[boss]!.bbox;
      const answer = await adapter.drawConfigurationRow(document, 'row_pitch', {
        bodyIds: [boss],
        sections: [
          {
            key: 'over',
            plane: { normal: { x: 1, y: 0, z: 0 }, depth: OVER_BUDGET_DEPTH },
            bodyIds: [boss]
          },
          {
            key: 'small',
            plane: { normal: { x: 1, y: 0, z: 0 }, depth: (min.x + max.x) / 2 },
            bodyIds: [boss]
          }
        ]
      });
      if (answer.kind === 'failed') throw new Error(answer.reason);
      expect(answer.sections.over).toEqual({
        refusal: 'The cut exceeds the drawing memory budget.'
      });
      const small = answer.sections.small!;
      expect('bodies' in small && small.bodies[boss]!.crossed).toBe(true);
    });
  }
);
