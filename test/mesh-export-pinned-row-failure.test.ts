import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type MeshExportFormat,
  type MeshExportScope
} from '@openzcad/kernel-adapter/exact';
import {
  addAssemblyComponents,
  addConfigurationRow,
  addPrimitiveFeature,
  createProjectDocument,
  documentForConfiguration,
  importMeshBody,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import { reimportSolids } from './support/exchange-harness';
import {
  PINNED_CYLINDER_NOTE,
  pinnedFailingRowModel
} from './support/pinned-failing-row-fixture';
import { rowExportScopeModel } from './support/row-export-scope-fixture';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { exportedModel } from './support/three-mf-export';

/**
 * #2825: a mesh file of the active row reads the failure of a part's own
 * pinned row from the kernel's build of that row, as STEP and IGES do: the
 * Cylinder its pinned row Wide fails to build is left out and named, with
 * the count the file holds, and a file of the Cylinder alone is refused
 * with the same reason. Whether or not the app has built Wide.
 */
let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
}, 120_000);
afterAll(() => adapter.dispose());

const PLATE_VOLUME = 40 * 40 * 2;

/** Every format the mesh dialog writes one file of, by its reimport name. */
const FORMATS: readonly {
  format: MeshExportFormat;
  read: 'stl' | 'stl-binary' | '3mf' | 'obj';
}[] = [
  { format: 'stl-ascii', read: 'stl' },
  { format: 'stl-binary', read: 'stl-binary' },
  { format: '3mf', read: '3mf' },
  { format: 'obj', read: 'obj' }
];

