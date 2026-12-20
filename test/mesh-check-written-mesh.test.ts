import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  importMeshBody,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { parseStl } from '@openzcad/io-stl';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { exportedModel } from './support/three-mf-export';

/**
 * #2926: the mesh export check measures the mesh each file holds. Three
 * places it measured another one:
 *
 * 1. OBJ, PLY and glTF are written face by face (Remus `tessellate`), not
 *    from the shared-edge mesh STL and 3MF write.
 * 2. An STL with a mesh reference narrowed its solids to float32 before
 *    placing them, the check after.
 * 3. Triangles were counted at float32 for every format, though the text
 *    formats keep more digits and OBJ keeps every triangle.
 */

type Vec = [number, number, number];
type MeshFormat = 'stl-binary' | 'stl-ascii' | '3mf' | 'obj' | 'ply' | 'glb';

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

function objTriangles(bytes: Uint8Array): Vec[][] {
  const vertices: Vec[] = [];
  const triangles: Vec[][] = [];
  for (const line of new TextDecoder().decode(bytes).split('\n')) {
    const [kind, ...rest] = line.trim().split(/\s+/);
    if (kind === 'v') vertices.push(rest.slice(0, 3).map(Number) as Vec);
    if (kind === 'f')
      triangles.push(
        rest.map((entry) => vertices[Number(entry.split('/')[0]) - 1]!)
      );
  }
  return triangles;
}

function stlTriangles(bytes: Uint8Array): Vec[][] {
  const { vertices } = parseStl(bytes.slice().buffer, 'check.stl');
  return Array.from({ length: vertices.length / 9 }, (_, t) =>
    [0, 1, 2].map(
      (k) => [0, 1, 2].map((axis) => vertices[t * 9 + k * 3 + axis]!) as Vec
    )
  );
}

/** Triangles each written file holds, read from the file itself. */
function writtenTriangleCount(format: MeshFormat, bytes: Uint8Array): number {
  const text = () => new TextDecoder().decode(bytes);
  switch (format) {
    case 'stl-binary':
      return new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      ).getUint32(80, true);
    case 'stl-ascii':
      return text().match(/^\s*facet normal/gm)?.length ?? 0;
    case 'obj':
      return text().match(/^f /gm)?.length ?? 0;
    case '3mf':
      return exportedModel(bytes).match(/<triangle\b/g)?.length ?? 0;
    case 'ply':
      return Number(/element face (\d+)/.exec(text())![1]);
    case 'glb': {
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      const json = JSON.parse(
        new TextDecoder().decode(
          bytes.subarray(20, 20 + view.getUint32(12, true))
        )
      ) as {
        meshes: { primitives: { indices: number }[] }[];
        accessors: { count: number }[];
      };
      return json.meshes
        .flatMap((mesh) => mesh.primitives)
        .reduce(
          (sum, primitive) =>
            sum + json.accessors[primitive.indices]!.count / 3,
          0
        );
    }
  }
}

/**
 * A radius-10 mm, 5 mm tall cylinder cross-drilled by a radius-2 mm hole
 * along x at z = 2.5. #2926's repro drilled at z = 2, where the bore touches
 * the bottom cap along a line: a zero-thickness result Remus refuses since
 * v2026.2.17 (esaueng/remus#2383, #2385). At z = 2.5 the written OBJ is still
 * more than a millimetre off at 0.1 mm, so the check is held to the file.
 */
