import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { parseStl } from '@openzcad/io-stl';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { exportedModel } from './support/three-mf-export';

/**
 * #2946: with an explicit facet angle the mesh writers are handed solids
 * re-made from the mesh at that angle (`angularExportSolids`, Remus
 * `importIndexedMesh`), which welds near corners and drops the triangles
 * left without area. The check measured the mesh before that rebuild, so
 * it could pass what the export refuses, and count triangles the file does
 * not hold.
 */

type MeshFormat = 'stl-binary' | 'stl-ascii' | '3mf' | 'obj' | 'ply';
const FORMATS: MeshFormat[] = ['stl-binary', 'stl-ascii', '3mf', 'obj', 'ply'];
const ANGLE = 0.1;
const DEFLECTION = 0.05;

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

async function synced(document: ProjectDocument) {
  const derived = await adapter.syncDocument(document);
  return {
    document: { ...document, derived } as ProjectDocument,
    ids: [...derived.exportableBodyIds],
    derived
  };
}

/** Triangles the written file holds, read from the file itself. */
function writtenTriangleCount(format: MeshFormat, bytes: Uint8Array): number {
  const text = () => new TextDecoder().decode(bytes);
  switch (format) {
    case 'stl-binary':
      return parseStl(bytes.slice().buffer, 'check.stl').vertices.length / 9;
    case 'stl-ascii':
      return text().match(/^\s*facet normal/gm)?.length ?? 0;
    case 'obj':
      return text().match(/^f /gm)?.length ?? 0;
    case '3mf':
      return exportedModel(bytes).match(/<triangle\b/g)?.length ?? 0;
    case 'ply':
      return Number(/element face (\d+)/.exec(text())![1]);
  }
}

/** A file's triangles, or the refusal that stopped it. */
interface Outcome {
  triangles?: number;
  refused?: string;
  exportRefusal?: boolean;
  watertight?: boolean;
  maxDeviation?: number;
}

/** The export's outcome and the check's, for one format. */
async function both(
  document: ProjectDocument,
  ids: ProjectDocument['bodyOrder'],
  format: MeshFormat
): Promise<{ exported: Outcome; checked: Outcome }> {
  const request = { units: 'inch' as const, angularTolerance: ANGLE };
  const exported = await adapter
    .exportMesh(document, ids, { format, deflection: DEFLECTION, ...request })
    .then(
      (bytes) => ({ triangles: writtenTriangleCount(format, bytes) }),
      (error: Error) => ({ refused: error.message })
    );
  const checked = await adapter
    .meshQuality(document, ids, DEFLECTION, { formats: [format], ...request })
    .then(
      (report) => ({
        triangles: report.triangleCount,
        watertight: report.watertight,
        maxDeviation: report.maxDeviation
      }),
      (error: Error & { exportRefusal?: boolean }) => ({
        refused: error.message,
        exportRefusal: error.exportRefusal
      })
    );
  return { exported, checked };
}

