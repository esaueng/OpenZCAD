import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  documentForConfiguration,
  documentForConfigurationExport,
  findBodyNode,
  getParameterHiddenBodyIds,
  importMeshBody,
  setConfigurationCell,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  ownEntry,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { exportScope } from '../apps/web/src/lib/exportScope';
import {
  NO_ROW_DRAW,
  exportRowDraw,
  exportScopeBodies,
  exportScopeBodyName,
  rowDrawnHiddenBodyIds
} from '../apps/web/src/lib/modelExportScope';
import {
  exactExportRowsToBuild,
  exactExportScope,
  exactRowExportBodies,
  exactRowExportScope,
  scopedMeshReference
} from '../apps/web/src/lib/exactExportScope';

/**
 * #2102, #2097: STEP and IGES write every exact solid in scope and leave
 * mesh references out, named; a scope of mesh references alone makes them
 * unavailable, pointing to the mesh export. Mesh exports keep every body.
 */

const user = toUserId('user_exact_mesh_scope');

function withReference(document: ProjectDocument, name: string) {
  return importMeshBody(document, {
    name,
    artifactId: `artifact_${name.replace(/\W/g, '_')}`,
    sourceName: `${name}.stl`,
    ...coincidentBoxSoup()
  });
}

function mixedProject() {
  let document = createProjectDocument('Mixed', user);
  for (const name of ['Spindle', 'Datum block'])
    document = addPrimitiveFeature(document, {
      name,
      primitiveKind: 'box',
      dimensions: { width: 10, height: 8, depth: 6 }
    });
  const [spindle, block] = document.bodyOrder as [BodyId, BodyId];
  const imported = withReference(document, 'Scan');
  return {
    document: imported.document,
    spindle,
    block,
    reference: imported.bodyId
  };
}

/**
 * The mixed project in two rows, Narrow (active) and Wide, each showing
 * the boxes and the reference as `shown` says through Visible cells.
 */
