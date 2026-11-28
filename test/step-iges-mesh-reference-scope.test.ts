import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  getParameterHiddenBodyIds,
  importMeshBody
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
  exportScopeBodies,
  exportScopeBodyName
} from '../apps/web/src/lib/modelExportScope';
import {
  exactExportScope,
  exactRowExportBodies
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
