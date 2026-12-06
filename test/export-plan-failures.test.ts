import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createConfigurations,
  createProjectDocument,
  deleteFeature,
  documentForConfiguration,
  extrudeSketch,
  filletEdges,
  findSketch,
  importMeshBody,
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactExportPlanOptions,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type ProjectDocument,
  type SketchPlaneRef
} from '@openzcad/shared';
import {
  exportFailureReader,
  rowExportScope
} from '../apps/web/src/lib/rowExportScope';
import { exportRowDraw } from '../apps/web/src/lib/modelExportScope';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { rowExportScopeModel } from './support/row-export-scope-fixture';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';

/**
 * #2254, #2255 through the kernel's export plan (#2456). The plan reads the
 * failures of the build it writes from (`ExactExportPlanOptions.failures`,
 * the reader the worker hands it), so what a control reads, what the file
 * holds and what the export says of it are one answer, for the model, for
 * another configuration row, and for a part pinned to a row. The cut
 * layout is scoped by the same plan.
 */
const reading: ExactExportPlanOptions = { failures: exportFailureReader };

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

async function stepSolids(step: string) {
  const io = await loadRemusTranslators();
  return kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
    .length;
}

const POCKET_NOTE =
  'Pocket Body not exported: “Pocket” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.';
const PAD_NOTE =
  'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.';

