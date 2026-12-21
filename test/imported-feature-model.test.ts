import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  toUserId,
  type DerivedState,
  type DirectEditOperation,
  type FaceTopology,
  type ImportedFeatureReading,
  type ProjectDocument
} from '@openzcad/shared';
import { drillHole } from '../packages/kernel-adapter/src/exact-cylinder-ops';
import { assertDirectEditOperation } from '../packages/kernel-adapter/src/exact-direct-edit-guards';
import {
  readImportedFeature,
  unavailableFeatureReading
} from '../packages/kernel-adapter/src/exact-imported-feature';
import {
  RemusKernel,
  loadRemusTranslators,
  remusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

/**
 * The feature panel's kernel path on imported bodies: Remus's feature model
 * (`featureAt`) reads the feature a picked face belongs to, and the
 * `edit-feature` direct edit deletes it or changes a dimension through
 * `editFeature`, replayed from history like every direct edit.
 *
 * Volume oracles are closed forms: a 40 × 30 × 20 block, a blind Ø6 bore 8
 * deep with a flat floor (π r² d), and a round of radius r on a 20-long
 * vertical edge ((1 − π/4) r² · 20). The sharp pipe tee (Ø30 walls, Ø24
 * bores, run from x = −50 to 50, branch up to z = 50) is the union of its
 * outer cylinders less the union of its bores, each branch counted above
 * the run less its overlap with the run (∫ 2(r² − y²) dy = 8r³/3 for the
 * half of the Steinmetz solid above the run's axis).
 */

const BLOCK = 40 * 30 * 20;
const bore = (radius: number, depth: number) => Math.PI * radius ** 2 * depth;
const round = (radius: number) => (1 - Math.PI / 4) * radius ** 2 * 20;
const teeUnion = (radius: number) =>
  Math.PI * radius ** 2 * 100 +
  Math.PI * radius ** 2 * 50 -
  (8 * radius ** 3) / 3;
const SHARP_TEE = teeUnion(15) - teeUnion(12);

const supportsFeatureModel = (() => {
  const kernel = new RemusKernel();
  try {
    return (
      typeof (kernel as unknown as { featureAt?: unknown }).featureAt ===
      'function'
    );
  } finally {
    kernel.free();
  }
})();

type EditFeature = Extract<DirectEditOperation, { kind: 'edit-feature' }>;
type Read = Extract<ImportedFeatureReading, { kind: 'read' }>;

describe.skipIf(!supportsFeatureModel)(
  'imported feature model: featureAt and edit-feature',
  { timeout: 300_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let plate: ProjectDocument;

    async function importDocument(
      name: string,
      stepText: string
    ): Promise<ProjectDocument> {
      const manager = new CommandManager(
        createProjectDocument(name, toUserId('user_feature_model'))
      );
      manager.execute(
        commandFactories.importStep({
          name,
          artifactId: name.toLowerCase(),
          sourceName: `${name.toLowerCase()}.step`,
          stepText
        })
      );
      const derived = await adapter.syncDocument(manager.document);
      return { ...manager.document, derived };
    }

    function exportStep(build: (kernel: RemusKernel) => number): string {
      const kernel = new RemusKernel();
      try {
        return new TextDecoder().decode(
          remusTranslators().exportStep(
            kernel.serializeSolids(Uint32Array.of(build(kernel)))
          )
        );
      } finally {
        kernel.free();
      }
    }

    const bodyOf = (document: ProjectDocument) => document.bodyOrder[0]!;

    function faces(document: ProjectDocument): FaceTopology[] {
      return document.derived.bodyRepresentations[bodyOf(document)]!.topology!
        .faces;
    }

    function cylinderFace(document: ProjectDocument, radius: number) {
      const face = faces(document).find(
        ({ geometry }) =>
          geometry?.surfaceType === 'cylinder' &&
          Math.abs((geometry.radius ?? 0) - radius) < 1e-6
      );
      expect(face, `a cylinder face of radius ${radius}`).toBeDefined();
      return face!;
    }

    async function read(
      document: ProjectDocument,
      face: FaceTopology
    ): Promise<ImportedFeatureReading> {
      return adapter.readImportedFeature({
        document,
        bodyId: bodyOf(document),
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {})
      });
    }

    function requireRead(reading: ImportedFeatureReading): Read {
      expect(reading.kind, JSON.stringify(reading)).toBe('read');
      return reading as Read;
    }

    function editOperation(
      face: FaceTopology,
      reading: Read,
      edit: EditFeature['edit']
    ): EditFeature {
      return {
        kind: 'edit-feature',
        faceHash: face.hash,
        ...(face.reference ? { faceReference: face.reference } : {}),
        expect: reading.expect,
        edit
      };
    }

    async function apply(
      document: ProjectDocument,
      operation: DirectEditOperation
    ): Promise<{ document: ProjectDocument; derived: DerivedState }> {
      const manager = new CommandManager(document);
      manager.execute(
        commandFactories.directEditBody({
          name: 'Edit feature',
          targetBodyId: bodyOf(document),
          operation
        })
      );
      const derived = await adapter.syncDocument(manager.document);
      return {
        document: { ...manager.document, derived },
        derived
      };
    }

    const volumeOf = (derived: DerivedState, document: ProjectDocument) =>
      requireExactBody(derived.bodyRepresentations[bodyOf(document)]!).volume;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      await loadRemusTranslators();
      // A blind Ø6 bore 8 deep into the top of a 40 × 30 × 20 block, and the
      // block's vertical edge at (40, 30) rounded R2.
      plate = await importDocument(
        'Plate',
        exportStep((kernel) => {
          const drilled = drillHole(kernel, kernel.makeBox(40, 30, 20), {
            surfacePoint: { x: 20, y: 15, z: 20 },
            axis: { x: 0, y: 0, z: -1 },
            radius: 3,
            depth: 8,
            entryExtension: 0.2,
            exitExtension: 0,
            style: 'simple'
          });
          const corner = Array.from(kernel.getSolidEdges(drilled)).find(
            (edge) => {
              const points = kernel.sampleEdge(edge, 0.1);
              for (let i = 0; i < points.length; i += 3) {
                if (
                  Math.abs(points[i]! - 40) > 1e-6 ||
                  Math.abs(points[i + 1]! - 30) > 1e-6
                )
                  return false;
              }
              return true;
            }
          );
          if (corner === undefined) throw new Error('no corner edge');
          return kernel.fillet(drilled, Uint32Array.of(corner), 2);
        })
      );
    }, 300_000);
    afterAll(() => adapter.dispose());

    it('imports the plate at its closed-form volume', () => {
      expect(volumeOf(plate.derived, plate)).toBeCloseTo(
        BLOCK - bore(3, 8) - round(2),
        6
      );
    });

    it('reads the bore as a blind hole with editable dimensions', async () => {
      const reading = requireRead(await read(plate, cylinderFace(plate, 3)));
      expect(reading.featureKind).toBe('blind_hole');
      expect(reading.quality).toEqual({ kind: 'exact' });
      expect(reading.deletable).toBe(true);
      expect(reading.volume).toBeCloseTo(bore(3, 8), 6);
      const radius = reading.parameters.find((p) => p.name === 'radius');
      const depth = reading.parameters.find((p) => p.name === 'depth');
      expect(radius?.editable).toBe(true);
      expect(radius?.value).toBeCloseTo(3, 9);
      expect(depth?.editable).toBe(true);
      expect(depth?.value).toBeCloseTo(8, 9);
      expect(reading.expect.featureKind).toBe('blind_hole');
    });

    it('reads the round as a fillet of radius 2', async () => {
      const reading = requireRead(await read(plate, cylinderFace(plate, 2)));
      expect(reading.featureKind).toBe('fillet');
      expect(
        reading.parameters.find((p) => p.name === 'radius')?.value
      ).toBeCloseTo(2, 9);
    });

    it('resizes the bore and replays the edit on a cold adapter', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const { document, derived } = await apply(
        plate,
        editOperation(face, reading, {
          kind: 'set-parameter',
          parameter: 'radius',
          value: 4
        })
      );
      expect(derived.featureWarnings ?? []).toEqual([]);
      const expected = BLOCK - bore(4, 8) - round(2);
      expect(volumeOf(derived, document)).toBeCloseTo(expected, 6);
      const cold = await createExactKernelAdapter();
      try {
        const replayed = await cold.syncDocument(document);
        expect(volumeOf(replayed, document)).toBeCloseTo(expected, 6);
      } finally {
        cold.dispose();
      }
      // The resized bore reads again at its new size.
      const again = requireRead(
        await read(document, cylinderFace(document, 4))
      );
      expect(again.featureKind).toBe('blind_hole');
    });

    it('resizes the round through its blend group', async () => {
      const face = cylinderFace(plate, 2);
      const reading = requireRead(await read(plate, face));
      const { document, derived } = await apply(
        plate,
        editOperation(face, reading, {
          kind: 'set-parameter',
          parameter: 'radius',
          value: 3
        })
      );
      expect(derived.featureWarnings ?? []).toEqual([]);
      expect(volumeOf(derived, document)).toBeCloseTo(
        BLOCK - bore(3, 8) - round(3),
        6
      );
    });

    it('deletes the bore back to the solid block corner', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const { document, derived } = await apply(
        plate,
        editOperation(face, reading, { kind: 'delete' })
      );
      expect(derived.featureWarnings ?? []).toEqual([]);
      expect(volumeOf(derived, document)).toBeCloseTo(BLOCK - round(2), 6);
    });

    it('takes an expression for the new dimension', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const { document, derived } = await apply(
        plate,
        editOperation(face, reading, {
          kind: 'set-parameter',
          parameter: 'depth',
          value: '5 + 5'
        })
      );
      expect(derived.featureWarnings ?? []).toEqual([]);
      expect(volumeOf(derived, document)).toBeCloseTo(
        BLOCK - bore(3, 10) - round(2),
        6
      );
    });

    it('refuses a stale expectation and keeps the body as it was', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const stale: Read['expect'] = {
        ...reading.expect,
        parameters: reading.expect.parameters.map((p) =>
          p.name === 'radius' ? { ...p, value: 3.5 } : p
        )
      };
      const { document, derived } = await apply(plate, {
        ...editOperation(face, reading, { kind: 'delete' }),
        expect: stale
      });
      const warnings = derived.featureWarnings ?? [];
      expect(
        warnings.some((w) => w.kernelRefusal?.code === 'feature:stale'),
        JSON.stringify(warnings)
      ).toBe(true);
      expect(volumeOf(derived, document)).toBeCloseTo(
        BLOCK - bore(3, 8) - round(2),
        6
      );
    });

    it('refuses a stale reading even when the new value equals it', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const stale: Read['expect'] = {
        ...reading.expect,
        parameters: reading.expect.parameters.map((p) =>
          p.name === 'radius' ? { ...p, value: 3.5 } : p
        )
      };
      const { document, derived } = await apply(plate, {
        ...editOperation(face, reading, {
          kind: 'set-parameter',
          parameter: 'radius',
          value: 3.5
        }),
        expect: stale
      });
      const warnings = derived.featureWarnings ?? [];
      expect(
        warnings.some((w) => w.kernelRefusal?.code === 'feature:stale'),
        JSON.stringify(warnings)
      ).toBe(true);
      expect(volumeOf(derived, document)).toBeCloseTo(
        BLOCK - bore(3, 8) - round(2),
        6
      );
    });

    it('keeps the body when a dimension is set to the size it has', async () => {
      const face = cylinderFace(plate, 3);
      const reading = requireRead(await read(plate, face));
      const { document, derived } = await apply(
        plate,
        editOperation(face, reading, {
          kind: 'set-parameter',
          parameter: 'radius',
          value: 3
        })
      );
      expect(derived.featureWarnings ?? []).toEqual([]);
      expect(volumeOf(derived, document)).toBeCloseTo(
        BLOCK - bore(3, 8) - round(2),
        6
      );
    });

    describe('the pipe tee with a 10 mm seam fillet', () => {
      let tee: ProjectDocument;
      const fixture = (name: string) =>
        readFileSync(
          new URL(`./fixtures/step/${name}`, import.meta.url),
          'utf8'
        );

      beforeAll(async () => {
        tee = await importDocument(
          'Tee',
          fixture('pipe-tee-10-mm-fillet.step')
        );
      }, 300_000);

      const bands = () =>
        faces(tee).filter(
          ({ geometry }) => geometry?.surfaceType === 'bspline'
        );

      it('reads a fillet band as faces, saying why', async () => {
        expect(
          bands(),
          JSON.stringify(faces(tee).map((f) => f.geometry?.surfaceType))
        ).toHaveLength(2);
        const reading = requireRead(await read(tee, bands()[0]!));
        expect(reading.featureKind).toBe('faces');
        expect(
          reading.declines?.some(
            ({ recognizer, reason }) =>
              recognizer === 'blend' && reason.includes('bounded blend reads')
          ),
          JSON.stringify(reading.declines)
        ).toBe(true);
      });

      it('deletes both fillet bands back to the sharp tee', async () => {
        const [first, second] = bands();
        const snapshot = (face: FaceTopology) => ({
          faceHash: face.hash,
          ...(face.reference ? { faceReference: face.reference } : {}),
          sourceSurfaceType: face.geometry!.surfaceType,
          sourceArea: face.geometry!.area,
          sourceCenter: face.geometry!.center
        });
        const { document, derived } = await apply(tee, {
          kind: 'remove-faces',
          ...snapshot(first!),
          additionalFaces: [snapshot(second!)]
        });
        expect(derived.featureWarnings ?? []).toEqual([]);
        expect(volumeOf(derived, document)).toBeCloseTo(SHARP_TEE, 6);
        expect(
          faces(document).some(
            ({ geometry }) => geometry?.surfaceType === 'bspline'
          )
        ).toBe(false);
      });
    });
  }
);

