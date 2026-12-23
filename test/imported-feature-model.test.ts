import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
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
import { isCarriedStepBlend } from '../apps/web/src/lib/faceProducerName';
import {
  importProjectCopy,
  parseProjectBackup
} from '../apps/web/src/lib/projectBackup';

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

    // The STEP import starts the body. A later edge modifier publishes
    // its result last, and a direct edit acts on that result in place.
    const bodyOf = (document: ProjectDocument) => document.bodyOrder.at(-1)!;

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

      it('resizes the fitted fillet to R8 through replay and STEP round trip', async () => {
        const [face] = bands();
        expect(bands()).toHaveLength(2);
        const reading = requireRead(await read(tee, face!));
        expect(reading.featureKind).toBe('fillet');
        expect(reading.faceCount).toBe(2);
        expect(reading.deletable).toBe(true);
        expect(reading.quality.kind).toBe('approximate');
        if (reading.quality.kind !== 'approximate')
          throw new Error('expected a fitted band');
        const radius = reading.parameters.find((p) => p.name === 'radius');
        expect(radius?.editable).toBe(true);
        expect(Math.abs(radius!.value - 10)).toBeLessThanOrEqual(
          reading.quality.maxDeviation
        );
        expect(reading.quality.maxDeviation).toBeLessThanOrEqual(0.1);
        const { document, derived } = await apply(
          tee,
          editOperation(face!, reading, {
            kind: 'set-parameter',
            parameter: 'radius',
            value: 8
          })
        );
        expect(derived.featureWarnings ?? []).toEqual([]);
        // A fresh R8 tee, from Remus feature_model_step's native twin.
        expect(volumeOf(derived, document)).toBeCloseTo(34281.381326, 3);
        const backup = await parseProjectBackup(
          JSON.stringify({
            format: 'openzcad-project',
            version: 1,
            document: withoutDerivedProjection(document),
            files: []
          })
        );
        const restored = importProjectCopy(
          backup,
          toUserId('user_tee_copy')
        ).document;
        const cold = await createExactKernelAdapter();
        try {
          const replayed = await cold.syncDocument(restored);
          expect(replayed.featureWarnings ?? []).toEqual([]);
          expect(volumeOf(replayed, restored)).toBeCloseTo(34281.381326, 3);

          // STEP loses the edit history. Select a fresh face from the
          // exported solid to prove its fillet is still independently editable.
          const step = await cold.exportStep(restored, [bodyOf(restored)]);
          const reopened = await importDocument('Reopened R8 tee', step);
          expect(volumeOf(reopened.derived, reopened)).toBeCloseTo(
            34281.381326,
            3
          );
          const patch = faces(reopened).find(
            ({ geometry }) => geometry?.surfaceType === 'bspline'
          );
          expect(patch).toBeDefined();
          const next = requireRead(await read(reopened, patch!));
          expect(next.featureKind).toBe('fillet');
          expect(next.faceCount).toBe(2);
          expect(
            next.parameters.find((p) => p.name === 'radius')?.value
          ).toBeCloseTo(8, 5);
          expect(next.deletable).toBe(true);
          const sharp = await apply(
            reopened,
            editOperation(patch!, next, { kind: 'delete' })
          );
          expect(sharp.derived.featureWarnings ?? []).toEqual([]);
          expect(volumeOf(sharp.derived, sharp.document)).toBeCloseTo(
            SHARP_TEE,
            6
          );
        } finally {
          cold.dispose();
        }
      });

      async function roundBore(source: ProjectDocument) {
        // The bore intersection consists of four arcs between the Ø24 walls.
        const boreWalls = new Set(
          faces(source)
            .filter(
              ({ geometry }) =>
                geometry?.surfaceType === 'cylinder' && geometry.radius === 12
            )
            .map(({ hash }) => hash)
        );
        const topology =
          source.derived.bodyRepresentations[bodyOf(source)]!.topology!;
        const arcs = topology.edges.filter(
          ({ adjacentFaceHashes: pair, displayRole }) =>
            displayRole !== 'seam' &&
            pair?.length === 2 &&
            pair[0] !== pair[1] &&
            pair.every((hash) => boreWalls.has(hash))
        );
        expect(arcs).toHaveLength(4);
        const manager = new CommandManager(source);
        manager.execute(
          commandFactories.filletEdges({
            name: 'Round the bore',
            targetBodyId: bodyOf(source),
            edgeHashes: arcs.map((edge) => edge.hash),
            edgeReferences: arcs.map((edge) => edge.reference!),
            size: 2
          })
        );
        const derived = await adapter.syncDocument(manager.document);
        return { ...manager.document, derived };
      }

      function outerPatches(rounded: ProjectDocument) {
        const { derived } = rounded;
        const body = requireExactBody(
          derived.bodyRepresentations[bodyOf(rounded)]!
        );
        const patches = faces(rounded).filter(
          ({ geometry }) => geometry?.surfaceType === 'bspline'
        );
        expect(patches).toHaveLength(4);
        return patches.filter(({ hash, topologyId }) =>
          isCarriedStepBlend(rounded, body, {
            kind: 'face',
            bodyId: body.bodyId,
            hash,
            topologyId
          })
        );
      }

      it('removes the imported outer fillet while keeping a later inner round', async () => {
        const rounded = await roundBore(tee);
        const innerCut =
          volumeOf(tee.derived, tee) - volumeOf(rounded.derived, rounded);
        expect(innerCut).toBeGreaterThan(0);
        const carried = outerPatches(rounded);
        expect(carried).toHaveLength(2);
        const reading = requireRead(await read(rounded, carried[0]!));
        expect(reading.featureKind).toBe('fillet');
        expect(
          reading.parameters.find((p) => p.name === 'radius')?.value
        ).toBeCloseTo(10, 1);
        const sharp = await apply(
          rounded,
          editOperation(carried[0]!, reading, { kind: 'delete' })
        );
        expect(
          sharp.derived.featureWarnings?.filter((w) => w.kind !== 'advisory') ??
            []
        ).toEqual([]);
        expect(volumeOf(sharp.derived, sharp.document)).toBeCloseTo(
          SHARP_TEE - innerCut,
          3
        );
        expect(
          faces(sharp.document).filter(
            ({ geometry }) => geometry?.surfaceType === 'bspline'
          )
        ).toHaveLength(2);
      });

      it.each(['before', 'after'])(
        'keeps the resized outer band editable with an inner round added %s the resize',
        async (order) => {
          const source = order === 'before' ? await roundBore(tee) : tee;
          const patch =
            order === 'before' ? outerPatches(source)[0]! : bands()[0]!;
          const first = requireRead(await read(source, patch));
          const resized = await apply(
            source,
            editOperation(patch, first, {
              kind: 'set-parameter',
              parameter: 'radius',
              value: 8
            })
          );
          const both =
            order === 'before'
              ? resized.document
              : await roundBore(resized.document);
          expect(volumeOf(both.derived, both)).toBeCloseTo(34255.668854, 3);
          const current = outerPatches(both);
          expect(current).toHaveLength(2);
          const next = requireRead(await read(both, current[1]!));
          expect(next.featureKind).toBe('fillet');
          expect(
            next.parameters.find((p) => p.name === 'radius')?.value
          ).toBeCloseTo(8, 5);
          const smaller = await apply(
            both,
            editOperation(current[1]!, next, {
              kind: 'set-parameter',
              parameter: 'radius',
              value: 6
            })
          );
          const again = outerPatches(smaller.document);
          expect(again).toHaveLength(2);
          const last = requireRead(await read(smaller.document, again[0]!));
          expect(
            last.parameters.find((p) => p.name === 'radius')?.value
          ).toBeCloseTo(6, 5);
          const sharp = await apply(
            smaller.document,
            editOperation(again[0]!, last, { kind: 'delete' })
          );
          const innerCut = 34281.381326 - volumeOf(both.derived, both);
          expect(volumeOf(sharp.derived, sharp.document)).toBeCloseTo(
            SHARP_TEE - innerCut,
            3
          );
        }
      );

      it('does not name a resized patch from an incomplete journal', async () => {
        const face = bands()[0]!;
        const reading = requireRead(await read(tee, face));
        const propagate = RemusKernel.prototype.propagateAttributesForOp;
        const journal = vi
          .spyOn(RemusKernel.prototype, 'propagateAttributesForOp')
          .mockImplementation(function (this: RemusKernel, op, inferred) {
            const report = JSON.parse(
              propagate.call(this, op, inferred)
            ) as Record<string, unknown>;
            return JSON.stringify({ ...report, unresolvedOutputs: 1 });
          });
        try {
          const result = await apply(
            tee,
            editOperation(face, reading, {
              kind: 'set-parameter',
              parameter: 'radius',
              value: 8
            })
          );
          expect(journal).toHaveBeenCalled();
          expect(volumeOf(result.derived, result.document)).toBeCloseTo(
            34281.381326,
            3
          );
          const patches = faces(result.document).filter(
            ({ geometry }) => geometry?.surfaceType === 'bspline'
          );
          expect(patches).toHaveLength(2);
          expect(patches.every((patch) => !patch.reference)).toBe(true);
        } finally {
          journal.mockRestore();
        }
      });

      it('keeps the fitted tee if a larger radius would reduce the blend volume', async () => {
        const face = bands()[0]!;
        const reading = requireRead(await read(tee, face));
        // The nominal R10 is slightly above the measured radius. Rebuilding
        // this fit at exactly 10 would add less material than the old fit.
        const { document, derived } = await apply(
          tee,
          editOperation(face, reading, {
            kind: 'set-parameter',
            parameter: 'radius',
            value: 10
          })
        );
        expect(derived.featureWarnings).toHaveLength(1);
        expect(derived.featureWarnings?.[0]?.message).toContain(
          'volume effect'
        );
        expect(volumeOf(derived, document)).toBeCloseTo(
          volumeOf(tee.derived, tee),
          6
        );
      });

      it('deletes the named fillet from the other band', async () => {
        const face = bands()[1]!;
        const reading = requireRead(await read(tee, face));
        const { document, derived } = await apply(
          tee,
          editOperation(face, reading, { kind: 'delete' })
        );
        expect(derived.featureWarnings ?? []).toEqual([]);
        expect(volumeOf(derived, document)).toBeCloseTo(SHARP_TEE, 6);
        const step = await adapter.exportStep(document, [bodyOf(document)]);
        const sharp = await adapter.inspectStep(step);
        expect(sharp).toMatchObject({ solid: true, valid: true });
        expect(sharp.volume).toBeCloseTo(SHARP_TEE, 6);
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
  function valid(): EditFeature {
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