function configuredMixed(
  shown: Record<'narrow' | 'wide', { boxes: boolean; scan: boolean }>
) {
  const project = mixedProject();
  let document = createConfigurations(project.document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
  for (const bodyId of [project.spindle, project.block, project.reference]) {
    document = addConfigurationColumn(document, {
      column: { kind: 'body', bodyId }
    });
    for (const rowId of ['narrow', 'wide'] as const)
      document = setConfigurationCell(document, {
        rowId,
        column: { kind: 'body', bodyId },
        value:
          bodyId === project.reference ? shown[rowId].scan : shown[rowId].boxes
      });
  }
  return { ...project, document };
}

function referencesOnly() {
  const first = withReference(createProjectDocument('Scans', user), 'Scan A');
  const second = withReference(first.document, 'Scan B');
  return {
    document: second.document,
    references: [first.bodyId, second.bodyId]
  };
}

describe(
  'STEP and IGES scope with mesh references',
  { timeout: 90_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let kernel: RemusKernel;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      kernel = new RemusKernel();
    });
    afterAll(() => adapter.dispose());

    /** The scope File › Export reads, as App computes it, and its exact part. */
    async function appScope(
      document: ProjectDocument,
      selected: BodyId | null
    ) {
      const synced: ProjectDocument = {
        ...document,
        derived: await adapter.syncDocument(document)
      };
      const hidden = getParameterHiddenBodyIds(synced);
      const scope = exportScope(
        exportScopeBodies(
          synced,
          NO_ROW_DRAW,
          (bodyId) => hidden.has(bodyId),
          () => false
        ),
        selected
      );
      const exact = exactExportScope(
        scope,
        (bodyId) =>
          ownEntry(synced.derived.bodyRepresentations, bodyId)
            ?.meshReference === true,
        (bodyId) => exportScopeBodyName(synced, NO_ROW_DRAW, bodyId)
      );
      return { synced, scope, exact };
    }

    async function stepSolids(step: string) {
      const io = await loadRemusTranslators();
      return [
        ...kernel.deserializeSolids(
          io.importStep(new TextEncoder().encode(step))
        )
      ];
    }

    async function igesSolids(iges: string) {
      const io = await loadRemusTranslators();
      const step = io.igesBrepAsStep(new TextEncoder().encode(iges));
      return [...kernel.deserializeSolids(io.importStep(step))];
    }

    it('exports the exact solids of a mixed scope and names the mesh reference (#2102)', async () => {
      const { document, spindle, block, reference } = mixedProject();
      const { synced, scope, exact } = await appScope(document, null);
      // Every body is in the shared scope: the mesh export writes all three.
      expect(scope.bodyIds).toEqual([spindle, block, reference]);
      // The kernel still refuses the whole scope, never dropping a body
      // unsaid; the app sends it the exact part.
      await expect(
        adapter.exportStep(synced, scope.bodyIds as BodyId[])
      ).rejects.toThrow(/mesh reference/);
      expect(exact.bodyIds).toEqual([spindle, block]);
      expect(exact.meshReferenceIds).toEqual([reference]);
      expect(exact.unavailableReason).toBeNull();
      expect(exact.note).toBe(
        'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.'
      );
      expect(exact.scopeLabel).toBe(
        'exact bodies (2, 1 mesh reference left out)'
      );

      const step = await stepSolids(
        await adapter.exportStep(synced, exact.bodyIds)
      );
      expect(step).toHaveLength(2);
      const iges = await igesSolids(
        await adapter.exportIges(synced, exact.bodyIds)
      );
      expect(iges).toHaveLength(2);
      for (const solid of [...step, ...iges])
        expect(kernel.validateSolid(solid)).toBe(0);
    });

    it('exports an exact selection while the mesh reference stays visible', async () => {
      const { document, block } = mixedProject();
      const { synced, exact } = await appScope(document, block);
      expect(exact).toMatchObject({
        bodyIds: [block],
        meshReferenceIds: [],
        note: null,
        unavailableReason: null,
        scopeLabel: null
      });
      expect(
        await stepSolids(await adapter.exportStep(synced, exact.bodyIds))
      ).toHaveLength(1);
      expect(
        await igesSolids(await adapter.exportIges(synced, exact.bodyIds))
      ).toHaveLength(1);
    });

    it('makes STEP and IGES unavailable for a project of mesh references alone (#2097)', async () => {
      const { document, references } = referencesOnly();
      const { scope, exact } = await appScope(document, null);
      // The mesh export still has both references to write.
      expect(scope.bodyIds).toEqual(references);
      expect(exact.bodyIds).toEqual([]);
      expect(exact.note).toBeNull();
      expect(exact.unavailableReason).toBe(
        'STEP and IGES need an exact solid, and every body in scope is a mesh reference (“Scan A”, “Scan B”). Export them as STL from Export mesh… instead.'
      );
      // A selected reference is refused by name.
      const selected = await appScope(document, references[1]!);
      expect(selected.exact.unavailableReason).toBe(
        'STEP and IGES need an exact solid, and “Scan B” is a mesh reference. Export it as STL from Export mesh… instead.'
      );
    });

    /**
     * The scope as App computes it, in any workspace: `built` names the
     * pinned rows built (every one for true), `rowError` the ones that
     * failed to build.
     */
    async function assembleScope(
      source: ProjectDocument,
      built: boolean | readonly string[],
      rowError: (rowId: string) => string | null = () => null
    ) {
      const synced: ProjectDocument = {
        ...source,
        derived: await adapter.syncDocument(source)
      };
      const rows = new Map<string, ProjectDocument>();
      for (const rowId of exactExportRowsToBuild(synced)) {
        if (built !== true && (built === false || !built.includes(rowId)))
          continue;
        const shown = documentForConfiguration(synced, rowId);
        rows.set(rowId, {
          ...shown,
          derived: await adapter.syncDocument(shown)
        });
      }
      const rowDocument = (rowId: string) => rows.get(rowId) ?? null;
      const draw = exportRowDraw(synced, rowDocument);
      const hidden = rowDrawnHiddenBodyIds(
        getParameterHiddenBodyIds(synced),
        new Set(),
        draw
      );
      const scope = exportScope(
        exportScopeBodies(
          synced,
          draw,
          (bodyId) => hidden.has(bodyId),
          () => false
        ),
        null
      );
      const exact = exactExportScope(
        scope,
        scopedMeshReference(synced, draw, rowDocument, rowError),
        (bodyId) => exportScopeBodyName(synced, draw, bodyId)
      );
      return { synced, scope, exact };
    }

    it('leaves out a mesh reference Assemble draws from another row, and still refuses a pinned exact body (F06)', async () => {
      const { document: start, spindle, block, reference } = mixedProject();
      let document = createConfigurations(start, {
        rowId: 'narrow',
        name: 'Narrow'
      });
      document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_block',
            name: 'Datum block',
            bodyId: block,
            grounded: true
          },
          {
            componentId: 'c_scan',
            name: 'Scan',
            bodyId: reference,
            grounded: true
          }
        ]
      });
      const pinned = (componentIds: string[]) => {
        let next = document;
        for (const componentId of componentIds)
          next = updateAssemblyComponent(next, {
            componentId,
            configurationId: 'wide'
          });
        return next;
      };
      // Only the reference's part shows Wide: it is a mesh reference there
      // too, so STEP and IGES leave it out, named, and write the boxes.
      {
        const { synced, scope, exact } = await assembleScope(
          pinned(['c_scan']),
          true
        );
        expect(scope.bodyIds).toEqual([spindle, block, reference]);
        expect(exact.bodyIds).toEqual([spindle, block]);
        expect(exact.meshReferenceIds).toEqual([reference]);
        expect(exact.note).toMatch(/^Mesh reference “Scan” is left out/);
        expect(
          await stepSolids(await adapter.exportStep(synced, exact.bodyIds))
        ).toHaveLength(2);
        expect(
          await igesSolids(await adapter.exportIges(synced, exact.bodyIds))
        ).toHaveLength(2);
      }
      // Until Wide is built, what it shows of the part is not known: STEP
      // and IGES wait for it, as the exporter builds it, and never guess.
      const unbuilt = await assembleScope(pinned(['c_scan']), false);
      expect(unbuilt.exact.unavailableReason).toBe(
        'Building configuration “Wide” — try again in a moment.'
      );
      expect(exactExportRowsToBuild(unbuilt.synced)).toEqual(['wide']);

      // An exact body its part shows from Wide is still the guard's to refuse.
      const { synced, exact } = await assembleScope(
        pinned(['c_scan', 'c_block']),
        true
      );
      expect(exact.bodyIds).toEqual([spindle, block]);
      await expect(adapter.exportStep(synced, exact.bodyIds)).rejects.toThrow(
        /Export refused: Assemble shows Datum block in Wide/
      );
    });

    it('waits for a pinned row before it calls a reference suppressed in the active row exact (F06)', async () => {
      // Narrow (active) suppresses Scan; its part shows Wide, which does not.
      const mixed = mixedProject();
      const scanFeature = findBodyNode(
        mixed.document,
        mixed.reference
      )!.featureId;
      const column = { kind: 'suppression', featureId: scanFeature } as const;
      let document = createConfigurations(mixed.document, {
        rowId: 'narrow',
        name: 'Narrow'
      });
      document = addConfigurationColumn(document, { column });
      document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
      document = setConfigurationCell(document, {
        rowId: 'narrow',
        column,
        value: true
      });
      document = setConfigurationCell(document, {
        rowId: 'wide',
        column,
        value: false
      });
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_scan',
            name: 'Scan',
            bodyId: mixed.reference,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_scan',
        configurationId: 'wide'
      });
      // Narrow builds no Scan, so nothing says yet whether it converted to
      // a solid: STEP and IGES wait for Wide rather than guess it exact.
      const pending = await assembleScope(document, false);
      expect(
        ownEntry(pending.synced.derived.bodyRepresentations, mixed.reference)
      ).toBeUndefined();
      expect(pending.exact.unavailableReason).toBe(
        'Building configuration “Wide” — try again in a moment.'
      );
      expect(pending.exact.note).toBeNull();
      // Outside Assemble nothing else asks for Wide, so App builds it for
      // the export: never requested, the wait would last.
      expect(exactExportRowsToBuild(pending.synced)).toEqual(['wide']);
      // Wide's build failed (a sketch its values drive does not solve):
      // STEP and IGES refuse, naming the row and the error, rather than
      // wait on a build that will not land until the document changes.
      const failed = await assembleScope(document, false, (rowId) =>
        rowId === 'wide' ? 'Sketch “Profile” could not be solved.' : null
      );
      expect(failed.exact.unavailableReason).toBe(
        'STEP and IGES need configuration “Wide”, which could not be built: Sketch “Profile” could not be solved.'
      );
      expect(failed.exact.note).toBeNull();
      expect(failed.exact.scopeLabel).toBeNull();
      // Built, Wide's Scan is a mesh reference: left out, named, and both
      // boxes export.
      const { synced, scope, exact } = await assembleScope(document, true);
      // Without a pinned part, the export asks for no row.
      expect(exactExportRowsToBuild(mixed.document)).toEqual([]);
      expect(scope.bodyIds).toContain(mixed.reference);
      expect(exact.bodyIds).toEqual([mixed.spindle, mixed.block]);
      expect(exact.meshReferenceIds).toEqual([mixed.reference]);
      expect(exact.unavailableReason).toBeNull();
      expect(
        await stepSolids(await adapter.exportStep(synced, exact.bodyIds))
      ).toHaveLength(2);
    });

    it('reads every pinned row the selection depends on, in any workspace (F06)', async () => {
      // Narrow (active) shows Datum block and suppresses Scan. Scan's part
      // shows Wide, where it is a mesh reference; the block's part shows
      // Tall, which hides it. Assemble draws the scan alone.
      const mixed = mixedProject();
      const scanFeature = findBodyNode(
        mixed.document,
        mixed.reference
      )!.featureId;
      const suppressed = {
        kind: 'suppression',
        featureId: scanFeature
      } as const;
      const blockShown = { kind: 'body', bodyId: mixed.block } as const;
      const spindleShown = { kind: 'body', bodyId: mixed.spindle } as const;
      let document = createConfigurations(mixed.document, {
        rowId: 'narrow',
        name: 'Narrow'
      });
      for (const column of [suppressed, blockShown, spindleShown])
        document = addConfigurationColumn(document, { column });
      document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
      document = addConfigurationRow(document, { rowId: 'tall', name: 'Tall' });
      for (const [rowId, column, value] of [
        ['narrow', suppressed, true],
        ['narrow', spindleShown, false],
        ['wide', suppressed, false],
        ['tall', blockShown, false]
      ] as const)
        document = setConfigurationCell(document, { rowId, column, value });
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_block',
            name: 'Datum block',
            bodyId: mixed.block,
            grounded: true
          },
          {
            componentId: 'c_scan',
            name: 'Scan',
            bodyId: mixed.reference,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_scan',
        configurationId: 'wide'
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_block',
        configurationId: 'tall'
      });
      // Every pinned row is asked for, not only the one a mesh import
      // waits on.
      const all = await assembleScope(document, true);
      expect(exactExportRowsToBuild(all.synced)).toEqual(['tall', 'wide']);
      // Built, the scope is the scan alone, as Assemble draws it: STEP and
      // IGES are off, since the exporter drops the block and has no solid.
      expect(all.scope.bodyIds).toEqual([mixed.reference]);
      expect(all.exact.bodyIds).toEqual([]);
      expect(all.exact.unavailableReason).toBe(
        'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.'
      );
      const kernel = await adapter
        .exportStepReport(all.synced, [mixed.block])
        .then(
          (report) => report.bodyCount,
          () => 0
        );
      expect(kernel).toBe(0);
      // Wide alone built, as the request used to be: the block's row still
      // decides, so STEP and IGES wait for Tall rather than count the block.
      const wideOnly = await assembleScope(document, ['wide']);
      expect(wideOnly.scope.bodyIds).toContain(mixed.block);
      expect(wideOnly.exact.unavailableReason).toBe(
        'Building configuration “Tall” — try again in a moment.'
      );
    });

    it('counts the bodies the kernel writes, not the ones asked for (#2102)', async () => {
      // Wide hides the boxes, and the block's part shows Wide: the kernel
      // leaves the block out of a file asked for both boxes.
      const mixed = configuredMixed({
        narrow: { boxes: true, scan: true },
        wide: { boxes: false, scan: true }
      });
      let document = addAssemblyComponents(mixed.document, {
        components: [
          {
            componentId: 'c_block',
            name: 'Datum block',
            bodyId: mixed.block,
            grounded: true
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_block',
        configurationId: 'wide'
      });
      const synced: ProjectDocument = {
        ...document,
        derived: await adapter.syncDocument(document)
      };
      const both = [mixed.spindle, mixed.block];
      const step = await adapter.exportStepReport(synced, both);
      expect(await stepSolids(step.text)).toHaveLength(1);
      expect(step.bodyCount).toBe(1);
      const iges = await adapter.exportIgesReport(synced, both);
      expect(await igesSolids(iges.text)).toHaveLength(1);
      expect(iges.bodyCount).toBe(1);
      // Without the part, both boxes are written and counted.
      const plain = await adapter.exportStepReport(mixed.document, both);
      expect(await stepSolids(plain.text)).toHaveLength(2);
      expect(plain.bodyCount).toBe(2);
    });

    it("says what a built row's STEP and IGES write, as the worker splits that row (F06)", async () => {
      /** A row as View builds it, and the kernel's split of its export. */
      async function row(document: ProjectDocument, rowId: string) {
        const shown = documentForConfiguration(document, rowId);
        const built: ProjectDocument = {
          ...shown,
          derived: await adapter.syncDocument(shown)
        };
        const kernel = await adapter.documentExportBodies(
          documentForConfigurationExport(document, rowId)
        );
        return { plan: exactRowExportScope(built), kernel };
      }
      // Narrow (active) shows the reference alone; Wide shows the boxes
      // too. Wide's file writes the boxes and names the reference.
      const mixed = configuredMixed({
        narrow: { boxes: false, scan: true },
        wide: { boxes: true, scan: true }
      });
      const wide = await row(mixed.document, 'wide');
      expect(wide.plan.bodyIds).toEqual([mixed.spindle, mixed.block]);
      expect(wide.plan.meshReferenceIds).toEqual([mixed.reference]);
      expect(wide.plan.unavailableReason).toBeNull();
      expect(wide.plan.note).toMatch(/^Mesh reference “Scan” is left out/);
      expect(exactRowExportBodies(wide.kernel)).toEqual({
        bodyIds: wide.plan.bodyIds,
        omittedMeshReferences: ['Scan']
      });
      const narrow = await row(mixed.document, 'narrow');
      expect(narrow.plan.unavailableReason).toBe(
        'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.'
      );

      // Reversed: Wide shows the reference alone, so its STEP and IGES are
      // off, saying why, as the worker refuses it.
      const reversed = configuredMixed({
        narrow: { boxes: true, scan: false },
        wide: { boxes: false, scan: true }
      });
      const scanOnly = await row(reversed.document, 'wide');
      expect(scanOnly.plan.bodyIds).toEqual([]);
      expect(scanOnly.plan.unavailableReason).toBe(
        narrow.plan.unavailableReason
      );
      expect(() => exactRowExportBodies(scanOnly.kernel)).toThrow(
        scanOnly.plan.unavailableReason!
      );

      // A row that shows no body has nothing to export: STEP and IGES are
      // off with the reason every other export gives (desktop File included).
      const empty = configuredMixed({
        narrow: { boxes: true, scan: true },
        wide: { boxes: false, scan: false }
      });
      const nothing = await row(empty.document, 'wide');
      expect(nothing.plan.bodyIds).toEqual([]);
      expect(nothing.plan.meshReferenceIds).toEqual([]);
      expect(nothing.plan.unavailableReason).toBe(
        'Show a body before exporting.'
      );
    });

    it("splits a configuration row's mesh references off its exact export", async () => {
      const { document, spindle, block } = mixedProject();
      const row = exactRowExportBodies(
        await adapter.documentExportBodies(document)
      );
      expect(row).toEqual({
        bodyIds: [spindle, block],
        omittedMeshReferences: ['Scan']
      });
      expect(
        await stepSolids(await adapter.exportStep(document, row.bodyIds))
      ).toHaveLength(2);
      const only = referencesOnly().document;
      const bodies = await adapter.documentExportBodies(only);
      expect(() => exactRowExportBodies(bodies)).toThrow(
        'STEP and IGES need an exact solid, and every body in scope is a mesh reference (“Scan A”, “Scan B”). Export them as STL from Export mesh… instead.'
      );
    });
  }
);