describe(
  'the mesh check runs the writers’ rebuild at an explicit angle (#2946)',
  { timeout: 180_000 },
  () => {
    it('refuses, as the export does, a sliver the rebuild welds away', async () => {
      // #2946's repro: a 0.000002 × 1 × 1 mm box, written in inches at
      // 0.05 mm and 0.1 rad. Its 2 µm (0.08 µin) thickness is below the
      // mesh import's weld, so no triangle keeps an area.
      const { document, ids } = await synced(
        addPrimitiveFeature(
          createProjectDocument('Sliver', toUserId('user_2946')),
          {
            name: 'Sliver',
            bodyName: 'Sliver',
            primitiveKind: 'box',
            dimensions: { width: 0.000002, height: 1, depth: 1 }
          }
        )
      );
      for (const format of FORMATS) {
        const { exported, checked } = await both(document, ids, format);
        expect([format, exported.triangles]).toEqual([format, undefined]);
        expect(exported.refused).toMatch(/no valid triangles in mesh/);
        // The export's refusal is the check's answer, marked as such.
        expect([format, checked]).toEqual([
          format,
          { refused: exported.refused, exportRefusal: true }
        ]);
      }
      // Without an angle there is no rebuild, and the check still measures.
      const plain = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['obj'],
        units: 'inch'
      });
      expect(plain.bodies).toHaveLength(1);
    });

    it('counts the triangles the rebuild keeps, as each file holds them', async () => {
      // A cone whose 2 µm top radius is below the mesh import's weld in
      // inches: the rebuild welds the top ring to a point and drops the
      // triangles left without area there, and keeps the rest.
      const { document, ids } = await synced(
        addPrimitiveFeature(
          createProjectDocument('Point', toUserId('user_2946')),
          {
            name: 'Cone',
            bodyName: 'Cone',
            primitiveKind: 'cone',
            dimensions: { bottomRadius: 1, topRadius: 0.000002, height: 1 }
          }
        )
      );
      for (const format of FORMATS) {
        const { exported, checked } = await both(document, ids, format);
        expect([format, exported.refused]).toEqual([format, undefined]);
        expect([format, checked.triangles]).toEqual([
          format,
          exported.triangles
        ]);
        expect([format, checked.watertight]).toEqual([format, true]);
        expect(checked.maxDeviation).toBeLessThan(DEFLECTION);
      }
      // In millimetres the top ring is wider than the weld and every
      // triangle survives: the inch rebuild dropped some.
      const millimetres = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['stl-ascii'],
        units: 'mm',
        angularTolerance: ANGLE
      });
      const ascii = await both(document, ids, 'stl-ascii');
      expect(ascii.checked.triangles).toBeLessThan(millimetres.triangleCount);
    });

    it('measures each rebuilt triangle against the face it came from', async () => {
      // A 30 × 30 × 1 mm plate with a 4 mm hole, its bottom at z = 2^24 mm:
      // float32 puts its top facets on the bottom plane, 1 mm off the top
      // face. The rebuild hands the triangles back in another order; each
      // is still measured against its own face, not the nearest one.
      let document = addPrimitiveFeature(
        createProjectDocument('Far plate', toUserId('user_2946')),
        {
          name: 'Plate',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 30, depth: 1 }
        }
      );
      const plate = document.bodyOrder.at(-1)!;
      document = addPrimitiveFeature(document, {
        name: 'Drill',
        primitiveKind: 'cylinder',
        dimensions: { radius: 2, height: 10 }
      });
      const drill = document.bodyOrder.at(-1)!;
      let boxes = (await synced(document)).derived.bodyRepresentations;
      const [p, d] = [boxes[plate]!.bbox, boxes[drill]!.bbox];
      document = transformBody(document, {
        name: 'Centre',
        targetBodyId: drill,
        translation: {
          x: (p.min.x + p.max.x - d.min.x - d.max.x) / 2,
          y: (p.min.y + p.max.y - d.min.y - d.max.y) / 2,
          z: p.min.z - 3 - d.min.z
        },
        rotationDeg: { x: 0, y: 0, z: 0 }
      }).document;
      const cut = booleanBodies(document, {
        name: 'Hole',
        operation: 'subtract',
        targetBodyIds: [plate, drill]
      });
      boxes = (await synced(cut.document)).derived.bodyRepresentations;
      const at = boxes[cut.bodyId]!.bbox.min;
      const { document: far, ids } = await synced(
        transformBody(cut.document, {
          name: 'Far',
          targetBodyId: cut.bodyId,
          translation: { x: -at.x, y: -at.y, z: 2 ** 24 - at.z },
          rotationDeg: { x: 0, y: 0, z: 0 }
        }).document
      );
      for (const format of ['stl-binary', 'ply'] as const) {
        const report = await adapter.meshQuality(far, ids, DEFLECTION, {
          formats: [format],
          angularTolerance: ANGLE
        });
        expect([format, report.maxDeviation]).toEqual([
          format,
          expect.closeTo(1, 6)
        ]);
      }
    });
  }
);
