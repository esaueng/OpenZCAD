import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  standardPartBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  millimetresPerUnit,
  toUserId,
  type BodyRepresentation,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import { uniformScaleMatrix } from '../packages/kernel-adapter/src/exact-math';
import {
  millimetreDisplayMesh,
  millimetreVolume
} from '../packages/kernel-adapter/src/millimetre-measurement';
import { MEASUREMENT_DEFLECTION } from '../packages/kernel-adapter/src/measurement-deflection';
import {
  groupedDisplayMesh,
  ownedMeshFaceOffsets,
  ownedMeshPositions
} from '../packages/kernel-adapter/src/owned-mesh-output';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';

/**
 * Remus meshes a modelled thread scaled into metres into many times the
 * triangles it uses in millimetres at the same relative chord (and measures
 * its volume far more slowly; esaueng/remus#2140). A STEP import is scaled
 * into the document's units, so the same file cost a metre document about
 * fourteen times the triangles of a millimetre one. Bodies are now meshed
 * and measured through a millimetre copy.
 */

const M = 1e-3;
const INCH = 1 / 25.4;

describe('a modelled thread imported into non-millimetre documents', () => {
  let step: Uint8Array;
  const imported = new Map<UnitSystem, BodyRepresentation>();

  beforeAll(async () => {
    const maker = await createExactKernelAdapter();
    try {
      const document = standardPartBody(
        createProjectDocument('Screw', toUserId('user_mm_measure'), 'mm'),
        {
          name: 'Screw',
          partKind: 'screw',
          system: 'iso',
          size: 'M6',
          length: 20,
          origin: { x: 0, y: 0, z: 0 },
          axis: { x: 0, y: 0, z: 1 },
          xDirection: { x: 1, y: 0, z: 0 }
        }
      ).document;
      await maker.syncDocument(document);
      step = new TextEncoder().encode(
        await maker.exportStep(document, [document.bodyOrder.at(-1)!])
      );
    } finally {
      maker.dispose();
    }
    for (const units of ['mm', 'inch', 'm'] as const) {
      const adapter = await createExactKernelAdapter({
        resolveSourceBytes: async () => step
      });
      try {
        const manager = new CommandManager({
          ...createProjectDocument('Import', toUserId('user_mm_measure')),
          units
        });
        manager.execute(
          commandFactories.importStep({
            name: 'Screw',
            artifactId: 'artifact_mm_measure',
            sourceName: 'screw.step',
            stepSourceRef: {
              marker: 'openzcad-source-ref',
              version: 1,
              hashAlgorithm: 'sha256',
              checksumSha256: createHash('sha256').update(step).digest('hex'),
              logicalBytes: step.byteLength
            }
          })
        );
        const derived = await adapter.syncDocument(manager.document);
        expect(derived.warnings).toEqual([]);
        const bodies = Object.values(derived.bodyRepresentations);
        expect(bodies).toHaveLength(1);
        imported.set(units, bodies[0]!);
      } finally {
        adapter.dispose();
      }
    }
  }, 300_000);

  const triangles = (body: BodyRepresentation) => body.mesh.indices.length / 3;

  it('meshes an inch document exactly as a millimetre one', () => {
    const mm = imported.get('mm')!;
    const inch = imported.get('inch')!;
    // Before: 182,166 triangles against 112,098.
    expect(triangles(inch)).toBe(triangles(mm));
    expect(inch.topology!.faces).toHaveLength(mm.topology!.faces.length);
    expect(inch.volume / INCH ** 3).toBeCloseTo(mm.volume, 9);
  });

  it('meshes a metre document exactly as a millimetre one', () => {
    const mm = imported.get('mm')!;
    const metre = imported.get('m')!;
    // Before S1: 1,584,946 triangles against 112,098. Before the display
    // chord floor was anchored to millimetres: 91,646, because the floor was
    // 1e-5 document units (10 µm here).
    expect(triangles(metre)).toBe(triangles(mm));
    expect(metre.topology!.faces).toHaveLength(mm.topology!.faces.length);
    expect(metre.volume / M ** 3).toBeCloseTo(mm.volume, 9);
    expect(metre.bbox.max.z - metre.bbox.min.z).toBeCloseTo(
      (mm.bbox.max.z - mm.bbox.min.z) * M,
      9
    );
  });
});