describe('edit-feature document validation', () => {
  function valid(): DirectEditOperation {
    return {
      kind: 'edit-feature',
      faceHash: 7,
      expect: {
        featureKind: 'counterbore',
        parameters: [
          { name: 'stage_radius', stage: 0, value: 3 },
          { name: 'depth', value: 8 }
        ]
      },
      edit: {
        kind: 'set-parameter',
        parameter: 'stage_radius',
        stage: 0,
        value: 4
      }
    };
  }

  it('accepts a dimension change and a delete', () => {
    expect(() => assertDirectEditOperation(valid())).not.toThrow();
    expect(() =>
      assertDirectEditOperation({ ...valid(), edit: { kind: 'delete' } })
    ).not.toThrow();
  });

  it.each([
    [
      'an unknown feature kind',
      { expect: { featureKind: 'groove', parameters: [] } },
      /expectation is invalid/
    ],
    [
      'a dimension that is not finite',
      {
        expect: {
          featureKind: 'counterbore',
          parameters: [{ name: 'depth', value: Number.NaN }]
        }
      },
      /dimension 1 must be finite/
    ],
    [
      'a staged dimension without its stage',
      {
        edit: { kind: 'set-parameter', parameter: 'stage_radius', value: 4 }
      },
      /needs a stage index/
    ],
    [
      'a stage on an unstaged dimension',
      {
        edit: { kind: 'set-parameter', parameter: 'depth', stage: 0, value: 4 }
      },
      /takes no stage/
    ],
    [
      'an unknown dimension',
      { edit: { kind: 'set-parameter', parameter: 'pitch', value: 4 } },
      /unknown dimension/
    ],
    [
      'a dimension the reading does not carry',
      { edit: { kind: 'set-parameter', parameter: 'width', value: 4 } },
      /does not have/
    ],
    [
      'a delete with extra fields',
      { edit: { kind: 'delete', value: 4 } },
      /takes no other fields/
    ],
    ['an unknown edit', { edit: { kind: 'move' } }, /edit is invalid/]
  ])('refuses %s', (_label, patch, message) => {
    expect(() =>
      assertDirectEditOperation({
        ...valid(),
        ...patch
      } as unknown as DirectEditOperation)
    ).toThrow(message);
  });
});

describe.skipIf(!supportsFeatureModel)('a refused feature reading', () => {
  it("keeps the kernel's code and message", () => {
    const kernel = new RemusKernel();
    try {
      const a = kernel.makeBox(1, 1, 1);
      const b = kernel.makeBox(2, 2, 2);
      const foreign = Array.from(kernel.getSolidFaces(b))[0]!;
      let thrown: unknown;
      try {
        readImportedFeature(kernel, a, foreign);
      } catch (error) {
        thrown = error;
      }
      const reading = unavailableFeatureReading(thrown);
      expect(reading).toMatchObject({
        kind: 'unavailable',
        kernelCode: 'feature:foreign_face'
      });
      expect(reading.kind === 'unavailable' && reading.message).not.toMatch(
        /edit was refused/
      );
    } finally {
      kernel.free();
    }
  });
});