describe('an export plan that reads its build’s failures', () => {
  it('plans and writes a row whose cut and whose new body both fail as one answer', async () => {
    const { document, base, pocket, pad } = rowExportScopeModel();
    // The active row is sound: three bodies, nothing owed.
    const sound = await adapter.planExactExport(
      document,
      { rowId: null, bodyIds: [base, pocket, pad] },
      reading
    );
    expect(sound.bodyIds).toEqual([base, pocket, pad]);
    expect(sound.failures).toEqual({ heldOut: 0, stale: 0, note: null });

    const plan = await adapter.planExactExport(
      document,
      { rowId: 'broken' },
      reading
    );
    // The uncut Stock standing under the Pocket's id is left out, and the
    // Pad nothing built is named with it.
    expect(plan.refusal).toBeNull();
    expect(plan.bodyIds).toEqual([base]);
    expect(plan.failures).toEqual({
      heldOut: 2,
      stale: 0,
      note: `${POCKET_NOTE} ${PAD_NOTE}`
    });
    for (const format of ['step', 'iges'] as const) {
      const written = await adapter.exportExact(
        format,
        document,
        { rowId: 'broken' },
        reading
      );
      expect(written.plan).toEqual(plan);
      expect(written.report.bodyCount).toBe(1);
      if (written.format === 'step')
        expect(await stepSolids(written.report.text)).toBe(1);
    }
  }, 120_000);

  it('reads the scope the model was asked for, and refuses when a failure leaves nothing', async () => {
    const { document, base, pocket, pad } = rowExportScopeModel();
    // The same failures with the row active: the scope names the bodies
    // the user asked for, and the plan decides which of them are written.
    const broken = documentForConfiguration(document, 'broken');
    const all = await adapter.planExactExport(
      broken,
      { rowId: null, bodyIds: [base, pocket, pad] },
      reading
    );
    expect(all.bodyIds).toEqual([base]);
    expect(all.failures).toEqual({
      heldOut: 2,
      stale: 0,
      note: `${POCKET_NOTE} ${PAD_NOTE}`
    });
    // A selection of the sound body owes nothing for the others.
    const selected = await adapter.planExactExport(
      broken,
      { rowId: null, bodyIds: [base] },
      reading
    );
    expect(selected.bodyIds).toEqual([base]);
    expect(selected.failures).toEqual({ heldOut: 0, stale: 0, note: null });
    // Nothing left to write: the reason is the failures, and the exporter
    // throws that same reason.
    const none = await adapter.planExactExport(
      broken,
      { rowId: null, bodyIds: [pocket, pad] },
      reading
    );
    expect(none.bodyIds).toEqual([]);
    expect(none.refusal).toBe(`${POCKET_NOTE} ${PAD_NOTE}`);
    await expect(
      adapter.exportExact(
        'step',
        broken,
        { rowId: null, bodyIds: [pocket, pad] },
        reading
      )
    ).rejects.toThrow(`${POCKET_NOTE} ${PAD_NOTE}`);
  }, 120_000);

  it('carries a failed pocket across a suppressed fillet that hands its stand-in on (P2)', async () => {
    const { document, base, pocket, pad } = rowExportScopeModel();
    const built = await adapter.syncDocument(document);
    const edge = built.bodyRepresentations[pocket]!.topology!.edges[0]!;
    const rounded = filletEdges(document, {
      name: 'Round',
      targetBodyId: pocket,
      edgeHashes: [edge.hash],
      edgeReferences: [edge.reference!],
      size: 0.5
    });
    const suppressed = structuredClone(rounded.document);
    const round = Object.values(suppressed.nodes).find(
      (node) => node.kind === 'feature' && node.name === 'Round'
    )!;
    round.metadata = {
      ...round.metadata,
      [FEATURE_SUPPRESSED_METADATA_KEY]: true
    };
    // In Broken the Pocket fails and leaves the uncut Stock standing; the
    // suppressed Round hands that stand-in on under its own id, which is
    // the body on screen and in the kernel's list.
    const row = documentForConfiguration(suppressed, 'broken');
    const report = await adapter.documentExportBuild(row);
    expect(report.bodies.map((body) => body.bodyId)).toEqual([
      base,
      rounded.bodyId
    ]);
    const plan = await adapter.planExactExport(
      suppressed,
      { rowId: 'broken' },
      reading
    );
    expect(plan.bodyIds).toEqual([base]);
    expect(plan.failures?.heldOut).toBe(2);
    expect(plan.failures?.note).toContain('“Pocket” failed to rebuild');
    expect(plan.failures?.note).toContain(PAD_NOTE);
    const written = await adapter.exportExact(
      'step',
      suppressed,
      { rowId: 'broken' },
      reading
    );
    expect(written.report.bodyCount).toBe(1);
    expect(pad).toBeDefined();
  }, 120_000);

  it('names a part its own pinned row failed to build, from that row’s build (P2)', async () => {
    const { document: model, base, pocket, pad } = rowExportScopeModel();
    // The Pad's part shows Broken, where the Pad builds nothing. The app
    // may not have built that row when the export starts: the plan builds
    // it, and says what it found.
    let document = addAssemblyComponents(model, {
      components: [
        { componentId: 'c_pad', name: 'Pad part', bodyId: pad, grounded: true }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_pad',
      configurationId: 'broken'
    });
    const target = { rowId: null, bodyIds: [base, pocket, pad] };
    const plan = await adapter.planExactExport(document, target, reading);
    expect(plan.refusal).toBeNull();
    expect(plan.bodyIds).toEqual([base, pocket]);
    expect(plan.failures).toEqual({
      heldOut: 1,
      stale: 0,
      note: 'Pad part not exported: “Pad” in Broken failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in that configuration to export it.'
    });
    const written = await adapter.exportExact(
      'step',
      document,
      target,
      reading
    );
    expect(written.plan).toEqual(plan);
    expect(await stepSolids(written.report.text)).toBe(2);
  }, 120_000);
});

/** Rows Sound (active) and Broken, which sets `parameter` to `value`. */
function soundAndBroken(
  document: ProjectDocument,
  parameter: string,
  value: string
) {
  const parameterId = listParameters(document).find(
    (entry) => entry.name === parameter
  )!.parameterId;
  let next = createConfigurations(document, { rowId: 'sound', name: 'Sound' });
  next = addConfigurationColumn(next, {
    column: { kind: 'parameter', parameterId }
  });
  next = addConfigurationRow(next, { rowId: 'broken', name: 'Broken' });
  return setConfigurationCell(next, {
    rowId: 'broken',
    column: { kind: 'parameter', parameterId },
    value
  });
}

describe('a solid built from a projection of a failed step’s stand-in (P2)', () => {
  it('is left out and named in STEP, IGES, the cut layout and the row mesh', async () => {
    // A Block scaled in place by `s` (1 in Sound, 0 in Broken, where the
    // Scale fails and the unscaled Block stands), and a Plate extruded from
    // the Block's top edges projected into a sketch on a fixed plane. In
    // Broken every projection still resolves, on the Block the Scale never
    // touched, so the Plate builds without a failure of its own.
    const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };
    const basis = frameForPlaneRef(plane, (value) => Number(value));
    let document = createProjectDocument(
      'Projected stand-in',
      toUserId('user_plan_projected')
    );
    document = setParameter(document, { name: 's', expression: '1' });
    document = addPrimitiveFeature(document, {
      name: 'Base',
      bodyName: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 6, height: 6, depth: 6 }
    });
    const base = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Base placement',
      targetBodyId: base,
      translation: { x: 0, y: 0, z: 40 }
    }).document;
    document = addPrimitiveFeature(document, {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    });
    const block = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Scale',
      targetBodyId: block,
      translation: { x: 0, y: 0, z: 0 },
      scale: 's'
    }).document;
    const derived = await adapter.syncDocument(document);
    const top = (
      derived.bodyRepresentations[block]?.topology?.edges ?? []
    ).filter((edge) => {
      const n = edge.points.length;
      return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - 5) < 1e-9;
    });
    expect(top).toHaveLength(4);
    const sketched = addSketchFeature(document, {
      name: 'Outline',
      planeRef: plane,
      objects: top.map((edge) => {
        const outcome = projectEdgeToSketch(
          projectableCurveFromTopology(edge),
          basis
        );
        if (outcome.status !== 'projected') throw new Error(outcome.reason);
        return {
          ...outcome.data,
          projection: {
            mode: 'linked' as const,
            source: { bodyId: block, edgeReference: edge.reference! }
          }
        };
      })
    });
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const plate = extrudeSketch(sketched.document, {
      name: 'Plate',
      bodyName: 'Plate',
      sketchId: sketched.sketchId,
      distance: 3,
      profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
    });
    document = soundAndBroken(plate.document, 's', '0');

    // Sound: three bodies and nothing owed.
    const sound = await adapter.planExactExport(
      document,
      { rowId: null },
      reading
    );
    expect(sound.bodyIds).toEqual([base, block, plate.bodyId]);
    expect(sound.failures).toEqual({ heldOut: 0, stale: 0, note: null });

    // Broken: the Scale alone fails, every projection resolves, and the
    // kernel lists the Plate as a result like any other.
    const row = documentForConfiguration(document, 'broken');
    const report = await adapter.documentExportBuild(row);
    expect(
      report.featureWarnings
        .filter(
          (warning) =>
            warning.kind === 'build-failed' || warning.kind === 'refusal'
        )
        .map((warning) => warning.featureName)
    ).toEqual(['Scale']);
    expect(
      Object.values(report.sketchProjections).filter(
        (state) => state.status === 'broken'
      )
    ).toEqual([]);
    expect(report.bodies.map((body) => body.bodyId)).toEqual([
      base,
      block,
      plate.bodyId
    ]);

    const note =
      '2 bodies (Block, Plate) not exported: “Scale” failed to rebuild, so they do not match the design. Fix or suppress the failed feature in History to export them.';
    const plan = await adapter.planExactExport(
      document,
      { rowId: 'broken' },
      reading
    );
    expect(plan.refusal).toBeNull();
    expect(plan.bodyIds).toEqual([base]);
    expect(plan.failures).toEqual({ heldOut: 2, stale: 0, note });
    for (const format of ['step', 'iges'] as const) {
      const written = await adapter.exportExact(
        format,
        document,
        { rowId: 'broken' },
        reading
      );
      expect(written.plan).toEqual(plan);
      expect(written.report.bodyCount).toBe(1);
      if (written.format === 'step')
        expect(await stepSolids(written.report.text)).toBe(1);
    }
    const layout = await adapter.exportCncLayout(
      document,
      { rowId: 'broken' },
      reading
    );
    expect(layout.placements.map((entry) => entry.bodyId)).toEqual([base]);
    expect(layout.failures).toEqual({ heldOut: 2, stale: 0, note });
    // The row's mesh file reads the same build with the same reader.
    const scope = rowExportScope(row, report);
    expect(scope.excludedBodyIds).toEqual([block, plate.bodyId]);
    expect(scope).toMatchObject({ written: 1, heldOut: 2, stale: 0, note });
  }, 120_000);

  it('holds out an Extrude saved without a profile only when its first object follows the stand-in (#2445)', async () => {
    // A cylinder Block scaled in place by `s` (0 in Broken, where the Scale
    // fails and the unscaled Block stands), and a Plate saved with no
    // `profile` or `profiles`, which the kernel builds from its sketch's
    // first object, whatever the other objects are.
    const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };
    const basis = frameForPlaneRef(plane, (value) => Number(value));
    let document = createProjectDocument(
      'Default profile',
      toUserId('user_plan_default_profile')
    );
    document = setParameter(document, { name: 's', expression: '1' });
    // A sound Base, so a row with the Plate held out still has a file.
    document = addPrimitiveFeature(document, {
      name: 'Base',
      bodyName: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
    const base = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'cylinder',
      dimensions: { radius: 3, height: 5 }
    });
    const block = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Scale',
      targetBodyId: block,
      translation: { x: 0, y: 0, z: 0 },
      scale: 's'
    }).document;
    const derived = await adapter.syncDocument(document);
    const rim = (derived.bodyRepresentations[block]?.topology?.edges ?? [])
      .filter((edge) => {
        const n = edge.points.length;
        return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - 5) < 1e-9;
      })
      .map((edge) => ({
        edge,
        outcome: projectEdgeToSketch(projectableCurveFromTopology(edge), basis)
      }))
      .find(
        ({ outcome }) =>
          outcome.status === 'projected' && outcome.data.objectKind === 'circle'
      );
    const projected = rim?.outcome;
    if (!rim || projected?.status !== 'projected')
      throw new Error('The Block has no projectable rim.');
    const circle = (construction: boolean) => ({
      ...projected.data,
      construction,
      projection: {
        mode: 'linked' as const,
        source: { bodyId: block, edgeReference: rim.edge.reference! }
      }
    });
    const rectangle = {
      objectKind: 'rectangle' as const,
      width: 4,
      height: 4,
      centerX: 40,
      centerY: 40
    };
    const planned = async (objects: object[]) => {
      const sketched = addSketchFeature(document, {
        name: 'Outline',
        planeRef: plane,
        objects: objects as never
      });
      const plate = extrudeSketch(sketched.document, {
        name: 'Plate',
        bodyName: 'Plate',
        sketchId: sketched.sketchId,
        distance: 3
      });
      const rows = soundAndBroken(plate.document, 's', '0');
      const sound = await adapter.planExactExport(
        rows,
        { rowId: null },
        reading
      );
      expect(sound.bodyIds).toEqual([base, block, plate.bodyId]);
      const broken = await adapter.planExactExport(
        rows,
        { rowId: 'broken' },
        reading
      );
      return { plate: plate.bodyId, broken };
    };
    // (a) The rectangle is first: the Plate is drawn on its own and is
    // written, beside the linked circle it does not read.
    const independent = await planned([rectangle, circle(false)]);
    expect(independent.broken.bodyIds).toEqual([base, independent.plate]);
    expect(independent.broken.failures).toMatchObject({ heldOut: 1 });
    // (b) The linked circle is first: the kernel extrudes it, construction
    // or not, so the Plate follows the stand-in and is held out and named.
    const following = await planned([circle(true), rectangle]);
    expect(following.broken.bodyIds).toEqual([base]);
    expect(following.broken.failures?.heldOut).toBe(2);
    expect(following.broken.failures?.note).toContain('(Block, Plate)');
  }, 120_000);
});

