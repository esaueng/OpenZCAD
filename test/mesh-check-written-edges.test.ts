import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';

/**
 * #2991: the mesh check took watertightness, and whether the export
 * refuses, from the solid before float32 narrowing and the binary STL / PLY
 * sanitizers, while the written file is the one after them:
 *
 * 1. A cube every facet of which loses its area at float32 makes binary STL
 *    and PLY refuse (`sanitizeBinaryStl`, `sanitizeBinaryPly`), but the
 *    check passed it with no triangles, watertight.
 * 2. A cube whose two x faces fall on one float32 plane is written as four
 *    facets sharing one diagonal, a non-manifold edge, which the check
 *    reported as watertight.
 */

const FAR = 2 ** 24;
const DEFLECTION = 0.05;
const REFUSAL = 'Mesh export tessellated to zero non-degenerate triangles.';

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

async function synced(document: ProjectDocument) {
  const derived = await adapter.syncDocument(document);
  return {
    document: { ...document, derived } as ProjectDocument,
    ids: [...derived.exportableBodyIds]
  };
}

/** Adds a 1 mm cube with its minimum corner at `corner`. */
async function withCube(
  document: ProjectDocument,
  name: string,
  corner: { x: number; y: number; z: number }
) {
  let next = addPrimitiveFeature(document, {
    name,
    bodyName: name,
    primitiveKind: 'box',
    dimensions: { width: 1, height: 1, depth: 1 }
  });
  const body = next.bodyOrder.at(-1)!;
  const origin = (await adapter.syncDocument(next)).bodyRepresentations[body]!
    .bbox.min;
  next = transformBody(next, {
    name: `${name} placed`,
    targetBodyId: body,
    translation: {
      x: corner.x - origin.x,
      y: corner.y - origin.y,
      z: corner.z - origin.z
    },
    rotationDeg: { x: 0, y: 0, z: 0 }
  }).document;
  return { document: next, body };
}

function newDocument() {
  return createProjectDocument('Far cubes', toUserId('user_2991'));
}

/** The open and non-manifold edges a binary STL holds, corners welded. */
function binaryStlEdges(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const corners = new Map<string, number>();
  const uses = new Map<string, number>();
  for (let t = 0; t < count; t += 1) {
    const ids = [0, 1, 2].map((k) => {
      const at = 84 + t * 50 + 12 + k * 12;
      const key = [0, 4, 8]
        .map((offset) => view.getFloat32(at + offset, true))
        .join(',');
      if (!corners.has(key)) corners.set(key, corners.size);
      return corners.get(key)!;
    });
    for (const [p, q] of [
      [ids[0]!, ids[1]!],
      [ids[1]!, ids[2]!],
      [ids[2]!, ids[0]!]
    ] as const) {
      const key = `${Math.min(p, q)},${Math.max(p, q)}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const values = [...uses.values()];
  return {
    triangles: count,
    boundaryEdges: values.filter((n) => n === 1).length,
    nonManifoldEdges: values.filter((n) => n > 2).length
  };
}

describe(
  'the mesh check reads edges and refusals from the written file (#2991)',
  { timeout: 180_000 },
  () => {
    it('refuses a binary STL or PLY its sanitizer leaves empty', async () => {
      const { document, ids } = await synced(
        (await withCube(newDocument(), 'Cube', { x: FAR, y: FAR, z: FAR }))
          .document
      );
      for (const format of ['stl-binary', 'ply'] as const) {
        await expect(
          adapter.exportMesh(document, ids, { format, deflection: DEFLECTION })
        ).rejects.toThrow(REFUSAL);
        // Before #2991: triangleCount 0, watertight.
        await expect(
          adapter.meshQuality(document, ids, DEFLECTION, { formats: [format] })
        ).rejects.toMatchObject({ message: REFUSAL, exportRefusal: true });
      }
      // Without formats the check is binary STL's.
      await expect(
        adapter.meshQuality(document, ids, DEFLECTION)
      ).rejects.toMatchObject({ message: REFUSAL, exportRefusal: true });
      // A package refuses when any of its files would.
      await expect(
        adapter.meshQuality(document, ids, DEFLECTION, {
          formats: ['3mf', 'ply']
        })
      ).rejects.toMatchObject({ message: REFUSAL, exportRefusal: true });
      // OBJ keeps every digit it needs (six decimals) and is written.
      const obj = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['obj']
      });
      expect(obj.triangleCount).toBe(12);
      expect(obj.watertight).toBe(true);
    });

    it('refuses only the file left empty, not one with other bodies in it', async () => {
      let document = newDocument();
      ({ document } = await withCube(document, 'Near', { x: 0, y: 0, z: 0 }));
      ({ document } = await withCube(document, 'Far', {
        x: FAR,
        y: FAR,
        z: FAR
      }));
      const built = await synced(document);
      // One file: the near cube's twelve facets are written.
      const together = await adapter.meshQuality(
        built.document,
        built.ids,
        DEFLECTION,
        { formats: ['stl-binary'] }
      );
      const file = await adapter.exportMesh(built.document, built.ids, {
        format: 'stl-binary',
        deflection: DEFLECTION
      });
      expect(binaryStlEdges(file).triangles).toBe(12);
      expect(together.triangleCount).toBe(12);
      // A file per body: the far cube's is refused.
      await expect(
        adapter.meshQuality(built.document, built.ids, DEFLECTION, {
          formats: ['stl-binary'],
          perBody: true
        })
      ).rejects.toMatchObject({ message: REFUSAL, exportRefusal: true });
    });

    it('counts the edges of the facets a binary STL keeps, at float32', async () => {
      // x = 2^24 and 2^24 + 1 mm are one float32: the cube's y and z faces
      // lose their area, and its two x faces are written on one plane.
      const { document, ids } = await synced(
        (await withCube(newDocument(), 'Cube', { x: FAR, y: 0, z: 0 })).document
      );
      const bytes = await adapter.exportMesh(document, ids, {
        format: 'stl-binary',
        deflection: DEFLECTION
      });
      const file = binaryStlEdges(bytes);
      expect(file.triangles).toBe(4);
      expect(file.nonManifoldEdges + file.boundaryEdges).toBeGreaterThan(0);

      const report = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['stl-binary']
      });
      const [body] = report.bodies;
      // Before #2991: nonManifoldEdges 0, watertight.
      expect(report.watertight).toBe(false);
      expect(body!.watertight).toBe(false);
      expect([body!.nonManifoldEdges, body!.boundaryEdges]).toEqual([
        file.nonManifoldEdges,
        file.boundaryEdges
      ]);
      expect(report.triangleCount).toBe(4);
      // The same edges at an explicit angle, from the writers' rebuild.
      const angled = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['stl-binary'],
        angularTolerance: 0.5
      });
      expect(angled.watertight).toBe(false);
      // A file that keeps every digit (ASCII STL of one solid) is closed.
      const ascii = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['stl-ascii']
      });
      expect(ascii.watertight).toBe(true);
      expect(ascii.bodies[0]!.nonManifoldEdges).toBe(0);
      expect(ascii.bodies[0]!.boundaryEdges).toBe(0);
      // A package is as open as its worst file.
      const both = await adapter.meshQuality(document, ids, DEFLECTION, {
        formats: ['stl-ascii', 'stl-binary']
      });
      expect(both.watertight).toBe(false);
    });
  }
);
