import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  getLatestBodyId,
  getLatestSketchId,
  holeBody,
  importStepBody
} from '@openzcad/document-core';
import {
  requireExactBody, toUserId,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import { createCadDocumentDigest } from '@openzcad/ai-contracts';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';

/**
 * A milled rectangular pocket and a fused cylindrical boss reach an imported
 * body's published topology, read-only in effect, through the real document
 * pipeline: model it, export it, import it back, and read what the assistant
 * would be shown.
 *
 * The exact recognizer proves both from the imported solid — the pocket from
 * its floor's exact straight-edge loop enumerated as a planar-floor seed,
 * the boss from its cylindrical wall — so neither needs the kernel
 * recognizer's claim. Neither family has a coordinated direct-edit replay:
 * no DirectEditOperation variant names a pocket or a boss, the Inspector
 * renders both read-only, and the assistant's edit binding accepts only the
 * hole-family proofs. Publishing the exact proof therefore enables no edit.
 */
describe('imported exact pocket and boss features', { timeout: 180_000 }, () => {
  let adapter: ExactKernelAdapter;
  let importedPocket: ProjectDocument;
  let importedBoss: ProjectDocument;

  const PLATE = { width: 30, height: 20, depth: 8 };
  const POCKET_DEPTH = 3;
  const BOSS_RADIUS = 3;
  const BOSS_HEIGHT = 4;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    let source = addPrimitiveFeature(
      createProjectDocument('Pocket source', toUserId('user_pocket_source')),
      { name: 'Plate', primitiveKind: 'box', dimensions: PLATE }
    );
    const plateBodyId = getLatestBodyId(source)!;
    source = addSketchFeature(source, {
      name: 'Pocket outline',
      plane: 'XY',
      offset: PLATE.depth,
      object: {
        objectKind: 'rectangle',
        width: 10,
        height: 6,
        centerX: 10,
        centerY: 10
      }
    }).document;
    const sketchId = getLatestSketchId(source)!;
    source = extrudeSketch(source, {
      name: 'Pocket',
      sketchId,
      distance: -POCKET_DEPTH,
      operation: 'cut',
      targetBodyId: plateBodyId
    }).document;
    source = { ...source, derived: await adapter.syncDocument(source) };
    expect(source.derived.warnings).toEqual([]);

    const pocketStep = await adapter.exportStep(source, [
      getLatestBodyId(source)!
    ]);
    importedPocket = importStepBody(
      createProjectDocument('Imported pocket', toUserId('user_pocket_import')),
      {
        name: 'Imported pocket plate',
        artifactId: 'artifact_imported_pocket',
        sourceName: 'pocket-plate.step',
        stepText: pocketStep
      }
    ).document;
    importedPocket = {
      ...importedPocket,
      derived: await adapter.syncDocument(importedPocket)
    };
    expect(importedPocket.derived.warnings).toEqual([]);

    let bossSource = addPrimitiveFeature(
      createProjectDocument('Boss source', toUserId('user_boss_source')),
      { name: 'Plate', primitiveKind: 'box', dimensions: PLATE }
    );
    const bossPlateId = getLatestBodyId(bossSource)!;
    bossSource = addSketchFeature(bossSource, {
      name: 'Boss outline',
      plane: 'XY',
      offset: PLATE.depth,
      object: {
        objectKind: 'circle',
        radius: BOSS_RADIUS,
        centerX: 10,
        centerY: 10
      }
    }).document;
    const bossSketchId = getLatestSketchId(bossSource)!;
    bossSource = extrudeSketch(bossSource, {
      name: 'Boss',
      sketchId: bossSketchId,
      distance: BOSS_HEIGHT,
      operation: 'add',
      targetBodyId: bossPlateId
    }).document;
    bossSource = {
      ...bossSource,
      derived: await adapter.syncDocument(bossSource)
    };
    expect(bossSource.derived.warnings).toEqual([]);

    const bossStep = await adapter.exportStep(bossSource, [
      getLatestBodyId(bossSource)!
    ]);
    importedBoss = importStepBody(
      createProjectDocument('Imported boss', toUserId('user_boss_import')),
      {
        name: 'Imported boss plate',
        artifactId: 'artifact_imported_boss',
        sourceName: 'boss-plate.step',
        stepText: bossStep
      }
    ).document;
    importedBoss = {
      ...importedBoss,
      derived: await adapter.syncDocument(importedBoss)
    };
    expect(importedBoss.derived.warnings).toEqual([]);
  });

  afterAll(() => {
    adapter.dispose();
  });

  function topologyOf(document: ProjectDocument) {
    const body = document.derived.bodyRepresentations[document.bodyOrder[0]!];
    return requireExactBody(body)?.topology;
  }

  it('publishes the milled pocket as an exact proof with no edit replay', () => {
    const topology = topologyOf(importedPocket);
    const recognized = topology?.recognizedImportedFeatures ?? [];
    expect(recognized).toHaveLength(1);
    expect(recognized[0]).toMatchObject({
      kind: 'prismatic-pocket',
      depth: POCKET_DEPTH
    });
    expect(recognized[0]).not.toHaveProperty('provenance');
    // Every published face hash names a face in the same inventory, so a
    // consumer can resolve the pocket without a second recognition pass.
    const faceHashes = new Set(topology?.faces.map((face) => face.hash));
    expect(
      recognized[0]?.participatingFaceHashes.every((hash) =>
        faceHashes.has(hash)
      )
    ).toBe(true);
  });

  it('publishes the fused boss as an exact proof with no edit replay', () => {
    const topology = topologyOf(importedBoss);
    const recognized = topology?.recognizedImportedFeatures ?? [];
    expect(recognized).toHaveLength(1);
    expect(recognized[0]).toMatchObject({
      kind: 'cylindrical-boss',
      diameter: BOSS_RADIUS * 2,
      height: BOSS_HEIGHT
    });
    expect(recognized[0]).not.toHaveProperty('provenance');
    const faceHashes = new Set(topology?.faces.map((face) => face.hash));
    expect(
      recognized[0]?.participatingFaceHashes.every((hash) =>
        faceHashes.has(hash)
      )
    ).toBe(true);
  });

  it('keeps recognized faces available to the planar-distance proofs', () => {
    for (const document of [importedPocket, importedBoss]) {
      const topology = topologyOf(document);
      const claimed = new Set(
        (topology?.recognizedImportedFeatures ?? []).flatMap(
          (feature) => feature.participatingFaceHashes
        )
      );
      const pairs = topology?.opposingPlanarFacePairs ?? [];
      // An exact proof must not cost its faces the dimension proofs that
      // are the only editable handle on this body.
      expect(pairs.length).toBeGreaterThan(0);
      expect(
        pairs.some(
          (pair) => claimed.has(pair.faceAHash) || claimed.has(pair.faceBHash)
        )
      ).toBe(true);
    }
  });

  it('shows both features in the digest without offering an edit for either', () => {
    for (const [document, kind] of [
      [importedPocket, 'prismatic-pocket'],
      [importedBoss, 'cylindrical-boss']
    ] as const) {
      const digest = createCadDocumentDigest(document);
      const recognized =
        digest.bodies?.[0]?.topology?.recognizedImportedFeatures ?? [];
      expect(recognized).toHaveLength(1);
      expect(recognized[0]?.kind).toBe(kind);
      // Exact, not kernel-claimed — and still not editable: no
      // DirectEditOperation variant names a pocket or a boss, so neither
      // the Inspector nor the assistant's add_direct_edit binding can
      // target one.
      expect(recognized[0]).not.toHaveProperty('provenance');
    }
  });
});