describe('a row of a mesh reference and a body a failed feature left out (P3)', () => {
  it('says the failure with the mesh reference in STEP, IGES and the cut layout', async () => {
    let document = createProjectDocument(
      'Scan and pad',
      toUserId('user_plan_scan')
    );
    document = setParameter(document, { name: 'h', expression: '3' });
    const scan = importMeshBody(document, {
      name: 'Scan',
      artifactId: 'artifact_scan',
      sourceName: 'Scan.stl',
      ...coincidentBoxSoup()
    });
    const outline = addSketchFeature(scan.document, {
      name: 'Pad outline',
      planeRef: { type: 'canonical', plane: 'XY', offset: 20 },
      objects: [
        { objectKind: 'rectangle', width: 4, height: 4, centerX: 0, centerY: 0 }
      ]
    });
    const pad = extrudeSketch(outline.document, {
      name: 'Pad',
      sketchId: outline.sketchId,
      distance: 'h',
      profiles: [
        {
          all: true,
          sourceEntityIds: [
            ...findSketch(outline.document, outline.sketchId)!.objectIds
          ]
        }
      ]
    });
    document = soundAndBroken(pad.document, 'h', '0');

    // Sound: the Pad is written and the Scan left out by name.
    const sound = await adapter.planExactExport(
      document,
      { rowId: null },
      reading
    );
    expect(sound.bodyIds).toEqual([pad.bodyId]);
    expect(sound.meshReferences).toEqual(['Scan']);

    // Broken: nothing exact is left. The mesh reference is one reason and
    // the failed Pad the other; a refusal naming the Scan alone sent the
    // user to the mesh export for a body that export does not hold either.
    const MESH_ONLY =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    const plan = await adapter.planExactExport(
      document,
      { rowId: 'broken' },
      reading
    );
    expect(plan.bodyIds).toEqual([]);
    expect(plan.refusal).toBe(`${MESH_ONLY} ${PAD_NOTE}`);
    for (const format of ['step', 'iges'] as const)
      await expect(
        adapter.exportExact(format, document, { rowId: 'broken' }, reading)
      ).rejects.toThrow(`${MESH_ONLY} ${PAD_NOTE}`);
    await expect(
      adapter.exportCncLayout(document, { rowId: 'broken' }, reading)
    ).rejects.toThrow(
      `Nothing to lay out: Scan is a mesh reference with no exact faces. ${PAD_NOTE}`
    );
    // Without a reader no failure is read, and the refusals are as before.
    const unread = await adapter.planExactExport(document, { rowId: 'broken' });
    expect(unread.refusal).not.toContain('Pad');
  }, 120_000);
});

