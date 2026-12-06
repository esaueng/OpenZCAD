import { createHash } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  standardPartBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type DocumentMassRead,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  millimetresPerUnit,
  toUserId,
  type BodyMassProperties,
  type BodyRepresentation,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import { readBodyMassProperties } from '../packages/kernel-adapter/src/body-properties';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import { uniformScaleMatrix } from '../packages/kernel-adapter/src/exact-math';
import {
  documentMassAndVolume,
  documentMassProperties,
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
 * Mass properties (the Inspector's on-demand read and Draw's weighed views)
 * of a modelled-thread M6 nut, 54 faces (within the mass query's face cap),
 * imported into each unit system. Read directly from the scaled solid, a
 * metre document's inertia and volume differed from the millimetre
 * document's scaled by about 2e-8 and 4e-8, and Draw's volume took about
 * 190 ms against 12 ms. They are now read from a millimetre copy and scaled
 * by each field's length dimension: the centre of mass as s, inertia and
 * principal moments as s⁵, volume as s³, principal axes unchanged.
 */
describe('mass properties of a modelled thread in mm, inch and m documents', () => {
  const ROW = 'row_mass';
  const SCALE: Record<'mm' | 'inch' | 'm', number> = {
    mm: 1,
    inch: INCH,
    m: M
  };
  const units = ['mm', 'inch', 'm'] as const;
  const imported = new Map<
    (typeof units)[number],
    {
      adapter: ExactKernelAdapter;
      document: ProjectDocument;
      body: BodyRepresentation;
      inspector: BodyMassProperties;
      draw: Extract<DocumentMassRead, { status: 'ready' }>;
    }
  >();

  afterEach(() => vi.restoreAllMocks());
  afterAll(() => {
    for (const { adapter } of imported.values()) adapter.dispose();
  });

  const inspectorRead = (
    adapter: ExactKernelAdapter,
    document: ProjectDocument,
    epoch: number
  ) =>
    adapter.readCurrentMassProperties({
      projectId: document.projectId,
      version: document.version,
      bodyId: document.bodyOrder[0]!,
      epoch
    });

  const drawRead = async (
    adapter: ExactKernelAdapter,
    document: ProjectDocument
  ) => {
    const bodyId = document.bodyOrder[0]!;
    const drawn = await adapter.drawConfigurationRow(document, ROW, {
      bodyIds: [bodyId],
      sections: []
    });
    if (drawn.kind === 'failed') throw new Error(drawn.reason);
    return drawn.mass[bodyId]!;
  };

  beforeAll(async () => {
    const maker = await createExactKernelAdapter();
    let step: Uint8Array;
    try {
      const document = standardPartBody(
        createProjectDocument('Nut', toUserId('user_mm_mass'), 'mm'),
        {
          name: 'Nut',
          partKind: 'nut',
          system: 'iso',
          size: 'M6',
          length: undefined,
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
    for (const unit of units) {
      const adapter = await createExactKernelAdapter({
        resolveSourceBytes: async () => step,
        // Draw builds its configuration row as any other row.
        solveConfigurationRowSketches: solvedConfigurationRow
      });
      const manager = new CommandManager({
        ...createProjectDocument('Import', toUserId('user_mm_mass')),
        units: unit
      });
      manager.execute(
        commandFactories.importStep({
          name: 'Nut',
          artifactId: 'artifact_mm_mass',
          sourceName: 'nut.step',
          stepSourceRef: {
            marker: 'openzcad-source-ref',
            version: 1,
            hashAlgorithm: 'sha256',
            checksumSha256: createHash('sha256').update(step).digest('hex'),
            logicalBytes: step.byteLength
          }
        })
      );
      const document = createConfigurations(manager.document, {
        rowId: ROW,
        name: 'Only'
      });
      try {
        const derived = await adapter.syncDocument(document);
        expect(derived.warnings).toEqual([]);
        const body = derived.bodyRepresentations[document.bodyOrder[0]!]!;
        expect(body.topology!.faces.length).toBe(54);
        const inspector = inspectorRead(
          adapter,
          document,
          adapter.currentMassPropertiesEpoch()!
        );
        if (inspector.status !== 'ready') throw new Error(inspector.reason);
        const draw = await drawRead(adapter, document);
        if (draw.status !== 'ready') throw new Error(draw.reason);
        imported.set(unit, {
          adapter,
          document,
          body,
          inspector: inspector.properties,
          draw
        });
      } catch (error) {
        adapter.dispose();
        throw error;
      }
    }
  }, 300_000);

  /** Within 1e-9 of the largest magnitude among `expected`. */
  function expectScaled(
    actual: readonly number[],
    expected: readonly number[],
    scale: number,
    label: string
  ) {
    const magnitude = Math.max(...expected.map(Math.abs));
    expect(actual, label).toHaveLength(expected.length);
    actual.forEach((value, index) =>
      expect(
        Math.abs(value / scale - expected[index]!),
        `${label}[${index}]`
      ).toBeLessThanOrEqual(1e-9 * magnitude)
    );
  }

  const vector = ({ x, y, z }: { x: number; y: number; z: number }) => [
    x,
    y,
    z
  ];

  it.each(['inch', 'm'] as const)(
    'reads a %s document’s mass properties as the millimetre ones scaled',
    (unit) => {
      const mm = imported.get('mm')!;
      const other = imported.get(unit)!;
      const s = SCALE[unit];
      for (const [name, properties, reference] of [
        ['inspector', other.inspector, mm.inspector],
        ['draw', other.draw.properties, mm.draw.properties]
      ] as const) {
        expectScaled(
          vector(properties.centerOfMass),
          vector(reference.centerOfMass),
          s,
          `${name} centre of mass`
        );
        expectScaled(
          properties.inertia,
          reference.inertia,
          s ** 5,
          `${name} inertia`
        );
        expectScaled(
          properties.principalMoments,
          reference.principalMoments,
          s ** 5,
          `${name} principal moments`
        );
        properties.principalAxes.forEach((axis, index) =>
          expectScaled(
            vector(axis),
            vector(reference.principalAxes[index]!),
            1,
            `${name} principal axis ${index}`
          )
        );
      }
      expectScaled(
        [other.draw.volume],
        [mm.draw.volume],
        s ** 3,
        'draw volume'
      );
      // Draw weighs the volume the sync published, and reads the Inspector's
      // answer.
      expectScaled(
        [other.draw.volume],
        [other.body.volume],
        1,
        'published volume'
      );
      expect(other.draw.properties).toEqual(other.inspector);
    }
  );

  it.each([
    ['mm', false],
    ['m', true]
  ] as const)(
    'integrates a %s body through a millimetre copy: %s',
    async (unit, copied) => {
      const { adapter, document } = imported.get(unit)!;
      const serialize = vi.spyOn(RemusKernel.prototype, 'serializeSolid');
      const deserialize = vi.spyOn(RemusKernel.prototype, 'deserializeSolids');
      const mass = vi.spyOn(RemusKernel.prototype, 'massProperties');
      // A fresh snapshot, so its bodies are integrated again.
      const epoch = await adapter.prepareMassPropertiesForDocument(document);
      serialize.mockClear();
      deserialize.mockClear();
      mass.mockClear();
      expect(inspectorRead(adapter, document, epoch).status).toBe('ready');
      expect(mass).toHaveBeenCalledTimes(1);
      if (copied) {
        expect(deserialize).toHaveBeenCalledTimes(1);
        // Integrated in the scratch kernel the copy was read into, never in
        // the measured (history) kernel.
        expect(mass.mock.contexts[0]).toBe(deserialize.mock.contexts[0]);
        expect(mass.mock.contexts[0]).not.toBe(serialize.mock.contexts[0]);
      } else {
        expect(deserialize).not.toHaveBeenCalled();
        expect(serialize).not.toHaveBeenCalled();
      }

      mass.mockClear();
      deserialize.mockClear();
      serialize.mockClear();
      expect((await drawRead(adapter, document)).status).toBe('ready');
      expect(mass).toHaveBeenCalledTimes(1);
      const deserialized = new Set(deserialize.mock.contexts);
      expect(deserialized.has(mass.mock.contexts[0])).toBe(copied);
      expect(new Set(serialize.mock.contexts).has(mass.mock.contexts[0])).toBe(
        false
      );
    },
    300_000
  );
});

describe('millimetre mass helpers', () => {
  it('scale a millimetre copy’s mass properties and volume back', () => {
    const kernel = new RemusKernel();
    try {
      const mm = kernel.makeCylinder(3, 10);
      const solid = kernel.copyAndTransformSolid(mm, uniformScaleMatrix(M));
      const snapshot = kernel.snapshot();
      const reference = readBodyMassProperties(kernel, mm)!;

      const measured = documentMassAndVolume(kernel, solid, M)!;
      expect(documentMassProperties(kernel, solid, M)).toEqual(
        measured.properties
      );
      const { centerOfMass, inertia, principalMoments, principalAxes } =
        measured.properties;
      for (const axis of ['x', 'y', 'z'] as const)
        expect(centerOfMass[axis]).toBeCloseTo(
          reference.centerOfMass[axis] * M,
          15
        );
      inertia.forEach((value, index) =>
        expect(value / M ** 5).toBeCloseTo(reference.inertia[index]!, 6)
      );
      principalMoments.forEach((value, index) =>
        expect(value / M ** 5).toBeCloseTo(
          reference.principalMoments[index]!,
          6
        )
      );
      expect(principalAxes).toEqual(reference.principalAxes);
      expect(measured.volume / M ** 3).toBeCloseTo(
        kernel.volume(mm, MEASUREMENT_DEFLECTION),
        9
      );
      // The measured kernel is only read.
      expect(kernel.snapshot()).toEqual(snapshot);
    } finally {
      kernel.free();
    }
  });

  it('read a millimetre document’s solid itself', () => {
    const kernel = new RemusKernel();
    try {
      const solid = kernel.makeCylinder(3, 10);
      const deserialize = vi.spyOn(RemusKernel.prototype, 'deserializeSolids');
      const direct = readBodyMassProperties(kernel, solid);
      expect(documentMassProperties(kernel, solid, 1)).toEqual(direct);
      expect(documentMassAndVolume(kernel, solid, 1)).toEqual({
        properties: direct,
        volume: kernel.volume(solid, MEASUREMENT_DEFLECTION)
      });
      expect(deserialize).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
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