async function crossDrilledCylinder() {
  let document = createProjectDocument('Drilled', toUserId('user_2926'));
  document = addPrimitiveFeature(document, {
    name: 'Puck',
    primitiveKind: 'cylinder',
    dimensions: { radius: 10, height: 5 }
  });
  const puck = document.bodyOrder.at(-1)!;
  document = addPrimitiveFeature(document, {
    name: 'Drill',
    primitiveKind: 'cylinder',
    dimensions: { radius: 2, height: 40 }
  });
  document = transformBody(document, {
    name: 'Along x',
    targetBodyId: document.bodyOrder.at(-1)!,
    translation: { x: -20, y: 0, z: 2.5 },
    rotationDeg: { x: 0, y: 90, z: 0 }
  }).document;
  const cut = booleanBodies(document, {
    name: 'Cross drill',
    operation: 'subtract',
    targetBodyIds: [puck, document.bodyOrder.at(-1)!]
  });
  const built = await synced(cut.document);
  const box = built.derived.bodyRepresentations[cut.bodyId]!.bbox;
  expect([box.min.x, box.min.z, box.max.x, box.max.z]).toEqual([-10, 0, 10, 5]);
  return built;
}

/**
 * The distance, in millimetres, from `p` to the drilled cylinder's
 * boundary, worked out from its four faces alone: the side (r = 10, holed
 * where the drill leaves it), the bore (r = 2 about z = 2.5, inside r = 10),
 * and the two caps. A face's own distance is never less, so this is a
 * lower bound on what the check measures for a point of the written mesh.
 */
const RIM: Vec[] = [];
for (let i = 0; i < 20_000; i += 1) {
  const phi = (i / 20_000) * 2 * Math.PI;
  const y = 2 * Math.cos(phi);
  const z = 2.5 + 2 * Math.sin(phi);
  const x = Math.sqrt(100 - y * y);
  RIM.push([x, y, z], [-x, y, z]);
}
function drilledBoundaryDistance([x, y, z]: Vec): number {
  const rim = () =>
    Math.min(...RIM.map((q) => Math.hypot(x - q[0], y - q[1], z - q[2])));
  const rho = Math.hypot(x, y);
  const onSideY = (y / (rho || 1)) * 10;
  const zOnSide = Math.min(Math.max(z, 0), 5);
  const side =
    onSideY ** 2 + (zOnSide - 2.5) ** 2 >= 4
      ? Math.hypot(rho - 10, z - zOnSide)
      : rim();
  const bore = Math.hypot(y, z - 2.5);
  const onBoreY = (y / (bore || 1)) * 2;
  const boreFace =
    Math.abs(x) <= Math.sqrt(100 - onBoreY ** 2) ? Math.abs(bore - 2) : rim();
  const cap = (h: number) =>
    rho <= 10 ? Math.abs(z - h) : Math.hypot(rho - 10, z - h);
  return Math.min(side, boreFace, cap(0), cap(5));
}