/** A box sized by `width`, 20 in Narrow (active) and 40 in Wide. */
function narrowAndWide() {
  let document = createProjectDocument('Pinned', toUserId('user_plan_cnc'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = addPrimitiveFeature(document, {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  const [box] = document.bodyOrder as [BodyId];
  const width = listParameters(document)[0]!.parameterId;
  document = createConfigurations(document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: width }
  });
  document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
  document = setConfigurationCell(document, {
    rowId: 'wide',
    column: { kind: 'parameter', parameterId: width },
    value: '40'
  });
  return { document, box };
}

describe('the cut layout, scoped as STEP is', () => {
  it('lays out a part pinned to another row as that row builds it, never the active row’s (P2, #2464)', async () => {
    const { document: model, box } = narrowAndWide();
    // Unpinned, the layout is the active row's box.
    const narrow = await adapter.exportCncLayoutDxf(model, [box]);
    expect(narrow.placements).toHaveLength(1);
    const narrowWidth = Math.max(
      narrow.placements[0]!.width,
      narrow.placements[0]!.height
    );
    expect(narrowWidth).toBeCloseTo(20, 6);

    let document = addAssemblyComponents(model, {
      components: [
        { componentId: 'c_box', name: 'Box', bodyId: box, grounded: true }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_box',
      configurationId: 'wide'
    });
    // Assemble shows the 40 mm box: the layout of the part is Wide's 40 mm
    // box, as its own row builds it, never the active row's 20 mm one.
    const widthOf = (layout: {
      placements: readonly { width: number; height: number }[];
    }) => Math.max(layout.placements[0]!.width, layout.placements[0]!.height);
    const pinnedLayout = await adapter.exportCncLayoutDxf(document, [box]);
    expect(pinnedLayout.placements).toHaveLength(1);
    expect(widthOf(pinnedLayout)).toBeCloseTo(40, 6);
    const planned = await adapter.exportCncLayout(document, {
      rowId: null,
      bodyIds: [box]
    });
    expect(widthOf(planned)).toBeCloseTo(40, 6);
    // The row named outright is laid out as that row.
    const wide = await adapter.exportCncLayout(document, { rowId: 'wide' });
    expect(wide.rowName).toBe('Wide');
    expect(
      Math.max(wide.placements[0]!.width, wide.placements[0]!.height)
    ).toBeCloseTo(40, 6);
  }, 120_000);

  it('lays a row out without the bodies its failures hold back, and returns what it owes', async () => {
    const { document, base } = rowExportScopeModel();
    const layout = await adapter.exportCncLayout(
      document,
      { rowId: 'broken' },
      reading
    );
    expect(layout.placements.map((entry) => entry.bodyId)).toEqual([base]);
    expect(layout.failures).toEqual({
      heldOut: 2,
      stale: 0,
      note: `${POCKET_NOTE} ${PAD_NOTE}`
    });
    // Without a reader the stand-in is laid out, as before.
    const unread = await adapter.exportCncLayout(document, { rowId: 'broken' });
    expect(unread.placements).toHaveLength(2);
    expect(unread.failures).toBeUndefined();
  }, 120_000);

  it('says a stale body it cannot lay flat is left out, never also exported (P3)', async () => {
    const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };
    const basis = frameForPlaneRef(plane, (value) => Number(value));
    let document = addPrimitiveFeature(
      createProjectDocument('Stale layout', toUserId('user_plan_stale')),
      {
        name: 'Stock',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      }
    );
    const stock = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    });
    const block = document.bodyOrder.at(-1)!;
    const derived = await adapter.syncDocument(document);
    const top = (
      derived.bodyRepresentations[block]?.topology?.edges ?? []
    ).filter((edge) => {
      const n = edge.points.length;
      return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - 5) < 1e-9;
    });
    expect(top).toHaveLength(4);
    const sketched = addSketchFeature(document, {
      name: 'Outline',
      planeRef: plane,
      objects: top.map((edge) => {
        const outcome = projectEdgeToSketch(
          projectableCurveFromTopology(edge),
          basis
        );
        if (outcome.status !== 'projected') throw new Error(outcome.reason);
        return {
          ...outcome.data,
          projection: {
            mode: 'linked' as const,
            source: { bodyId: block, edgeReference: edge.reference! }
          }
        };
      })
    });
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const plate = extrudeSketch(sketched.document, {
      name: 'Plate',
      sketchId: sketched.sketchId,
      distance: 3,
      profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
    });
    // The Plate is swallowed whole by a ball: the result has no flat face
    // and is built from the Plate, so from the Outline.
    const balled = addPrimitiveFeature(plate.document, {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 40 }
    });
    const ball = balled.bodyOrder.at(-1)!;
    const fused = booleanBodies(balled, {
      name: 'Knob',
      operation: 'union',
      targetBodyIds: [plate.bodyId, ball]
    });
    const blockFeature = listFeaturesInOrder(fused.document).find(
      (feature) => feature.name === 'Block'
    )!;
    const stale: ProjectDocument = deleteFeature(fused.document, {
      featureId: blockFeature.featureId
    });
    const target = { rowId: null, bodyIds: [stock, fused.bodyId] };
    // STEP writes the knob, and says it is built from retained geometry.
    const plan = await adapter.planExactExport(stale, target, reading);
    expect(plan.bodyIds).toEqual([stock, fused.bodyId]);
    expect(plan.failures?.stale).toBe(1);
    expect(plan.failures?.note).toContain(
      'exported from the last valid geometry of “Outline”'
    );
    // The layout cannot lay it flat. It is named once, as left out.
    const layout = await adapter.exportCncLayout(stale, target, reading);
    expect(layout.placements.map((entry) => entry.bodyId)).toEqual([stock]);
    expect(layout.warnings).toHaveLength(1);
    expect(layout.warnings[0]).toContain('has no flat face to lay it on');
    expect(layout.failures).toEqual({ heldOut: 0, stale: 0, note: null });
  }, 120_000);
});

