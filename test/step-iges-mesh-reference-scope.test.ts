import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  findBodyNode,
  importMeshBody,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactExportTarget,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type ImportedSourceReference,
  type ProjectDocument
} from '@openzcad/shared';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createHash } from 'node:crypto';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';

/**
 * #2102, #2097, F06: STEP and IGES write every exact solid in scope and
 * leave mesh references out, named; a scope of mesh references alone has
 * no file, pointing to the mesh export. One kernel plan decides it
 * (`planExactExport`), and the exporters write that plan (`exportExact`),
 * so what the app reads before an export is what the file holds.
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

/**
 * A box sized by `width` in Narrow (active) and Wide, where `wideWidth`
 * sets it, and a part for the box that shows `rowId` when given.
 */
function pinnedBox(wideWidth: string, rowId = 'wide', pinned = true) {
  let document = createProjectDocument('Pinned box', user);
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
  document = addConfigurationRow(document, { rowId, name: 'Wide' });
  document = setConfigurationCell(document, {
    rowId,
    column: { kind: 'parameter', parameterId: width },
    value: wideWidth
  });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_box', name: 'Box', bodyId: box, grounded: true }
    ]
  });
  if (pinned)
    document = updateAssemblyComponent(document, {
      componentId: 'c_box',
      configurationId: rowId
    });
  return { document, box };
}

