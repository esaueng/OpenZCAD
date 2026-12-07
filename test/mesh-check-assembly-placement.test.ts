import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  solveAssembly,
  toUserId,
  transformToMatrix4,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { exportedModel } from './support/three-mf-export';

/**
 * #2498: the printability check measures the mesh the file holds. A part an
 * assembly joint places is written posed (AS04), so the check measures it
 * posed too: at a quarter of a kilometre the float32 corners a centimetre
 * file stores miss the tilted plate's faces by about 0.01 mm, which the
 * check measured as 0.0000006 mm on the unplaced part.
 */

const LIMIT = 0.01;
const FAR = { x: 250_000, y: -180_000, z: 90_000 };

type Vec = [number, number, number];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

/**
 * A grounded base at the origin and a 20 × 10 × 5 plate a rigid joint
 * places far away and tilted. The plate's six faces, where the assembly put
 * them, in millimetres: each a unit normal and a point on it.
 */
async function farPlacedPlate() {
  let document = createProjectDocument('Far plate', toUserId('user_2498'));
  for (const [name, dimensions] of [
    ['Base', { width: 10, height: 10, depth: 10 }],
    ['Plate', { width: 20, height: 10, depth: 5 }]
  ] as const)
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions
    });
  const [base, plate] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_base', name: 'Base', bodyId: base, grounded: true },
      { componentId: 'c_plate', name: 'Plate', bodyId: plate, grounded: false }
    ]
  });
  const zAxis = unit([0.31, -0.47, 0.83]);
  const xAxis = unit(cross([0, 1, 0], zAxis));
  document = addAssemblyJoint(document, {
    joint: {
      id: 'j_far',
      name: 'Far',
      kind: 'rigid',
      parent: {
        componentId: 'c_base',
        frame: {
          origin: FAR,
          zAxis: { x: zAxis[0], y: zAxis[1], z: zAxis[2] },
          xAxis: { x: xAxis[0], y: xAxis[1], z: xAxis[2] }
        }
      },
      child: {
        componentId: 'c_plate',
        frame: {
          origin: { x: 0, y: 0, z: 0 },
          zAxis: { x: 0, y: 0, z: 1 },
          xAxis: { x: 1, y: 0, z: 0 }
        }
      },
      values: [],
      limits: []
    }
  });
  const derived = await adapter.syncDocument(document);
  const synced: ProjectDocument = { ...document, derived };
  // Column-major: the plate's modelled box carried where the joint put it.
  const pose = transformToMatrix4(
    solveAssembly(document.assembly!).poses.get('c_plate')!
  );
  const axis = (c: number): Vec => [
    pose[4 * c]!,
    pose[4 * c + 1]!,
    pose[4 * c + 2]!
  ];
  const origin: Vec = [pose[12]!, pose[13]!, pose[14]!];
  // Back into the plate's own frame, where its faces are the box's.
  const toLocal = (p: Vec): Vec =>
    [0, 1, 2].map((c) => dot(axis(c), sub(p, origin))) as Vec;
  const box = derived.bodyRepresentations[plate]!.bbox;
  const min: Vec = [box.min.x, box.min.y, box.min.z];
  const max: Vec = [box.max.x, box.max.y, box.max.z];
  // The plate really is out there, tilted.
  expect(origin[0]).toBeCloseTo(FAR.x, 6);
  expect(Math.abs(axis(2)[2])).toBeLessThan(0.9);
  return {
    document: synced,
    ids: [...derived.exportableBodyIds],
    plate,
    face: { toLocal, min, max }
  };
}

interface PlateFaces {
  toLocal(p: Vec): Vec;
  min: Vec;
  max: Vec;
}

/**
 * The largest distance, in millimetres, of a written triangle's corners
 * from the plate face it lies on, as the check measures it: to the bounded
 * face, over every triangle out at the plate. `scale` takes the file's unit
 * to millimetres. Each triangle's face is the box side its normal points
 * along, in the plate's own frame.
 */
function writtenDeviation(
  triangles: Vec[][],
  faces: PlateFaces,
  scale: number
): { worst: number; count: number } {
  let worst = 0;
  let count = 0;
  for (const corners of triangles) {
    const mm = corners.map((p) => p.map((v) => v * scale) as Vec);
    if (mm.some((p) => Math.abs(p[0]) < 1000)) continue;
    count += 1;
    const local = mm.map((p) => faces.toLocal(p));
    const normal = cross(sub(local[1]!, local[0]!), sub(local[2]!, local[0]!));
    const c = [0, 1, 2].reduce((best, k) =>
      Math.abs(normal[k]!) > Math.abs(normal[best]!) ? k : best
    );
    const side = normal[c]! > 0 ? faces.max[c]! : faces.min[c]!;
    for (const p of local) {
      const nearest = p.map((v, k) =>
        k === c ? side : Math.min(Math.max(v, faces.min[k]!), faces.max[k]!)
      ) as Vec;
      worst = Math.max(worst, Math.hypot(...sub(p, nearest)));
    }
  }
  return { worst, count };
}

