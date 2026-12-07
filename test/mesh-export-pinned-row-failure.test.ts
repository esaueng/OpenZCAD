import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter,
  type MeshExportFormat,
  type MeshExportScope
} from '@openzcad/kernel-adapter/exact';
import { documentForConfiguration } from '@openzcad/document-core';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import { reimportSolids } from './support/exchange-harness';
import {
  PINNED_CYLINDER_NOTE,
  pinnedFailingRowModel
} from './support/pinned-failing-row-fixture';
import { rowExportScopeModel } from './support/row-export-scope-fixture';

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
});