describe('a mesh file of a part pinned to a row where its feature fails (#2825)', () => {
  it('writes the Plate alone and names the Cylinder in STL, 3MF and OBJ', async () => {
    const { document, cylinder, plate } = pinnedFailingRowModel();
    for (const { format, read } of FORMATS) {
      let said: MeshExportScope | null = null;
      const bytes = await adapter.exportMesh(document, [cylinder, plate], {
        format,
        deflection: 0.05,
        failures: exportFailureReader,
        onScope: (scope) => {
          said = scope;
        }
      });
      expect(said, format).toEqual({
        bodyCount: 1,
        failures: { heldOut: 1, stale: 0, note: PINNED_CYLINDER_NOTE }
      });
      // The file holds the Plate: 40 × 40 × 2 at z 30, never the Cylinder.
      const measure = await reimportSolids(read, bytes);
      expect(measure.volume, format).toBeCloseTo(PLATE_VOLUME, 0);
      expect(measure.bounds.min[2], format).toBeCloseTo(30, 3);
      expect(measure.bounds.max[2], format).toBeCloseTo(32, 3);
      expect(measure.bounds.max[0] - measure.bounds.min[0], format).toBeCloseTo(
        40,
        3
      );
      if (format === '3mf') expect(measure.fileObjects).toBe(1);
      if (format === 'obj')
        expect(new TextDecoder().decode(bytes).match(/^o /gm)).toHaveLength(1);
    }
  }, 240_000);

  it('refuses a mesh file of the Cylinder alone, with the reason STEP gives', async () => {
    const { document, cylinder } = pinnedFailingRowModel();
    for (const { format } of FORMATS)
      await expect(
        adapter.exportMesh(document, [cylinder], {
          format,
          deflection: 0.05,
          failures: exportFailureReader
        }),
        format
      ).rejects.toThrow(PINNED_CYLINDER_NOTE);
    // STEP of the same scope refuses with the same words.
    const plan = await adapter.planExactExport(
      document,
      { rowId: null, bodyIds: [cylinder] },
      { failures: exportFailureReader }
    );
    expect(plan.refusal).toBe(PINNED_CYLINDER_NOTE);
  }, 240_000);

  it('says what STEP says of the same scope', async () => {
    const { document, cylinder, plate } = pinnedFailingRowModel();
    const plan = await adapter.planExactExport(
      document,
      { rowId: null, bodyIds: [cylinder, plate] },
      { failures: exportFailureReader }
    );
    expect(plan.bodyIds).toEqual([plate]);
    expect(plan.failures).toEqual({
      heldOut: 1,
      stale: 0,
      note: PINNED_CYLINDER_NOTE
    });
  }, 120_000);

  it('holds back the model’s own failures from the scope STEP is asked for, as STEP does', async () => {
    // Broken active: the uncut Stock stands under the Pocket's id and
    // nothing is built for the Pad. The app asks for all three, as it asks
    // STEP (`exportRequestBodyIds`); the file holds the Base alone.
    const { document: model, base, pocket, pad } = rowExportScopeModel();
    const document = documentForConfiguration(model, 'broken');
    const note =
      'Pocket Body not exported: “Pocket” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it. Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.';
    let said: MeshExportScope | null = null;
    const bytes = await adapter.exportMesh(document, [base, pocket, pad], {
      format: '3mf',
      deflection: 0.05,
      failures: exportFailureReader,
      onScope: (scope) => {
        said = scope;
      }
    });
    expect(said).toEqual({
      bodyCount: 1,
      failures: { heldOut: 2, stale: 0, note }
    });
    const measure = await reimportSolids('3mf', bytes);
    expect(measure.fileObjects).toBe(1);
    expect(measure.volume).toBeCloseTo(6 * 6 * 6, 1);
    const plan = await adapter.planExactExport(
      document,
      { rowId: null, bodyIds: [base, pocket, pad] },
      { failures: exportFailureReader }
    );
    expect(plan.failures?.note).toBe(note);
  }, 120_000);

  it('holds back a mesh reference a failed Move leaves standing, in both STLs and 3MF (review)', async () => {
    // A Scan mesh reference scaled in place by `s` (0 here, so the Move
    // fails and the unscaled facets stand under its id) beside a healthy
    // Block. The app asks for both, as it asks STEP.
    let document = createProjectDocument(
      'Scan beside block',
      toUserId('user_mesh_standin')
    );
    document = setParameter(document, { name: 's', expression: '0' });
    document = addPrimitiveFeature(document, {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 4 }
    });
    const block = document.bodyOrder.at(-1)!;
    const scanned = importMeshBody(document, {
      name: 'Scan',
      artifactId: 'artifact_scan_standin',
      sourceName: 'scan.stl',
      ...coincidentBoxSoup()
    });
    const moved = transformBody(scanned.document, {
      name: 'Shrink',
      targetBodyId: scanned.bodyId,
      translation: { x: 0, y: 0, z: 40 },
      scale: 's'
    });
    document = moved.document;
    const built = await adapter.documentExportBuild(document);
    expect(
      built.featureWarnings
        .filter((warning) => warning.kind === 'build-failed')
        .map((warning) => warning.featureName)
    ).toEqual(['Shrink']);
    expect(built.bodies.map((body) => body.bodyId)).toContain(moved.bodyId);
    for (const { format, read } of FORMATS.filter(
      (entry) => entry.format !== 'obj'
    )) {
      let said: MeshExportScope | null = null;
      const bytes = await adapter.exportMesh(document, [block, moved.bodyId], {
        format,
        deflection: 0.05,
        failures: exportFailureReader,
        onScope: (scope) => {
          said = scope;
        }
      });
      expect(said, format).toMatchObject({
        bodyCount: 1,
        failures: { heldOut: 1, stale: 0 }
      });
      expect((said as MeshExportScope | null)?.failures.note, format).toContain(
        '“Shrink” failed to rebuild'
      );
      // The Block alone: 20 × 10 × 4, none of the Scan's facets.
      const measure = await reimportSolids(read, bytes);
      expect(measure.volume, format).toBeCloseTo(800, 0);
      expect(measure.bounds.max[2], format).toBeLessThan(10);
    }
  }, 240_000);

  it('records no substitution for a part the failures hold back of a 3MF (review)', async () => {
    const { document, base, pocket } = heldBackPinnedPocket();
    const activeRowFor = [{ componentId: 'c_pocket', rowId: 'broken' }];
    let substituted: readonly unknown[] = [];
    let said: MeshExportScope | null = null;
    const bytes = await adapter.exportMesh(document, [base, pocket], {
      format: '3mf',
      deflection: 0.05,
      activeRowFor,
      onSubstituted: (parts) => {
        substituted = parts;
      },
      failures: exportFailureReader,
      onScope: (scope) => {
        said = scope;
      }
    });
    expect(said).toMatchObject({ bodyCount: 1, failures: { heldOut: 1 } });
    expect(substituted).toEqual([]);
    expect(exportedModel(bytes)).not.toContain(
      'openzcad:ConfigurationSubstitution'
    );
    const measure = await reimportSolids('3mf', bytes);
    expect(measure.fileObjects).toBe(1);
    expect(measure.volume).toBeCloseTo(6 * 6 * 6, 1);
  }, 240_000);

  it('checks the bodies the file writes: the Plate, never the Cylinder it holds back (#2498)', async () => {
    const { document, cylinder, plate } = pinnedFailingRowModel();
    const report = await adapter.meshQuality(
      document,
      [cylinder, plate],
      0.05,
      {
        failures: exportFailureReader
      }
    );
    expect(report.bodies.map((body) => body.bodyId)).toEqual([plate]);
    expect(report.watertight).toBe(true);
    // The Plate's 12 facets, as the file writes them.
    expect(report.triangleCount).toBe(12);
    // A check of the Cylinder alone is refused as its file is.
    await expect(
      adapter.meshQuality(document, [cylinder], 0.05, {
        failures: exportFailureReader
      })
    ).rejects.toThrow(PINNED_CYLINDER_NOTE);
  }, 120_000);

  it('checks the file a package writes of each body, refused as one of them is (#2860)', async () => {
    // One file of both writes the Plate; the Cylinder's own file of a
    // package of one file per body is refused, so the package is too.
    const { document, cylinder, plate } = pinnedFailingRowModel();
    const refusal = await adapter
      .meshQuality(document, [cylinder, plate], 0.05, {
        failures: exportFailureReader,
        perBody: true
      })
      .then(
        () => null,
        (error: unknown) => error
      );
    expect((refusal as Error).message).toBe(PINNED_CYLINDER_NOTE);
    expect(refusal).toMatchObject({ exportRefusal: true });
    const plateFile = await adapter.meshQuality(document, [plate], 0.05, {
      failures: exportFailureReader,
      perBody: true
    });
    expect(plateFile.bodies.map((body) => body.bodyId)).toEqual([plate]);
  }, 120_000);

  it('checks the scope one file is asked for, refused as the file is, and each body on screen of one file per body (#2860)', async () => {
    // The held-back Pocket's part is pinned to Broken, where the Pocket
    // fails too, beside a healthy Base. One file is asked for both (the
    // scope STEP is asked for, `exportRequestBodyIds`), and refused; one
    // file per body is asked for the bodies on screen, the Base alone.
    const { document, base, pocket } = heldBackPinnedPocket();
    const written = await adapter
      .exportMesh(document, [base, pocket], {
        format: '3mf',
        deflection: 0.05,
        failures: exportFailureReader
      })
      .then(
        () => null,
        (error: unknown) => error
      );
    expect(written).toBeInstanceOf(Error);
    const checked = await adapter
      .meshQuality(document, [base, pocket], 0.05, {
        failures: exportFailureReader,
        formats: ['3mf']
      })
      .then(
        () => null,
        (error: unknown) => error
      );
    expect((checked as Error).message).toBe((written as Error).message);
    expect(checked).toMatchObject({ exportRefusal: true });
    const perBody = await adapter.meshQuality(document, [base], 0.05, {
      failures: exportFailureReader,
      formats: ['3mf'],
      perBody: true
    });
    expect(perBody.bodies.map((body) => body.bodyId)).toEqual([base]);
    expect(perBody.watertight).toBe(true);
    await adapter.exportMesh(document, [base], {
      format: '3mf',
      deflection: 0.05,
      failures: exportFailureReader
    });
  }, 240_000);
});

/**
 * Stock is pocketed by `h`: 0 in Broken and in Also broken, where the
 * Pocket fails and the uncut Stock stands under its id. Also broken is
 * active, and the Pocket's part is pinned to Broken.
 */
function heldBackPinnedPocket() {
  const { document: model, base, pocket } = rowExportScopeModel();
  const parameterId = listParameters(model).find(
    (entry) => entry.name === 'h'
  )!.parameterId;
  let document = addConfigurationRow(model, {
    rowId: 'also',
    name: 'Also broken'
  });
  document = setConfigurationCell(document, {
    rowId: 'also',
    column: { kind: 'parameter', parameterId },
    value: '0'
  });
  document = documentForConfiguration(document, 'also');
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'c_pocket',
        name: 'Pocket part',
        bodyId: pocket,
        grounded: true
      }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_pocket',
    configurationId: 'broken'
  });
  return { document, base, pocket };
}
