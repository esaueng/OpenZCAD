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
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter,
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
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { rowExportScopeModel } from './support/row-export-scope-fixture';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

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
  adapter = await createExactKernelAdapter();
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
  it('refuses a part pinned to another row rather than lay out the active row’s (P2)', async () => {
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
    // Assemble shows the 40 mm box; a layout of the 20 mm one is another
    // part. STEP refuses it by name, and so does the layout.
    const refusal =
      /^Export refused: Assemble shows Box in Wide, but an export writes every part in the active configuration, Narrow\./;
    await expect(adapter.exportStepReport(document, [box])).rejects.toThrow(
      refusal
    );
    await expect(adapter.exportCncLayoutDxf(document, [box])).rejects.toThrow(
      refusal
    );
    await expect(
      adapter.exportCncLayout(document, { rowId: null, bodyIds: [box] })
    ).rejects.toThrow(refusal);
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
