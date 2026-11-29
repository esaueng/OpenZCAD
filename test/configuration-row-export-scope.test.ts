import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchFeature,
  createConfigurations,
  createProjectDocument,
  documentForConfiguration,
  extrudeSketch,
  filletEdges,
  findSketch,
  listParameters,
  setConfigurationCell,
  setParameter
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { rowExportScope } from '../apps/web/src/lib/rowExportScope';
import { rowExportScopeModel } from './support/row-export-scope-fixture';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

/**
 * F06, #2254, #2255: a configuration row exported on its own is built for
 * the file alone, so the app never saw its failures. Its file must hold the
 * same safeguards as the model's: a body a failed step stands in for is not
 * written, and a body a failed feature built nothing for is named, from the
 * row's own build.
 */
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

/** Rows "sound" (active) and "broken", which sets `parameter` to `value`. */
function configured(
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

async function solidCount(step: string) {
  const io = await loadRemusTranslators();
  return kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
    .length;
}

it('names the body a row’s failed new-body extrude leaves out', async () => {
  let document = createProjectDocument('Row scope', toUserId('user_row_a'));
  document = setParameter(document, { name: 'h', expression: '3' });
  document = addPrimitiveFeature(document, {
    name: 'Stock',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 5 }
  });
  const stock = document.bodyOrder.at(-1)!;
  const sketched = addSketchFeature(document, {
    name: 'Pad outline',
    planeRef: { type: 'canonical', plane: 'XY', offset: 20 },
    objects: [
      { objectKind: 'rectangle', width: 4, height: 4, centerX: 0, centerY: 0 }
    ]
  });
  const sketch = findSketch(sketched.document, sketched.sketchId)!;
  const padded = extrudeSketch(sketched.document, {
    name: 'Pad',
    sketchId: sketched.sketchId,
    distance: 'h',
    profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
  });
  document = configured(padded.document, 'h', '0');

  // The active row builds both bodies and owes no note.
  const sound = rowExportScope(
    document,
    await adapter.documentExportBuild(document)
  );
  expect(sound).toMatchObject({ written: 2, heldOut: 0, stale: 0, note: null });
  expect(sound.excludedBodyIds).toEqual([]);

  const row = documentForConfiguration(document, 'broken');
  const report = await adapter.documentExportBuild(row);
  expect(report.featureWarnings).toEqual([
    expect.objectContaining({ featureName: 'Pad', kind: 'build-failed' })
  ]);
  // The kernel lists the Stock alone, without a word about the Pad.
  expect(report.bodies.map((body) => body.bodyId)).toEqual([stock]);
  const scope = rowExportScope(row, report);
  expect(scope).toMatchObject({ written: 1, heldOut: 1, stale: 0 });
  expect(scope.excludedBodyIds).toEqual([]);
  expect(scope.note).toBe(
    'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.'
  );
}, 120_000);

it('holds back the input a row’s failed fillet leaves standing', async () => {
  let document = createProjectDocument('Row scope', toUserId('user_row_b'));
  document = setParameter(document, { name: 'r', expression: '1' });
  document = addPrimitiveFeature(document, {
    name: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 6, height: 6, depth: 6 }
  });
  const base = document.bodyOrder.at(-1)!;
  document = addPrimitiveFeature(document, {
    name: 'Stock',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 10, depth: 5 }
  });
  const stock = document.bodyOrder.at(-1)!;
  const built = await adapter.syncDocument(document);
  const edge = built.bodyRepresentations[stock]!.topology!.edges[0]!;
  const filleted = filletEdges(document, {
    name: 'Round',
    targetBodyId: stock,
    edgeHashes: [edge.hash],
    edgeReferences: [edge.reference!],
    size: 'r'
  });
  document = configured(filleted.document, 'r', '100');
  expect(
    (await adapter.documentExportBuild(document)).featureWarnings.filter(
      (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
    )
  ).toEqual([]);

  const row = documentForConfiguration(document, 'broken');
  const report = await adapter.documentExportBuild(row);
  expect(
    report.featureWarnings.some(
      (warning) =>
        warning.featureName === 'Round' &&
        (warning.kind === 'build-failed' || warning.kind === 'refusal')
    )
  ).toBe(true);
  // The unrounded Stock stands under the fillet's id, listed as a result.
  expect(report.bodies.map((body) => body.bodyId)).toEqual([
    base,
    filleted.bodyId
  ]);
  const scope = rowExportScope(row, report);
  expect(scope.excludedBodyIds).toEqual([filleted.bodyId]);
  expect(scope).toMatchObject({ written: 1, heldOut: 1, stale: 0 });
  expect(scope.note).toContain('“Round” failed to rebuild');
  // The row's file is the Base alone.
  const written = report.bodies
    .map((body) => body.bodyId)
    .filter((bodyId) => !scope.excludedBodyIds.includes(bodyId));
  expect(await solidCount(await adapter.exportStep(row, written))).toBe(1);
}, 120_000);

it('scopes a row whose cut and whose new body both fail', async () => {
  // The model the browser test exports (`configuration-export.spec.ts`).
  const { document, base, pocket, pad } = rowExportScopeModel();
  const sound = await adapter.documentExportBuild(document);
  expect(
    sound.featureWarnings.filter(
      (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
    )
  ).toEqual([]);
  expect(sound.bodies.map((body) => body.bodyId)).toEqual([base, pocket, pad]);
  expect(rowExportScope(document, sound)).toMatchObject({
    written: 3,
    heldOut: 0,
    note: null
  });

  const row = documentForConfiguration(document, 'broken');
  const report = await adapter.documentExportBuild(row);
  // The kernel lists the uncut Stock as a result and says nothing of the Pad.
  expect(report.bodies.map((body) => body.bodyId)).toEqual([base, pocket]);
  const scope = rowExportScope(row, report);
  expect(scope.excludedBodyIds).toEqual([pocket]);
  expect(scope).toMatchObject({ written: 1, heldOut: 2, stale: 0 });
  expect(scope.note).toBe(
    'Pocket Body not exported: “Pocket” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it. Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.'
  );
  expect(await solidCount(await adapter.exportStep(row, [base]))).toBe(1);
}, 120_000);