describe('a pinned or named row whose feature fails (#2463)', () => {
  /**
   * The filed case: a Cylinder of radius `r` (5 in Narrow, the active row,
   * 0 in Wide, where the Cylinder fails with “The radius must be greater
   * than zero”) beside an independent Plate, and a part for the Cylinder
   * pinned to Wide.
   */
  function cylinderBesidePlate() {
    let model = createProjectDocument(
      'Cylinder beside plate',
      toUserId('user_plan_2463')
    );
    model = setParameter(model, { name: 'r', expression: '5' });
    model = addPrimitiveFeature(model, {
      name: 'Cylinder',
      bodyName: 'Cylinder',
      primitiveKind: 'cylinder',
      dimensions: { radius: 'r', height: 10 }
    });
    const cylinder = model.bodyOrder.at(-1)!;
    model = addPrimitiveFeature(model, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 40, depth: 2 }
    });
    const plate = model.bodyOrder.at(-1)!;
    model = transformBody(model, {
      name: 'Plate placement',
      targetBodyId: plate,
      translation: { x: 0, y: 0, z: 30 }
    }).document;
    const parameterId = listParameters(model).find(
      (entry) => entry.name === 'r'
    )!.parameterId;
    model = createConfigurations(model, { rowId: 'narrow', name: 'Narrow' });
    model = addConfigurationColumn(model, {
      column: { kind: 'parameter', parameterId }
    });
    model = addConfigurationRow(model, { rowId: 'wide', name: 'Wide' });
    model = setConfigurationCell(model, {
      rowId: 'wide',
      column: { kind: 'parameter', parameterId },
      value: '0'
    });
    let pinned = addAssemblyComponents(model, {
      components: [
        {
          componentId: 'c_cylinder',
          name: 'Cylinder part',
          bodyId: cylinder,
          grounded: true
        }
      ]
    });
    pinned = updateAssemblyComponent(pinned, {
      componentId: 'c_cylinder',
      configurationId: 'wide'
    });
    return { model, pinned, cylinder, plate };
  }

  /**
   * Writes `target` as STEP and IGES, reads each file back, and returns the
   * bounds ([minX, minY, minZ, maxX, maxY, maxZ]) of every solid in it.
   */
  async function writeBoth(
    document: ProjectDocument,
    target: Parameters<ExactKernelAdapter['exportExact']>[2],
    plan: Awaited<ReturnType<ExactKernelAdapter['planExactExport']>>
  ) {
    const io = await loadRemusTranslators();
    const files: Record<'step' | 'iges', number[][]> = { step: [], iges: [] };
    for (const format of ['step', 'iges'] as const) {
      const written = await adapter.exportExact(
        format,
        document,
        target,
        reading
      );
      expect(written.plan).toEqual(plan);
      expect(written.report.bodyCount).toBe(1);
      const bytes = new TextEncoder().encode(written.report.text);
      files[format] = [
        ...kernel.deserializeSolids(
          format === 'step' ? io.importStep(bytes) : io.importIgesBrep(bytes)
        )
      ].map((solid) => Array.from(kernel.boundingBox(solid)));
    }
    return files;
  }

  /** Each file holds the Plate alone: 40 mm across, 2 mm thick, at z 30. */
  function expectPlateAlone(files: Record<'step' | 'iges', number[][]>) {
    for (const solids of Object.values(files)) {
      expect(solids).toHaveLength(1);
      const [minX, minY, minZ, maxX, maxY, maxZ] = solids[0]!;
      expect(maxX! - minX!).toBeCloseTo(40, 3);
      expect(maxY! - minY!).toBeCloseTo(40, 3);
      expect(maxZ! - minZ!).toBeCloseTo(2, 3);
      expect(minZ!).toBeGreaterThanOrEqual(29);
    }
  }

  it('writes the Plate and names the Cylinder its pinned row failed to build', async () => {
    const { pinned, cylinder, plate } = cylinderBesidePlate();
    const note =
      'Cylinder part not exported: “Cylinder” in Wide failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in that configuration to export it.';
    // The active row's export, of both bodies or of the whole model.
    for (const target of [
      { rowId: null, bodyIds: [cylinder, plate] },
      { rowId: null }
    ]) {
      const plan = await adapter.planExactExport(pinned, target, reading);
      expect(plan.refusal).toBeNull();
      expect(plan.bodyIds).toEqual([plate]);
      expect(plan.failures).toEqual({ heldOut: 1, stale: 0, note });
      expectPlateAlone(await writeBoth(pinned, target, plan));
    }
    // The Cylinder alone: nothing to write, and the export says why.
    const alone = { rowId: null, bodyIds: [cylinder] };
    const none = await adapter.planExactExport(pinned, alone, reading);
    expect(none.bodyIds).toEqual([]);
    expect(none.refusal).toBe(note);
    await expect(
      adapter.exportExact('step', pinned, alone, reading)
    ).rejects.toThrow(note);

    // File › Export's scope, as App builds it: the part's own Wide build
    // records the failure, so the mesh formats hold the Cylinder out as a
    // failed body (named), never as one its row hides.
    const synced: ProjectDocument = {
      ...pinned,
      derived: await adapter.syncDocument(pinned)
    };
    const wideRow = documentForConfiguration(synced, 'wide');
    const wideBuilt: ProjectDocument = {
      ...wideRow,
      derived: await adapter.syncDocument(wideRow)
    };
    const draw = exportRowDraw(synced, (rowId) =>
      rowId === 'wide' ? wideBuilt : undefined
    );
    const failed = draw.failed.get(cylinder);
    expect(failed).toMatchObject({
      componentName: 'Cylinder part',
      rowName: 'Wide'
    });
    expect(failed?.rowFailure?.featureName).toBe('Cylinder');
  }, 120_000);

  it('writes the Plate and names the Cylinder in an export of the Wide row', async () => {
    const { model, pinned, plate } = cylinderBesidePlate();
    const note =
      'Cylinder not exported: “Cylinder” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.';
    for (const document of [model, pinned]) {
      const plan = await adapter.planExactExport(
        document,
        { rowId: 'wide' },
        reading
      );
      expect(plan.refusal).toBeNull();
      expect(plan.rowName).toBe('Wide');
      expect(plan.bodyIds).toEqual([plate]);
      expect(plan.failures).toEqual({ heldOut: 1, stale: 0, note });
      expectPlateAlone(await writeBoth(document, { rowId: 'wide' }, plan));
    }
    // The row's mesh file reads the same build and says the same.
    const row = documentForConfiguration(model, 'wide');
    const report = await adapter.documentExportBuild(row);
    expect(
      report.featureWarnings
        .filter((warning) => warning.kind === 'build-failed')
        .map((warning) => warning.message)
    ).toEqual([expect.stringContaining('radius must be greater than zero')]);
    expect(rowExportScope(row, report)).toMatchObject({
      written: 1,
      heldOut: 1,
      stale: 0,
      note
    });
  }, 120_000);
});