describe(
  'the mesh check measures the mesh each file writes (#2926)',
  { timeout: 180_000 },
  () => {
    it('measures the per-face mesh OBJ, PLY and glTF write', async () => {
      const { document, ids } = await crossDrilledCylinder();
      const LIMIT = 0.1;
      const obj = await adapter.exportMesh(document, ids, {
        format: 'obj',
        deflection: LIMIT
      });
      // The OBJ file's own deviation, at the points the check samples
      // (corners, and on curved faces centroids and edge midpoints).
      const triangles = objTriangles(obj);
      let fileWorst = 0;
      for (const [a, b, c] of triangles) {
        const mid = (...points: Vec[]) =>
          [0, 1, 2].map(
            (k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length
          ) as Vec;
        for (const point of [
          a!,
          b!,
          c!,
          mid(a!, b!, c!),
          mid(a!, b!),
          mid(b!, c!),
          mid(c!, a!)
        ])
          fileWorst = Math.max(fileWorst, drilledBoundaryDistance(point));
      }
      // The file really is more than a millimetre off at 0.1 mm.
      expect(fileWorst).toBeGreaterThan(1);

      const check = await adapter.meshQuality(document, ids, LIMIT, {
        formats: ['obj']
      });
      // Before #2926 the check measured the grouped mesh: 0.093 mm.
      expect(check.maxDeviation).toBeGreaterThanOrEqual(fileWorst - 1e-6);
      expect(Math.abs(check.maxDeviation - fileWorst)).toBeLessThan(1e-3);
      expect(check.triangleCount).toBe(triangles.length);

      // PLY and glTF write the same per-face mesh at float32.
      for (const format of ['ply', 'glb'] as const) {
        const report = await adapter.meshQuality(document, ids, LIMIT, {
          formats: [format]
        });
        expect(Math.abs(report.maxDeviation - fileWorst)).toBeLessThan(1e-3);
        const bytes = await adapter.exportMesh(document, ids, {
          format,
          deflection: LIMIT
        });
        expect(report.triangleCount).toBe(writtenTriangleCount(format, bytes));
      }

      // STL and 3MF write the grouped mesh, within the limit; a package
      // with an OBJ in it is as far off as the OBJ.
      for (const format of ['stl-binary', '3mf'] as const) {
        const report = await adapter.meshQuality(document, ids, LIMIT, {
          formats: [format]
        });
        expect(report.maxDeviation).toBeLessThan(LIMIT);
        const bytes = await adapter.exportMesh(document, ids, {
          format,
          deflection: LIMIT
        });
        expect(report.triangleCount).toBe(writtenTriangleCount(format, bytes));
      }
      const both = await adapter.meshQuality(document, ids, LIMIT, {
        formats: ['3mf', 'obj']
      });
      expect(both.maxDeviation).toBe(check.maxDeviation);
      // Each format's own figures, in request order, as its file holds them.
      const threeMf = await adapter.meshQuality(document, ids, LIMIT, {
        formats: ['3mf']
      });
      expect(both.formats).toEqual([
        {
          maxDeviation: threeMf.maxDeviation,
          triangleCount: threeMf.triangleCount,
          sampled: false
        },
        {
          maxDeviation: check.maxDeviation,
          triangleCount: triangles.length,
          sampled: false
        }
      ]);
      expect(both.triangleCount).toBe(threeMf.triangleCount);
      // Without formats, no breakdown: the report is binary STL's.
      expect(
        (await adapter.meshQuality(document, ids, LIMIT)).formats
      ).toBeUndefined();
    });

    it('places an STL’s solids before narrowing them beside a mesh reference', async () => {
      // A 1 mm cube whose faces sit at x = 2^24 and 2^24 + 1 mm, which a
      // rigid joint places back at the origin, written in one STL with an
      // imported mesh reference. 2^24 + 1 has no float32, so narrowing
      // before placing wrote the far face at x = 0 too: a flat box.
      const FAR = 2 ** 24;
      const imported = importMeshBody(
        createProjectDocument('Far cube', toUserId('user_2926')),
        {
          name: 'Scan',
          artifactId: 'artifact_far_cube',
          sourceName: 'scan.stl',
          ...coincidentBoxSoup()
        }
      );
      let document = addPrimitiveFeature(imported.document, {
        name: 'Cube',
        bodyName: 'Cube',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      });
      const scan = imported.bodyId;
      const cubeAt = document.bodyOrder.find((id) => id !== scan)!;
      const origin = (await synced(document)).derived.bodyRepresentations[
        cubeAt
      ]!.bbox.min;
      const moved = transformBody(document, {
        name: 'Far out',
        targetBodyId: cubeAt,
        translation: { x: FAR - origin.x, y: -origin.y, z: -origin.z },
        rotationDeg: { x: 0, y: 0, z: 0 }
      });
      document = moved.document;
      const cube: BodyId = moved.bodyId;
      document = addAssemblyComponents(document, {
        components: [
          { componentId: 'c_scan', name: 'Scan', bodyId: scan, grounded: true },
          { componentId: 'c_cube', name: 'Cube', bodyId: cube, grounded: false }
        ]
      });
      const frame = (x: number) => ({
        origin: { x, y: 0, z: 0 },
        zAxis: { x: 0, y: 0, z: 1 },
        xAxis: { x: 1, y: 0, z: 0 }
      });
      document = addAssemblyJoint(document, {
        joint: {
          id: 'j_home',
          name: 'Home',
          kind: 'rigid',
          parent: { componentId: 'c_scan', frame: frame(0) },
          child: { componentId: 'c_cube', frame: frame(FAR) },
          values: [],
          limits: []
        }
      });
      const built = await synced(document);
      expect(built.derived.bodyRepresentations[scan]?.meshReference).toBe(true);
      const local = built.derived.bodyRepresentations[cube]!.bbox;
      expect([local.min.x, local.max.x]).toEqual([FAR, FAR + 1]);

      for (const format of ['stl-binary', 'stl-ascii'] as const) {
        const bytes = await adapter.exportMesh(built.document, [scan, cube], {
          format,
          deflection: 0.05
        });
        const scanCount = coincidentBoxSoup().indices.length / 3;
        const all = stlTriangles(bytes);
        // The cube's facets follow the scan's, placed at the origin.
        const facets = all.slice(scanCount);
        const xs = facets.flat().map((p) => p[0]);
        expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 1]);
        // Every written corner on the cube's faces: the file's deviation.
        const off = Math.max(
          ...facets
            .flat()
            .map((p) =>
              Math.min(
                ...p.map((value) =>
                  Math.min(Math.abs(value), Math.abs(value - 1))
                )
              )
            )
        );
        expect(off).toBe(0);

        const report = await adapter.meshQuality(
          built.document,
          [scan, cube],
          0.05,
          { formats: [format] }
        );
        const checked = report.bodies.find((body) => body.bodyId === cube)!;
        expect(checked.maxDeviation).toBe(off);
        // A file with a mesh reference keeps every facet it is given, the
        // reference's own included.
        expect(checked.triangleCount).toBe(facets.length);
        expect(
          report.bodies.find((body) => body.bodyId === scan)!.triangleCount
        ).toBe(scanCount);
        expect(report.triangleCount).toBe(all.length);
        // #2367: a mesh reference has no exact solid to clash, so its pair
        // is unknown, never left out as if proven apart.
        expect(report.overlaps).toEqual([
          { a: scan, b: cube, kind: 'unknown', volume: null }
        ]);
      }
    });

    it('counts the triangles each format keeps at its own precision', async () => {
      // One 1 mm cube from x = 2^24 to 2^24 + 1 mm: at float32 both x
      // faces fall on 2^24, so eight of its twelve triangles lose their
      // area there, but not in a file that keeps more digits.
      const FAR = 2 ** 24;
      let document = addPrimitiveFeature(
        createProjectDocument('Far cube', toUserId('user_2926')),
        {
          name: 'Cube',
          bodyName: 'Cube',
          primitiveKind: 'box',
          dimensions: { width: 1, height: 1, depth: 1 }
        }
      );
      const at = document.bodyOrder.at(-1)!;
      const origin = (await synced(document)).derived.bodyRepresentations[at]!
        .bbox.min;
      document = transformBody(document, {
        name: 'Far out',
        targetBodyId: at,
        translation: { x: FAR - origin.x, y: -origin.y, z: -origin.z },
        rotationDeg: { x: 0, y: 0, z: 0 }
      }).document;
      const { document: far, ids } = await synced(document);
      const expected: Record<MeshFormat, number> = {
        'stl-ascii': 12,
        '3mf': 12,
        obj: 12,
        glb: 12,
        'stl-binary': 4,
        ply: 4
      };
      for (const format of Object.keys(expected) as MeshFormat[]) {
        const bytes = await adapter.exportMesh(far, ids, {
          format,
          deflection: 0.05
        });
        const report = await adapter.meshQuality(far, ids, 0.05, {
          formats: [format]
        });
        expect([format, writtenTriangleCount(format, bytes)]).toEqual([
          format,
          expected[format]
        ]);
        expect([format, report.triangleCount]).toEqual([
          format,
          expected[format]
        ]);
      }
      // A package counts its first format's file, the export's own.
      const pkg = await adapter.meshQuality(far, ids, 0.05, {
        formats: ['3mf', 'stl-binary']
      });
      expect(pkg.triangleCount).toBe(12);
    });
  }
);