describe(
  'STEP and IGES scope with mesh references',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let kernel: RemusKernel;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter({
        solveConfigurationRowSketches: solvedConfigurationRow
      });
      kernel = new RemusKernel();
    });
    afterAll(() => {
      adapter.dispose();
      kernel.free();
    });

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

    /**
     * The plan of `target`, and both files written from it: each export
     * writes the plan it was read with, which must be the one planned.
     */
    async function planAndWrite(
      document: ProjectDocument,
      target: ExactExportTarget
    ) {
      const plan = await adapter.planExactExport(document, target);
      if (plan.refusal !== null) {
        for (const format of ['step', 'iges'] as const)
          await expect(
            adapter.exportExact(format, document, target)
          ).rejects.toThrow(plan.refusal);
        return { plan, step: null, iges: null };
      }
      const step = await adapter.exportExact('step', document, target);
      const iges = await adapter.exportExact('iges', document, target);
      expect(step.plan).toEqual(plan);
      expect(iges.plan).toEqual(plan);
      const stepFile = await stepSolids(step.report.text);
      const igesFile = await igesSolids(iges.report.text);
      for (const solid of [...stepFile, ...igesFile])
        expect(kernel.validateSolid(solid)).toBe(0);
      expect(step.report.bodyCount).toBe(plan.bodyIds.length);
      expect(iges.report.bodyCount).toBe(plan.bodyIds.length);
      return { plan, step: stepFile.length, iges: igesFile.length };
    }

    it('exports the exact solids of a mixed scope and names the mesh reference (#2102)', async () => {
      const { document, spindle, block, reference } = mixedProject();
      // The kernel's explicit-body export still refuses a mesh reference,
      // never dropping a body unsaid; the plan splits it off and names it.
      await expect(
        adapter.exportStep(document, [spindle, block, reference])
      ).rejects.toThrow(/mesh reference/);
      for (const bodyIds of [[spindle, block, reference], undefined]) {
        const written = await planAndWrite(document, {
          rowId: null,
          ...(bodyIds ? { bodyIds } : {})
        });
        expect(written.plan).toEqual({
          bodyIds: [spindle, block],
          meshReferences: ['Scan'],
          note: 'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.',
          refusal: null,
          rowName: null
        });
        expect(written.step).toBe(2);
        expect(written.iges).toBe(2);
      }
    });

    it('exports an exact selection while the mesh reference stays visible', async () => {
      const { document, block } = mixedProject();
      const written = await planAndWrite(document, {
        rowId: null,
        bodyIds: [block]
      });
      expect(written.plan).toMatchObject({
        bodyIds: [block],
        meshReferences: [],
        note: null,
        refusal: null
      });
      expect(written.step).toBe(1);
      expect(written.iges).toBe(1);
    });

    it('refuses STEP and IGES of mesh references alone, and of nothing (#2097)', async () => {
      const { document, references } = referencesOnly();
      const all = await planAndWrite(document, {
        rowId: null,
        bodyIds: references
      });
      expect(all.plan.refusal).toBe(
        'STEP and IGES need an exact solid, and every body in scope is a mesh reference (“Scan A”, “Scan B”). Export them as STL from Export mesh… instead.'
      );
      const selected = await planAndWrite(document, {
        rowId: null,
        bodyIds: [references[1]!]
      });
      expect(selected.plan.refusal).toBe(
        'STEP and IGES need an exact solid, and “Scan B” is a mesh reference. Export it as STL from Export mesh… instead.'
      );
      // #2460: a mesh-only refusal names its references, for the STEP
      // scope label; a refusal of nothing names none.
      expect(all.plan.meshReferences).toEqual(['Scan A', 'Scan B']);
      expect(selected.plan.meshReferences).toEqual(['Scan B']);
      const empty = await planAndWrite(document, { rowId: null, bodyIds: [] });
      expect(empty.plan.refusal).toBe('Show a body before exporting.');
      expect(empty.plan.meshReferences).toEqual([]);
    });

    it('leaves out a mesh reference Assemble draws from another row, and refuses a pinned exact body (F06)', async () => {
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
      const scope = [spindle, block, reference];
      // Only the reference's part shows Wide: a mesh reference there too,
      // so it is left out, named, and the boxes are written.
      const scan = await planAndWrite(pinned(['c_scan']), {
        rowId: null,
        bodyIds: scope
      });
      expect(scan.plan).toMatchObject({
        bodyIds: [spindle, block],
        meshReferences: ['Scan'],
        refusal: null
      });
      expect(scan.step).toBe(2);
      // An exact body its part shows from Wide is written as Wide builds
      // it (#2464); the reference is still left out and named.
      const both = await planAndWrite(pinned(['c_scan', 'c_block']), {
        rowId: null,
        bodyIds: scope
      });
      expect(both.plan).toMatchObject({
        bodyIds: [spindle, block],
        meshReferences: ['Scan'],
        refusal: null
      });
      expect(both.step).toBe(2);
    });

    it('reads a pinned row the active row suppresses the reference in, building it itself (F06)', async () => {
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
      // The app's scope names the part by the body it was made from; Wide's
      // Scan is a mesh reference, so it is named and the boxes are written.
      const written = await planAndWrite(document, {
        rowId: null,
        bodyIds: [mixed.spindle, mixed.block, mixed.reference]
      });
      expect(written.plan).toMatchObject({
        bodyIds: [mixed.spindle, mixed.block],
        meshReferences: ['Scan'],
        refusal: null
      });
      expect(written.step).toBe(2);
    });

    it('reads every pinned row the scope depends on, in any workspace (F06)', async () => {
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
      // Outside Assemble no row is built for display, so the scope names
      // both parts; the plan builds Wide and Tall as the exporter does.
      const written = await planAndWrite(document, {
        rowId: null,
        bodyIds: [mixed.block, mixed.reference]
      });
      expect(written.plan.refusal).toBe(
        'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.'
      );
    });

    it('writes the bodies the pinned rows keep, and counts them (#2102)', async () => {
      // Wide hides the boxes, and the block's part shows Wide: the plan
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
      const written = await planAndWrite(document, {
        rowId: null,
        bodyIds: [mixed.spindle, mixed.block]
      });
      expect(written.plan.bodyIds).toEqual([mixed.spindle]);
      expect(written.step).toBe(1);
      expect(written.iges).toBe(1);
    });

    it("plans another row's STEP and IGES from that row (F06)", async () => {
      // Narrow (active) shows the reference alone; Wide shows the boxes
      // too. Wide's file writes the boxes and names the reference.
      const mixed = configuredMixed({
        narrow: { boxes: false, scan: true },
        wide: { boxes: true, scan: true }
      });
      const wide = await planAndWrite(mixed.document, { rowId: 'wide' });
      expect(wide.plan).toMatchObject({
        bodyIds: [mixed.spindle, mixed.block],
        meshReferences: ['Scan'],
        refusal: null,
        rowName: 'Wide'
      });
      expect(wide.step).toBe(2);
      const narrow = await planAndWrite(mixed.document, { rowId: 'narrow' });
      expect(narrow.plan.refusal).toBe(
        'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.'
      );
      // The active row's id is the document as it stands, its scope read.
      expect(narrow.plan.rowName).toBeNull();

      // A row that shows no body has nothing to export.
      const empty = configuredMixed({
        narrow: { boxes: true, scan: true },
        wide: { boxes: false, scan: false }
      });
      const nothing = await planAndWrite(empty.document, { rowId: 'wide' });
      expect(nothing.plan.refusal).toBe('Show a body before exporting.');
    });

    it('refuses a pinned row that fails to apply, never writing the active box in its place (#2464)', async () => {
      // Narrow (active) has a valid box; its part is pinned to Wide, whose
      // width references a name that does not exist. The exporter used to
      // drop the row and write Narrow's box (P2); a failed row now refuses
      // the export, naming the part, the row and why.
      const { document, box } = pinnedBox('nosuch * 2');
      const refusal =
        'Export refused: Box is shown in configuration “Wide”, which cannot be built: Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.';
      const plan = await adapter.planExactExport(document, {
        rowId: null,
        bodyIds: [box]
      });
      expect(plan).toMatchObject({ bodyIds: [], refusal });
      for (const format of ['step', 'iges'] as const)
        await expect(
          adapter.exportExact(format, document, { rowId: null, bodyIds: [box] })
        ).rejects.toThrow(refusal);
    });

    it("refuses a named export of the failed row with that row's error (P2)", async () => {
      const { document } = pinnedBox('nosuch * 2');
      const wide = await planAndWrite(document, { rowId: 'wide' });
      expect(wide.plan).toMatchObject({
        bodyIds: [],
        rowName: 'Wide',
        refusal:
          'Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.'
      });
    });

    it('treats a row id as an opaque value, newline and all (P2)', async () => {
      const rowId = 'wide\nvariant';
      const { document, box } = pinnedBox('45', rowId, false);
      const wide = await planAndWrite(document, { rowId });
      expect(wide.plan).toMatchObject({
        bodyIds: [box],
        refusal: null,
        rowName: 'Wide'
      });
      // Pinned, the part's row is read by that id too: the active row's
      // file writes the part as that row builds it (#2464).
      const pinned = pinnedBox('45', rowId);
      const active = await adapter.planExactExport(pinned.document, {
        rowId: null,
        bodyIds: [pinned.box]
      });
      expect(active).toMatchObject({ bodyIds: [pinned.box], refusal: null });
    });

    it('marks a plan read while an import source is unreachable as transient (P2)', async () => {
      // A box as STEP bytes, imported by reference: the bytes live outside
      // the document, as a cloud-backed import's do.
      let seed = createProjectDocument('Seed', user);
      seed = addPrimitiveFeature(seed, {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 4, depth: 6 }
      });
      const bytes = new TextEncoder().encode(
        await adapter.exportStep(seed, [...seed.bodyOrder])
      );
      const ref: ImportedSourceReference = {
        marker: 'openzcad-source-ref',
        version: 1,
        hashAlgorithm: 'sha256',
        checksumSha256: createHash('sha256').update(bytes).digest('hex'),
        logicalBytes: bytes.byteLength
      };
      const manager = new CommandManager(
        createProjectDocument('Referenced import', user)
      );
      manager.execute(
        commandFactories.importStep({
          name: 'Referenced STEP',
          artifactId: 'artifact_plan_transient',
          sourceName: 'referenced.step',
          stepSourceRef: ref
        })
      );
      const document = manager.document;
      // The first read fails as the browser resolver does offline or on a
      // stalled download; the source is reachable again after it.
      let reachable = false;
      const sourced = await createExactKernelAdapter({
        solveConfigurationRowSketches: solvedConfigurationRow,
        resolveSourceBytes: async () => {
          if (!reachable)
            throw new Error(
              'Import source for "referenced.step" is not in local storage and could not be fetched.'
            );
          return bytes;
        }
      });
      try {
        const offline = await sourced.planExactExport(document, {
          rowId: null
        });
        expect(offline).toMatchObject({
          bodyIds: [],
          refusal: 'Show a body before exporting.',
          transient: true
        });
        reachable = true;
        const online = await sourced.planExactExport(document, {
          rowId: null
        });
        expect(online.refusal).toBeNull();
        expect(online.bodyIds).toHaveLength(1);
        expect(online.transient).toBeUndefined();
      } finally {
        sourced.dispose();
      }
    });
  }
);