function binaryStlTriangles(bytes: Uint8Array): Vec[][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const facets = view.getUint32(80, true);
  return Array.from({ length: facets }, (_, facet) =>
    [0, 1, 2].map((k) => {
      const at = 84 + facet * 50 + 12 + k * 12;
      return [0, 4, 8].map((o) => view.getFloat32(at + o, true)) as Vec;
    })
  );
}

function objTriangles(text: string): Vec[][] {
  const vertices: Vec[] = [];
  const triangles: Vec[][] = [];
  for (const line of text.split('\n')) {
    const [kind, ...rest] = line.trim().split(/\s+/);
    if (kind === 'v') vertices.push(rest.slice(0, 3).map(Number) as Vec);
    if (kind === 'f')
      triangles.push(
        rest.map((entry) => vertices[Number(entry.split('/')[0]) - 1]!)
      );
  }
  return triangles;
}

function threeMfTriangles(bytes: Uint8Array): Vec[][] {
  const xml = exportedModel(bytes);
  const triangles: Vec[][] = [];
  for (const mesh of xml.matchAll(/<mesh>([\s\S]*?)<\/mesh>/g)) {
    const vertices = [...mesh[1]!.matchAll(/<vertex\b([^>]*)\/>/g)].map(
      (vertex) =>
        ['x', 'y', 'z'].map((axis) =>
          Number(new RegExp(`\\b${axis}="([^"]+)"`).exec(vertex[1]!)![1])
        ) as Vec
    );
    for (const triangle of mesh[1]!.matchAll(/<triangle\b([^>]*)\/>/g))
      triangles.push(
        ['v1', 'v2', 'v3'].map(
          (key) =>
            vertices[
              Number(new RegExp(`\\b${key}="([^"]+)"`).exec(triangle[1]!)![1])
            ]!
        )
      );
  }
  return triangles;
}

describe(
  'the mesh check measures assembly parts as placed (#2498)',
  { timeout: 120_000 },
  () => {
    it('reports the deviation of the facets the centimetre STL writes', async () => {
      const { document, ids, plate, face } = await farPlacedPlate();
      const report = await adapter.meshQuality(document, ids, LIMIT, {
        units: 'cm'
      });
      const checked = report.bodies.find((body) => body.bodyId === plate)!;
      expect(checked.watertight).toBe(true);

      const bytes = await adapter.exportMesh(document, ids, {
        format: 'stl-binary',
        deflection: LIMIT,
        units: 'cm'
      });
      const triangles = binaryStlTriangles(bytes);
      const written = writtenDeviation(triangles, face, 10);
      // Every plate facet is in the file, and the file's facets are the ones
      // the check counted.
      expect(written.count).toBe(checked.triangleCount);
      expect(triangles).toHaveLength(report.triangleCount);
      // float32 at a quarter of a kilometre: a deviation the check must see.
      expect(written.worst).toBeGreaterThan(1e-3);
      expect(Math.abs(checked.maxDeviation - written.worst)).toBeLessThan(1e-6);
      expect(report.maxDeviation).toBe(checked.maxDeviation);
    });

    it('measures the mesh 3MF and OBJ write in that unit too', async () => {
      const { document, ids, plate, face } = await farPlacedPlate();
      const report = await adapter.meshQuality(document, ids, LIMIT, {
        units: 'cm'
      });
      const checked = report.bodies.find((body) => body.bodyId === plate)!;
      const threeMf = await adapter.exportMesh(document, ids, {
        format: '3mf',
        deflection: LIMIT,
        units: 'cm'
      });
      const obj = await adapter.exportMesh(document, ids, {
        format: 'obj',
        deflection: LIMIT,
        units: 'cm'
      });
      for (const triangles of [
        threeMfTriangles(threeMf),
        objTriangles(new TextDecoder().decode(obj))
      ]) {
        const written = writtenDeviation(triangles, face, 10);
        // The plate's facets are written posed, out at the plate, and every
        // one the check counted is there.
        expect(written.count).toBe(checked.triangleCount);
        // Their text keeps more digits than the float32 the check measures
        // (STL's), so they sit closer to the faces: the check bounds them.
        expect(written.worst).toBeGreaterThan(0);
        expect(written.worst).toBeLessThanOrEqual(checked.maxDeviation);
      }
    });
  }
);