describe('millimetre measurement helpers', () => {
  it('scale a millimetre copy’s mesh and volume back into document units', () => {
    const kernel = new RemusKernel();
    try {
      const mm = kernel.makeCylinder(3, 10);
      const solid = kernel.copyAndTransformSolid(mm, uniformScaleMatrix(M));
      const before = kernel.getSolidFaces(solid).length;
      // Measured in a scratch kernel: a copy made in this one would leave
      // retired slots in every persisted session snapshot.
      const snapshot = kernel.snapshot();

      const mesh = millimetreDisplayMesh(kernel, solid, 0.01 * M, 0.06, M)!;
      const reference = groupedDisplayMesh(kernel, mm, 0.01, 0.06);
      const expected = ownedMeshPositions(reference);
      expect(Array.from(mesh.faceOffsets)).toEqual(
        Array.from(ownedMeshFaceOffsets(reference))
      );
      reference.free();
      expect(mesh.positions).toHaveLength(expected.length);
      for (let index = 0; index < expected.length; index += 1)
        expect(mesh.positions[index]).toBeCloseTo(expected[index]! * M, 9);

      expect(millimetreVolume(kernel, solid, M)).toBeCloseTo(
        kernel.volume(mm, MEASUREMENT_DEFLECTION) * M ** 3,
        15
      );
      // The measured kernel is only read.
      expect(kernel.getSolidFaces(solid)).toHaveLength(before);
      expect(kernel.snapshot()).toEqual(snapshot);
    } finally {
      kernel.free();
    }
  });

  it.each([
    ['cm', 0.1],
    ['m', M],
    ['inch', INCH]
  ] as const)('scale a %s box’s volume back exactly', (_units, millimetre) => {
    const kernel = new RemusKernel();
    try {
      // A 20-unit cube is 8000 cubic units: `millimetre ** 3` would round
      // the cm and m readings to 8000.000000000002 and 8000.000000000001.
      const solid = kernel.makeBox(20, 20, 20);
      expect(millimetreVolume(kernel, solid, millimetre)).toBe(8000);
    } finally {
      kernel.free();
    }
  });

  it('read a millimetre document’s solid itself', () => {
    const kernel = new RemusKernel();
    try {
      const solid = kernel.makeBox(10, 10, 10);
      expect(millimetreDisplayMesh(kernel, solid, 0.01, 0.06, 1)).toBe(
        undefined
      );
      expect(millimetreVolume(kernel, solid, 1)).toBeCloseTo(1000, 6);
    } finally {
      kernel.free();
    }
  });
});

/**
 * The display chord floor (`DISPLAY_MIN_LINEAR_DEFLECTION`) is 10 nm in
 * every unit system. It was 1e-5 document units: 10 µm in a metre document,
 * which coarsened every body under 50 mm, and 0.25 µm in an inch document,
 * which coarsened every body under 1.27 mm.
 */
describe('display meshes of the same bodies in mm, inch and m documents', () => {
  // Radii and heights in millimetres.
  const BODIES = [
    // Before: 22,350 triangles in a metre document.
    ['sphere r5', 'sphere', { radius: 5 }],
    // Before: 22,350 in metre and inch documents.
    ['sphere r0.5', 'sphere', { radius: 0.5 }],
    // Under 0.05 mm, the floor holds in every unit system alike: the angular
    // limit, not the floor, bounds how fine a tiny body is meshed.
    ['sphere r0.01', 'sphere', { radius: 0.01 }],
    ['cylinder r5 h20', 'cylinder', { radius: 5, height: 20 }],
    ['sphere r25', 'sphere', { radius: 25 }],
    ['cylinder r100 h50', 'cylinder', { radius: 100, height: 50 }]
  ] as const;
  const meshed = new Map<UnitSystem, Map<string, BodyRepresentation>>();

  beforeAll(async () => {
    for (const units of ['mm', 'inch', 'm'] as const) {
      const millimetre = 1 / millimetresPerUnit(units);
      let document: ProjectDocument = {
        ...createProjectDocument('Bodies', toUserId('user_mm_floor')),
        units
      };
      for (const [name, primitiveKind, dimensions] of BODIES)
        document = addPrimitiveFeature(document, {
          name,
          primitiveKind,
          dimensions: Object.fromEntries(
            Object.entries(dimensions).map(([key, value]) => [
              key,
              value * millimetre
            ])
          )
        });
      const adapter = await createExactKernelAdapter();
      try {
        const derived = await adapter.syncDocument(document);
        expect(derived.warnings).toEqual([]);
        meshed.set(
          units,
          new Map(
            document.bodyOrder.map((bodyId, index) => [
              BODIES[index]![0],
              derived.bodyRepresentations[bodyId]!
            ])
          )
        );
      } finally {
        adapter.dispose();
      }
    }
  }, 300_000);

  it.each(['inch', 'm'] as const)(
    'meshes each body in a %s document as in millimetres',
    (units) => {
      const mm = meshed.get('mm')!;
      const other = meshed.get(units)!;
      for (const [name] of BODIES) {
        const triangles = (body: BodyRepresentation) =>
          body.mesh.indices.length / 3;
        expect(triangles(other.get(name)!), name).toBe(
          triangles(mm.get(name)!)
        );
      }
    }
  );
});