/**
 * Recognizing a picked imported face on demand answers in document units —
 * the numbers the measure pass already publishes for the same body.
 *
 * The import adopts the solid at 1/UNIT_TO_MM, so the recognizer measures
 * document units directly. The on-demand path scaled by 1/UNIT_TO_MM a second
 * time, as if the kernel spoke millimetres: an inch document's Inspector read
 * a 5 mm bore as 0.0078 in, 25.4 times smaller than the published proof.
 */
describe(
  'on-demand imported-face recognition units',
  { timeout: 180_000 },
  () => {
    const BORE_DIAMETER = 5;
    let adapter: ExactKernelAdapter;
    let boreStep: string;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      let source = addPrimitiveFeature(
        createProjectDocument('Bore source', toUserId('user_bore_source')),
        {
          name: 'Plate',
          primitiveKind: 'box',
          dimensions: { width: 60, height: 24, depth: 12 }
        }
      );
      const plateBodyId = getLatestBodyId(source)!;
      source = { ...source, derived: await adapter.syncDocument(source) };
      const top = source.derived.bodyRepresentations[
        plateBodyId
      ]!.topology!.faces.find(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          (face.geometry.normal?.z ?? 0) > 0.9
      )!;
      source = holeBody(source, {
        name: 'Blind bore',
        style: 'simple',
        targetBodyId: plateBodyId,
        faceHash: top.hash,
        ...(top.reference ? { faceReference: top.reference } : {}),
        diameter: BORE_DIAMETER,
        depthMode: 'blind',
        depth: 8,
        position: { u: 0, v: 0 }
      }).document;
      source = { ...source, derived: await adapter.syncDocument(source) };
      expect(source.derived.warnings).toEqual([]);
      boreStep = await adapter.exportStep(source, [getLatestBodyId(source)!]);
    });

    afterAll(() => {
      adapter.dispose();
    });

    async function recognizeBore(units: UnitSystem) {
      const imported = importStepBody(
        {
          ...createProjectDocument(
            `Imported bore ${units}`,
            toUserId('user_bore_import')
          ),
          units
        },
        {
          name: 'Imported bore plate',
          artifactId: `artifact_imported_bore_${units}`,
          sourceName: 'bore-plate.step',
          stepText: boreStep
        }
      ).document;
      const document = {
        ...imported,
        derived: await adapter.syncDocument(imported)
      };
      const bodyId = document.bodyOrder[0]!;
      const topology = document.derived.bodyRepresentations[bodyId]!.topology!;
      const bore = topology.faces.find(
        (face) => face.geometry?.surfaceType === 'cylinder'
      )!;
      const published = topology.recognizedImportedFeatures?.find(
        (feature) => feature.kind === 'blind-cylindrical-hole'
      );
      const onDemand = await adapter.recognizeImportedFace({
        document,
        bodyId,
        faceHash: bore.hash,
        ...(bore.reference?.kind === 'face'
          ? { faceReference: bore.reference }
          : {})
      });
      expect(onDemand.kind).toBe('recognized');
      return {
        published:
          published?.kind === 'blind-cylindrical-hole'
            ? published.diameter
            : undefined,
        onDemand: onDemand.dimensions?.diameter
      };
    }

    it('reads the bore in millimetres in a millimetre document', async () => {
      const { published, onDemand } = await recognizeBore('mm');
      expect(published).toBeCloseTo(BORE_DIAMETER, 6);
      expect(onDemand).toBeCloseTo(BORE_DIAMETER, 6);
    });

    it('reads the bore in inches in an inch document, as the measure pass does', async () => {
      const { published, onDemand } = await recognizeBore('inch');
      expect(published).toBeCloseTo(BORE_DIAMETER / 25.4, 6);
      expect(onDemand).toBeCloseTo(BORE_DIAMETER / 25.4, 6);
    });
  }
);
