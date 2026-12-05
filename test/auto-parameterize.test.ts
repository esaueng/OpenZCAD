import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCadDocumentDigest,
  parseCadPatchProposal,
  type CadPatchOperation,
  type CadPatchProposal,
  type CadSelectionContext
} from '@openzcad/ai-contracts';
import { createAutoParameterizeProposal } from '@openzcad/ai-contracts/auto-parameterize';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch
} from '@openzcad/command-system';
import {
  createProjectDocument,
  getLatestSketchId,
  findSketch,
  importStepBody,
  listFeaturesInOrder,
  listParameters
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  edgeTopologyWitnessHash,
  toUserId,
  type DirectEditOperation,
  type FaceTopologyReferenceV5,
  type ProjectDocument
} from '@openzcad/shared';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  frameForPlaneRef,
  projectableCurveFromTopology,
  projectEdgeToSketch
} from '@openzcad/geometry';
import type { BodyId, SketchObjectData } from '@openzcad/shared';

const noSelection: CadSelectionContext = {
  featureIds: [],
  bodyIds: [],
  topologies: []
};

type FaceDistanceEdit = Extract<
  DirectEditOperation,
  { kind: 'set-face-distance' }
>;

function faceDistanceEdits(proposal: CadPatchProposal): FaceDistanceEdit[] {
  return proposal.operations.flatMap((operation) =>
    operation.kind === 'add_direct_edit' &&
    operation.operation.kind === 'set-face-distance'
      ? [operation.operation]
      : []
  );
}

type DirectEditPatchOperation = Extract<
  CadPatchOperation,
  { kind: 'add_direct_edit' }
>;

function directEditPatchOperations(
  proposal: CadPatchProposal
): DirectEditPatchOperation[] {
  return proposal.operations.flatMap((operation) =>
    operation.kind === 'add_direct_edit' ? [operation] : []
  );
}

function parameterPatchOperations(
  proposal: CadPatchProposal
): Array<Extract<CadPatchOperation, { kind: 'set_parameter' }>> {
  return proposal.operations.flatMap((operation) =>
    operation.kind === 'set_parameter' ? [operation] : []
  );
}

function nativeDocument(): ProjectDocument {
  const manager = new CommandManager(
    createProjectDocument('Native literals', toUserId('user_auto'))
  );
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Mount Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    })
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Bolt Profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'circle',
          radius: '3',
          centerX: 10,
          centerY: 0
        }
      ]
    })
  );
  return manager.document;
}

async function importedTwoHoleDocument(
  adapter: ExactKernelAdapter
): Promise<ProjectDocument> {
  const source = new CommandManager(
    createProjectDocument('Two-hole source', toUserId('user_auto_two_holes'))
  );
  source.execute(
    commandFactories.addPrimitive({
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 30, height: 20, depth: 8 }
    })
  );

  const topFace = (
    document: ProjectDocument,
    bodyId: ProjectDocument['bodyOrder'][number]
  ) => {
    const body = document.derived.bodyRepresentations[bodyId];
    const face = body?.topology?.faces.find(
      (candidate) =>
        candidate.geometry?.surfaceType === 'plane' &&
        Math.abs(candidate.geometry.center.z - 8) <= 1e-6
    );
    if (!face) {
      throw new Error('Expected the plate top face.');
    }
    return face;
  };

  source.document.derived = await adapter.syncDocument(source.document);
  const plateBodyId = source.document.bodyOrder[0]!;
  const firstTop = topFace(source.document, plateBodyId);
  source.execute(
    commandFactories.holeBody({
      name: 'First bore',
      targetBodyId: plateBodyId,
      faceHash: firstTop.hash,
      ...(firstTop.reference ? { faceReference: firstTop.reference } : {}),
      style: 'simple',
      diameter: 4,
      depthMode: 'through',
      position: { u: -6, v: 0 }
    })
  );

  source.document.derived = await adapter.syncDocument(source.document);
  const firstHoleBodyId = source.document.bodyOrder.at(-1)!;
  const secondTop = topFace(source.document, firstHoleBodyId);
  source.execute(
    commandFactories.holeBody({
      name: 'Second bore',
      targetBodyId: firstHoleBodyId,
      faceHash: secondTop.hash,
      ...(secondTop.reference ? { faceReference: secondTop.reference } : {}),
      style: 'simple',
      diameter: 4,
      depthMode: 'through',
      position: { u: 6, v: 0 }
    })
  );

  const twoHoleBodyId = source.document.bodyOrder.at(-1)!;
  source.document.derived = await adapter.syncDocument(source.document);
  expect(source.document.derived.warnings).toEqual([]);
  const stepText = await adapter.exportStep(source.document, [twoHoleBodyId]);

  const imported = new CommandManager(
    createProjectDocument(
      'Imported two-hole plate',
      toUserId('user_auto_import')
    )
  );
  imported.execute(
    commandFactories.importStep({
      name: 'Imported two-hole plate',
      artifactId: 'artifact_two_hole_plate',
      sourceName: 'two-hole-plate.step',
      stepText
    })
  );
  imported.document.derived = await adapter.syncDocument(imported.document);
  expect(imported.document.derived.warnings).toEqual([]);
  return imported.document;
}

async function importedRecognizedHoleDocument(
  adapter: ExactKernelAdapter,
  style: 'blind' | 'counterbore' | 'countersink'
): Promise<ProjectDocument> {
  const source = new CommandManager(
    createProjectDocument(
      'Recognized-hole source',
      toUserId('user_auto_recognized_source')
    )
  );
  source.execute(
    commandFactories.addPrimitive({
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 24, depth: 12 }
    })
  );

  const hole =
    style === 'counterbore'
      ? {
          name: 'Counterbore',
          style: 'counterbore' as const,
          counterboreDiameter: 10,
          counterboreDepth: 3
        }
      : style === 'countersink'
        ? {
            name: 'Countersink',
            style: 'countersink' as const,
            countersinkDiameter: 10,
            countersinkAngleDeg: 90
          }
        : { name: 'Blind bore', style: 'simple' as const };
  source.document.derived = await adapter.syncDocument(source.document);
  const targetBodyId = source.document.bodyOrder.at(-1)!;
  const top = source.document.derived.bodyRepresentations[
    targetBodyId
  ]?.topology?.faces.find(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.z ?? 0) > 0.9
  );
  if (!top) {
    throw new Error(`Expected a top face before ${hole.name}.`);
  }
  source.execute(
    commandFactories.holeBody({
      ...hole,
      targetBodyId,
      faceHash: top.hash,
      ...(top.reference ? { faceReference: top.reference } : {}),
      diameter: 5,
      depthMode: 'blind',
      depth: 8,
      position: { u: 0, v: 0 }
    })
  );

  const resultBodyId = source.document.bodyOrder.at(-1)!;
  source.document.derived = await adapter.syncDocument(source.document);
  expect(source.document.derived.warnings).toEqual([]);
  const stepText = await adapter.exportStep(source.document, [resultBodyId]);
  const imported = new CommandManager(
    createProjectDocument(
      'Imported recognized holes',
      toUserId('user_auto_recognized_import')
    )
  );
  imported.execute(
    commandFactories.importStep({
      name: 'Imported recognized holes',
      artifactId: `artifact_recognized_${style}`,
      sourceName: `recognized-${style}.step`,
      stepText
    })
  );
  imported.document.derived = await adapter.syncDocument(imported.document);
  expect(imported.document.derived.warnings).toEqual([]);
  return imported.document;
}

async function importedShaprBoxDocument(
  adapter: ExactKernelAdapter
): Promise<ProjectDocument> {
  const source = new CommandManager(
    createProjectDocument('Shapr box source', toUserId('user_shapr_box_source'))
  );
  source.execute(
    commandFactories.addPrimitive({
      name: 'Source Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 12, depth: 8 }
    })
  );
  source.document.derived = await adapter.syncDocument(source.document);
  const stepText = await adapter.exportStep(source.document, [
    source.document.bodyOrder[0]!
  ]);
  const checksum = 'a'.repeat(64);
  const imported = new CommandManager(
    createProjectDocument('Guided Shapr box', toUserId('user_shapr_box_import'))
  );
  imported.execute(
    commandFactories.importShaprGuided({
      step: {
        name: 'Imported Shapr Box',
        artifactId: checksum,
        sourceName: 'box.step',
        stepText
      },
      migration: {
        representation: 'openzcad-shapr-migration',
        version: 1,
        sourceName: 'box.shapr',
        sourceChecksumSha256: 'b'.repeat(64),
        companionStepName: 'box.step',
        companionStepChecksumSha256: checksum,
        createdAt: '2026-08-26T12:00:00.000Z',
        schema: {
          workspaceSchemaVersion: 269,
          schemaVersion: 307_000,
          historyVersion: 100,
          projectVersion: 249_000
        },
        units: {
          source: 'metre-candidate',
          evidence: 'inferred',
          documentScaleCandidate: 1_000
        },
        summary: {
          historyNodeCount: 1,
          sketchCount: 0,
          curveCount: 0,
          constraintCount: 0,
          importedBodyCount: 1,
          importedPrototypeCount: 1,
          revisionBlockCount: 0,
          revisionDeltaCount: 0
        },
        operations: [
          {
            sourceNodeId: 1,
            name: 'Import 01',
            kind: 'import',
            status: 'unsupported',
            numericCandidates: [],
            diagnostic: 'Preserved by exact STEP geometry.'
          }
        ],
        diagnostics: [],
        semanticReplay: {
          status: 'not-applied',
          reason: 'Source history does not prove topology correspondence.'
        },
        privateDataOmitted: true
      }
    })
  );
  imported.document.derived = await adapter.syncDocument(imported.document);
  expect(imported.document.derived.warnings).toEqual([]);
  expect(imported.document.shaprImportOrder).toHaveLength(1);
  return imported.document;
}

describe('assistant auto-parameterization', () => {
  it('preflights and atomically applies ordinary and unlinked dimensions beside linked projections', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      const manager = new CommandManager(
        createProjectDocument(
          'Mixed projections',
          toUserId('user_auto_projection')
        )
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Source rim',
          primitiveKind: 'cylinder',
          dimensions: { radius: '4 mm', height: '6 mm' }
        })
      );
      const sourceId = manager.document.bodyOrder[0]!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Line source',
          primitiveKind: 'box',
          dimensions: { width: '2 mm', height: '3 mm', depth: '4 mm' }
        })
      );
      const lineSourceId = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Tilted rim',
          targetBodyId: sourceId,
          copy: true,
          translation: { x: 20, y: 0, z: 0 },
          rotationDeg: { x: 45, y: 0, z: 0 }
        })
      );
      const tiltedId = manager.document.bodyOrder.at(-1)!;
      manager.document.derived = await adapter.syncDocument(manager.document);
      const plane = { type: 'canonical', plane: 'XY', offset: 8 } as const;
      const basis = frameForPlaneRef(plane, Number);
      const project = (
        bodyId: BodyId,
        curveType: string,
        kind: SketchObjectData['objectKind']
      ): SketchObjectData => {
        const edge = manager.document.derived.bodyRepresentations[
          bodyId
        ]!.topology!.edges.find(
          (edge) => edge.curve?.type === curveType && edge.reference
        );
        if (!edge?.reference)
          throw new Error('Expected a verified source edge.');
        const projected = projectEdgeToSketch(
          projectableCurveFromTopology(edge),
          basis
        );
        if (projected.status !== 'projected') throw new Error(projected.reason);
        expect(projected.data.objectKind).toBe(kind);
        return {
          ...projected.data,
          projection: {
            mode: 'linked',
            source: { bodyId, edgeReference: edge.reference }
          }
        };
      };
      const circle = project(sourceId, 'CIRCLE', 'circle');
      const ellipse = project(tiltedId, 'CIRCLE', 'ellipse');
      const line = project(lineSourceId, 'LINE', 'line');
      manager.execute(
        commandFactories.addSketch({
          name: 'Mixed',
          planeRef: plane,
          objects: [
            circle,
            ellipse,
            line,
            { ...circle, projection: { mode: 'unlinked' } },
            { objectKind: 'circle', centerX: 40, centerY: 0, radius: 3 },
            {
              objectKind: 'ellipse',
              centerX: 60,
              centerY: 0,
              radiusX: 5,
              radiusY: 2,
              rotationDeg: 0
            },
            {
              objectKind: 'ellipse',
              centerX: 80,
              centerY: 0,
              radiusX: 5,
              radiusY: 2,
              rotationDeg: 0,
              startParamDeg: 0,
              endParamDeg: 90
            }
          ]
        })
      );
      const sketch = findSketch(
        manager.document,
        manager.document.sketchOrder[0]!
      )!;
      const linkedIds = sketch.objectIds.slice(0, 3);
      const editableIds = sketch.objectIds.slice(3);
      manager.document.derived = await adapter.syncDocument(manager.document);
      for (const id of linkedIds)
        expect(manager.document.derived.sketchProjections?.[id]).toEqual({
          status: 'current'
        });
      const before = structuredClone(manager.document);
      const proposal = createAutoParameterizeProposal(
        manager.document,
        noSelection
      );
      expect(proposal).not.toBeNull();
      const parsed = parseCadPatchProposal(
        structuredClone(proposal),
        createCadDocumentDigest(manager.document)
      );
      const bindings = parsed.operations.flatMap((operation) =>
        operation.kind === 'set_sketch_dimension' ? [operation] : []
      );
      expect(bindings.length).toBeGreaterThan(0);
      expect(
        bindings.some((operation) =>
          linkedIds.some((id) => id === operation.objectId)
        )
      ).toBe(false);
      for (const id of editableIds)
        expect(bindings.some((operation) => operation.objectId === id)).toBe(
          true
        );
      expect(
        bindings
          .filter((operation) => operation.objectId === editableIds[2])
          .map((operation) => operation.field)
      ).not.toContain('startParamDeg');
      expect(
        bindings
          .filter((operation) => operation.objectId === editableIds[3])
          .map((operation) => operation.field)
      ).toEqual(expect.arrayContaining(['startParamDeg', 'endParamDeg']));
      expect(
        parsed.assumptions.some((message) =>
          message.startsWith('Line and arc coordinates')
        )
      ).toBe(false);
      const preflight = await preflightCadPatch(
        manager.document,
        parsed,
        (candidate) => adapter.syncDocument(candidate)
      );
      expect(manager.document).toEqual(before);
      manager.runTransaction(
        'Auto-parameterize mixed geometry',
        preflight.commands
      );
      expect(manager.document.editHistory!.cursor).toBe(
        before.editHistory!.cursor + 1
      );
      expect(listParameters(manager.document)).toHaveLength(
        parameterPatchOperations(parsed).length
      );
      for (const id of linkedIds)
        expect(manager.document.nodes[id]).toEqual(before.nodes[id]);
      for (const binding of bindings) {
        expect(manager.document.nodes[binding.objectId]).toMatchObject({
          data: { [binding.field]: binding.value }
        });
      }
      manager.undo();
      for (const id of sketch.objectIds)
        expect(manager.document.nodes[id]).toEqual(before.nodes[id]);
      expect(listParameters(manager.document)).toEqual([]);
    } finally {
      adapter.dispose();
    }
  });

  it('skips linked projections while applying ordinary and unlinked sketch parameters atomically', () => {
    const manager = new CommandManager(nativeDocument());
    const bodyId = manager.document.bodyOrder[0]!;
    const source = {
      bodyId,
      edgeReference: {
        kind: 'edge' as const,
        producingFeatureId: manager.document.featureOrder[0]!,
        lineageName: 'projection-source',
        currentHash: 7,
        witnessVersion: 1 as const,
        witness: {
          curveType: 'CIRCLE',
          length: Math.round(8 * Math.PI * 1_000_000),
          closed: true as const,
          center: [0, 0, 0] as [number, number, number],
          axis: [0, 0, 1_000_000] as [number, number, number]
        }
      }
    };
    source.edgeReference.currentHash = edgeTopologyWitnessHash(
      source.edgeReference.witness
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Mixed projections',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'circle',
            radius: 4,
            centerX: 2,
            centerY: 3,
            projection: { mode: 'linked', source }
          },
          {
            objectKind: 'ellipse',
            radiusX: 4,
            radiusY: 3,
            centerX: 2,
            centerY: 3,
            rotationDeg: 30,
            projection: { mode: 'linked', source }
          },
          {
            objectKind: 'line',
            x1: 1,
            y1: 2,
            x2: 3,
            y2: 4,
            projection: { mode: 'linked', source }
          },
          {
            objectKind: 'ellipse',
            radiusX: 5,
            radiusY: 2,
            centerX: 0,
            centerY: 0,
            rotationDeg: 0,
            projection: { mode: 'unlinked' }
          }
        ]
      })
    );
    const document = manager.document;
    const sketchFeature = listFeaturesInOrder(document).at(-1)!;
    if (sketchFeature.data.featureKind !== 'sketch')
      throw new Error('Expected sketch');
    const sketch = findSketch(document, sketchFeature.data.sketchId)!;
    const linkedIds = sketch.objectIds.slice(0, 3);
    const proposal = createAutoParameterizeProposal(document, noSelection)!;
    const bindings = proposal.operations.filter(
      (operation) => operation.kind === 'set_sketch_dimension'
    );
    expect(
      bindings.some((operation) =>
        linkedIds.some((id) => id === operation.objectId)
      )
    ).toBe(false);
    expect(
      bindings.some(
        (operation) =>
          operation.objectId === sketch.objectIds[3] &&
          operation.field === 'radiusX'
      )
    ).toBe(true);
    const parsed = parseCadPatchProposal(structuredClone(proposal));
    const applied = new CommandManager(document).runTransaction(
      'Apply mixed parameters',
      commandsForCadPatch(document, parsed)
    );
    for (const id of linkedIds)
      expect(applied.nodes[id]).toEqual(document.nodes[id]);
    expect(listParameters(applied).length).toBeGreaterThan(5);
    const unlinked = applied.nodes[sketch.objectIds[3]!];
    if (
      unlinked?.kind !== 'sketch-object' ||
      unlinked.data.objectKind !== 'ellipse'
    )
      throw new Error('Expected the unlinked ellipse');
    expect(typeof unlinked.data.radiusX).toBe('string');
    expect(typeof unlinked.data.radiusY).toBe('string');
    expect(unlinked.data.projection).toEqual({ mode: 'unlinked' });
    // Linked lines must not inflate the warning about editable relational fields.
    expect(proposal.assumptions.join(' ')).not.toMatch(
      /Line and arc coordinates/
    );
  });

  it('binds native feature and safe sketch literals in one replayable patch', () => {
    const document = nativeDocument();
    const proposal = createAutoParameterizeProposal(document, noSelection);

    expect(proposal?.preserveGeometry).toBe(true);
    expect(
      proposal?.operations.filter(
        (operation) => operation.kind === 'set_parameter'
      )
    ).toHaveLength(5);
    expect(proposal?.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'set_feature_dimension',
          field: 'width',
          value: 'mount_block_width'
        }),
        expect.objectContaining({
          kind: 'set_sketch_dimension',
          field: 'radius',
          value: 'bolt_profile_circle_1_radius'
        }),
        expect.objectContaining({
          kind: 'set_sketch_dimension',
          field: 'centerX',
          value: 'bolt_profile_circle_1_center_x'
        })
      ])
    );

    const parsed = parseCadPatchProposal(structuredClone(proposal));
    const applied = new CommandManager(document).runTransaction(
      'Auto-parameterize',
      commandsForCadPatch(document, parsed)
    );
    expect(listParameters(applied).map((parameter) => parameter.name)).toEqual(
      expect.arrayContaining([
        'mount_block_width',
        'mount_block_height',
        'mount_block_depth',
        'bolt_profile_circle_1_radius',
        'bolt_profile_circle_1_center_x'
      ])
    );
    const primitive = listFeaturesInOrder(applied).find(
      (feature) => feature.name === 'Mount Block'
    )!;
    expect(primitive.data).toMatchObject({
      dimensions: {
        width: 'mount_block_width',
        height: 'mount_block_height',
        depth: 'mount_block_depth'
      }
    });
    const sketchFeature = listFeaturesInOrder(applied).find(
      (feature) => feature.name === 'Bolt Profile'
    )!;
    if (sketchFeature.data.featureKind !== 'sketch') {
      throw new Error('expected sketch feature');
    }
    const sketch = findSketch(applied, sketchFeature.data.sketchId)!;
    const object = applied.nodes[sketch.objectIds[0]!]!;
    expect(object).toMatchObject({
      kind: 'sketch-object',
      data: {
        radius: 'bolt_profile_circle_1_radius',
        centerX: 'bolt_profile_circle_1_center_x',
        centerY: 0
      }
    });
  });

  it('limits a selected body to its own history branch', () => {
    const manager = new CommandManager(
      createProjectDocument('Two bodies', toUserId('user_auto_scope'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Selected Plate',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 20, depth: 4 }
      })
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Other Plate',
        primitiveKind: 'box',
        dimensions: { width: 90, height: 80, depth: 7 }
      })
    );
    const selectedBodyId = manager.document.bodyOrder[0]!;
    const selectedFeatureId = manager.document.featureOrder[0]!;
    const otherFeatureId = manager.document.featureOrder[1]!;

    const proposal = createAutoParameterizeProposal(manager.document, {
      featureIds: [],
      bodyIds: [selectedBodyId],
      topologies: []
    });
    const bindings = proposal?.operations.filter(
      (operation) => operation.kind === 'set_feature_dimension'
    );
    expect(bindings).toHaveLength(3);
    expect(bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ featureId: selectedFeatureId })
      ])
    );
    expect(bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ featureId: otherFeatureId })
      ])
    );
  });

  it('reaches the body whose face an extrude starts at (F01, v172)', () => {
    const manager = new CommandManager(
      createProjectDocument('Start face', toUserId('user_auto_start'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 20, depth: 4 }
      })
    );
    const blockBodyId = manager.document.bodyOrder[0]!;
    const blockFeatureId = manager.document.featureOrder[0]!;
    manager.execute(
      commandFactories.addSketch({
        name: 'Riser sketch',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'rectangle',
            width: 4,
            height: 4,
            centerX: 5,
            centerY: 5
          }
        ]
      })
    );
    const sketchId = getLatestSketchId(manager.document)!;
    const point = { x: 15, y: 10, z: 4 };
    // The block's top face, as a lineage-qualified start plane.
    const startPlane = {
      type: 'face',
      bodyId: blockBodyId,
      faceReference: { kind: 'face', currentHash: 1 },
      sourceCentroid: point,
      sourceCenter: point,
      sourceNormal: { x: 0, y: 0, z: 1 },
      frame: {}
    } as never;
    manager.execute(
      commandFactories.extrudeSketch({
        name: 'Riser',
        sketchId,
        distance: 6,
        startPlane
      })
    );
    const riserBodyId = manager.document.bodyOrder.at(-1)!;
    const proposal = createAutoParameterizeProposal(manager.document, {
      featureIds: [],
      bodyIds: [riserBodyId],
      topologies: []
    });
    // The block's depth sets where the riser starts, so it is in scope.
    expect(
      proposal?.operations.filter(
        (operation) => operation.kind === 'set_feature_dimension'
      )
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ featureId: blockFeatureId })
      ])
    );
  });

  it('reaches a guided sweep\u2019s rail sketch when scoping to its body', () => {
    // A guide rail is one of the sketches the sweep is built from, so the
    // backwards history walk has to reach it; leaving it out silently drops
    // the rail's dimensions from the proposal. The rail here is a circle
    // because line and arc coordinates are deliberately never proposed, so a
    // circle is the only rail shape whose dimension is observable at all.
    const manager = new CommandManager(
      createProjectDocument('Guided scope', toUserId('user_auto_guided'))
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Profile',
        plane: 'XY',
        offset: 0,
        object: { objectKind: 'circle', radius: 2, centerX: 0, centerY: 0 }
      })
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        object: { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
      })
    );
    manager.execute(
      commandFactories.addSketch({
        name: 'Rail',
        plane: 'XZ',
        offset: 10,
        object: { objectKind: 'circle', radius: 7, centerX: 0, centerY: 0 }
      })
    );
    const [profileSketchId, pathSketchId, railSketchId] =
      manager.document.sketchOrder;
    const entityIds = (sketchId: typeof pathSketchId) =>
      findSketch(manager.document, sketchId!)!.objectIds;
    manager.execute(
      commandFactories.sweepProfile({
        name: 'Guided sweep',
        profile: {
          sketchId: profileSketchId!,
          profile: {
            profileId: 'profile_1',
            regionFingerprint: 1,
            samplePoint: { x: 0, y: 0 },
            sourceArea: 12.57,
            sourceEntityIds: entityIds(profileSketchId)
          }
        },
        path: { sketchId: pathSketchId!, entityIds: entityIds(pathSketchId) },
        mode: 'standard',
        guide: { sketchId: railSketchId!, entityIds: entityIds(railSketchId) }
      })
    );

    const proposal = createAutoParameterizeProposal(manager.document, {
      featureIds: [],
      bodyIds: [manager.document.bodyOrder[0]!],
      topologies: []
    });
    expect(proposal?.operations).toContainEqual({
      kind: 'set_parameter',
      name: 'rail_circle_1_radius',
      expression: '7'
    });
    expect(proposal?.operations).toContainEqual({
      kind: 'set_parameter',
      name: 'profile_circle_1_radius',
      expression: '2'
    });
  });

  it('reaches the box under a hole when scoping to the filleted body', () => {
    // A Hole consumes its target body. Without a hole case the backwards
    // walk stopped at the drilled body, so selecting the filleted result
    // proposed the fillet radius but never the Box it was all cut from.
    const manager = new CommandManager(
      createProjectDocument('Drilled scope', toUserId('user_auto_drilled'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 20, depth: 10 }
      })
    );
    manager.execute(
      commandFactories.holeBody({
        name: 'Hole',
        targetBodyId: manager.document.bodyOrder.at(-1)!,
        faceHash: 1,
        style: 'simple',
        diameter: 5,
        depthMode: 'through',
        position: { u: 0, v: 0 }
      })
    );
    manager.execute(
      commandFactories.filletEdges({
        name: 'Fillet',
        targetBodyId: manager.document.bodyOrder.at(-1)!,
        edgeHashes: [123],
        size: 1
      })
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Other',
        primitiveKind: 'box',
        dimensions: { width: 90, height: 80, depth: 7 }
      })
    );
    const filletedBodyId = manager.document.bodyOrder.at(-2)!;

    const proposal = createAutoParameterizeProposal(manager.document, {
      featureIds: [],
      bodyIds: [filletedBodyId],
      topologies: []
    });
    expect(
      parameterPatchOperations(proposal!).map((operation) => operation.name)
    ).toEqual(expect.arrayContaining(['box_width', 'box_height', 'box_depth']));
    expect(proposal?.operations).toContainEqual({
      kind: 'set_parameter',
      name: 'fillet_radius',
      expression: '1'
    });
    expect(
      parameterPatchOperations(proposal!).map((operation) => operation.name)
    ).not.toEqual(expect.arrayContaining(['other_width']));
  });

  it.each([
    ['positive', 'bodyId'],
    ['negative', 'secondBodyId']
  ] as const)(
    'reaches the box under a split from its %s half',
    (_half, idField) => {
      // A Split consumes its target and owns two halves: the positive one is
      // the feature's own body, the negative one rides in its data. Either
      // half has to lead the walk back through the split to the Box.
      const manager = new CommandManager(
        createProjectDocument('Split scope', toUserId('user_auto_split'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 40, height: 20, depth: 10 }
        })
      );
      manager.execute(
        commandFactories.splitBody({
          name: 'Split',
          targetBodyId: manager.document.bodyOrder.at(-1)!,
          plane: {
            origin: { x: 20, y: 0, z: 0 },
            normal: { x: 1, y: 0, z: 0 }
          }
        })
      );
      const split = listFeaturesInOrder(manager.document).at(-1)!;
      if (split.data.featureKind !== 'split') {
        throw new Error('expected split feature');
      }
      const halfBodyId =
        idField === 'bodyId' ? split.bodyId! : split.data.secondBodyId;
      manager.execute(
        commandFactories.filletEdges({
          name: 'Fillet',
          targetBodyId: halfBodyId,
          edgeHashes: [123],
          size: 1
        })
      );
      const filletedBodyId = manager.document.bodyOrder.at(-1)!;

      const proposal = createAutoParameterizeProposal(manager.document, {
        featureIds: [],
        bodyIds: [filletedBodyId],
        topologies: []
      });
      expect(
        parameterPatchOperations(proposal!).map((operation) => operation.name)
      ).toEqual(
        expect.arrayContaining([
          'box_width',
          'box_height',
          'box_depth',
          'fillet_radius'
        ])
      );
    }
  );

  describe('selected-body scope across suppression', () => {
    function chain(kind: 'hole' | 'fillet' | 'mirror' | 'primitive') {
      const manager = new CommandManager(
        createProjectDocument(
          'Suppressed scope',
          toUserId('user_auto_suppressed')
        )
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 40, height: 20, depth: 10 }
        })
      );
      const targetBodyId = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        kind === 'hole'
          ? commandFactories.holeBody({
              name: 'Paused',
              targetBodyId,
              faceHash: 1,
              style: 'simple',
              diameter: 5,
              depthMode: 'through',
              position: { u: 0, v: 0 }
            })
          : kind === 'fillet'
            ? commandFactories.filletEdges({
                name: 'Paused',
                targetBodyId,
                edgeHashes: [123],
                size: 1
              })
            : kind === 'mirror'
              ? commandFactories.mirrorBody({
                  name: 'Paused',
                  targetBodyId,
                  plane: {
                    origin: { x: 0, y: 0, z: 0 },
                    normal: { x: 1, y: 0, z: 0 }
                  }
                })
              : commandFactories.addPrimitive({
                  name: 'Paused',
                  primitiveKind: 'box',
                  dimensions: { width: 90, height: 80, depth: 7 }
                })
      );
      const paused = listFeaturesInOrder(manager.document).at(-1)!;
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: paused.id,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        })
      );
      manager.execute(
        commandFactories.filletEdges({
          name: 'Finish',
          targetBodyId: paused.bodyId!,
          edgeHashes: [123],
          size: 2
        })
      );
      const propose = () =>
        createAutoParameterizeProposal(manager.document, {
          featureIds: [],
          bodyIds: [manager.document.bodyOrder.at(-1)!],
          topologies: []
        })!;
      return { manager, paused, propose };
    }

    it.each(['hole', 'fillet'] as const)(
      'reaches Box through a manually suppressed %s without proposing its own dimensions',
      (kind) => {
        const { paused, propose } = chain(kind);
        const proposal = propose();
        expect(
          parameterPatchOperations(proposal).map((operation) => operation.name)
        ).toEqual(['box_width', 'box_height', 'box_depth', 'finish_radius']);
        expect(proposal.operations).not.toContainEqual(
          expect.objectContaining({ featureId: paused.featureId })
        );
      }
    );

    it('does not cross a rollback pause even when it is manually suppressed too', () => {
      const { manager, paused, propose } = chain('fillet');
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: paused.id,
          metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
        })
      );
      expect(
        parameterPatchOperations(propose()).map((operation) => operation.name)
      ).toEqual(['finish_radius']);
    });

    it.each(['mirror', 'primitive'] as const)(
      'keeps the unavailable result of a suppressed %s out of upstream scope',
      (kind) => {
        expect(
          parameterPatchOperations(chain(kind).propose()).map(
            (operation) => operation.name
          )
        ).toEqual(['finish_radius']);
      }
    );

    it('does not invent a source when the suppressed input producer is missing', () => {
      const { manager, propose } = chain('fillet');
      const box = listFeaturesInOrder(manager.document)[0]!;
      delete manager.document.nodes[box.id];
      expect(
        parameterPatchOperations(propose()).map((operation) => operation.name)
      ).toEqual(['finish_radius']);
    });

    it('follows only the first operand of a suppressed boolean', () => {
      const manager = new CommandManager(
        createProjectDocument(
          'Suppressed boolean scope',
          toUserId('user_auto_suppressed')
        )
      );
      for (const name of ['Target', 'Tool']) {
        manager.execute(
          commandFactories.addPrimitive({
            name,
            primitiveKind: 'box',
            dimensions: { width: 40, height: 20, depth: 10 }
          })
        );
      }
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Paused union',
          operation: 'union',
          targetBodyIds: [...manager.document.bodyOrder]
        })
      );
      const paused = listFeaturesInOrder(manager.document).at(-1)!;
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: paused.id,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        })
      );
      const proposal = createAutoParameterizeProposal(manager.document, {
        featureIds: [],
        bodyIds: [paused.bodyId!],
        topologies: []
      })!;
      expect(
        parameterPatchOperations(proposal).map((operation) => operation.name)
      ).toEqual(['target_width', 'target_height', 'target_depth']);
    });
  });

  it('creates an identity-safe exact parameter binding for an imported through-hole', () => {
    const imported = importStepBody(
      createProjectDocument('Imported tube', toUserId('user_auto_step')),
      {
        name: 'Imported Tube',
        artifactId: 'artifact_tube',
        sourceName: 'tube.step',
        stepText: 'ISO-10303-21;END-ISO-10303-21;'
      }
    );
    const bodyId = imported.bodyId;
    const feature = listFeaturesInOrder(imported.document)[0]!;
    const faceReference: FaceTopologyReferenceV5 = {
      kind: 'face',
      producingFeatureId: feature.featureId,
      lineageName: 'imported.face.bore',
      currentHash: 501,
      witnessVersion: 1,
      witness: {
        surfaceType: 'cylinder',
        perimeter: 251327,
        centroid: [0, 0, 5000],
        analytic: {
          kind: 'cylinder',
          axis: [0, 0, 1000],
          axisFoot: [0, 0, 0],
          radius: 4000
        },
        closure: { u: 'closed', v: 'open' }
      }
    };
    imported.document.derived = {
      bodyRepresentations: {
        [bodyId]: {
          bodyId,
          name: 'Imported Tube',
          source: 'imported-step',
          mesh: {
            kind: 'mesh',
            vertices: new Float32Array(),
            indices: new Uint32Array()
          },
          faceCount: 1,
          color: '#fff',
          exportableStep: true,
          consumed: false,
          volume: 100,
          bbox: {
            min: { x: -10, y: -10, z: 0 },
            max: { x: 10, y: 10, z: 10 }
          },
          topology: {
            faces: [
              {
                topologyId: 'face:bore',
                hash: 501,
                reference: faceReference,
                triangleStart: 0,
                triangleCount: 0,
                geometry: {
                  surfaceType: 'cylinder',
                  area: 251.327412,
                  center: { x: 0, y: 0, z: 5 },
                  radius: 4,
                  diameter: 8,
                  axisStart: { x: 0, y: 0, z: 0 },
                  axisEnd: { x: 0, y: 0, z: 10 },
                  axialLength: 10,
                  featureType: 'through-hole',
                  editableDimension: 'diameter'
                }
              }
            ],
            edges: []
          }
        }
      },
      exportableBodyIds: [bodyId],
      warnings: [],
      updatedAt: imported.document.derived.updatedAt
    };

    const proposal = createAutoParameterizeProposal(imported.document, {
      featureIds: [],
      bodyIds: [bodyId],
      topologies: []
    });
    expect(proposal?.operations).toContainEqual({
      kind: 'set_parameter',
      name: 'imported_tube_hole_1_diameter',
      expression: '8'
    });
    const directEdit = proposal?.operations.find(
      (operation) => operation.kind === 'add_direct_edit'
    );
    expect(directEdit).toMatchObject({
      targetBodyId: bodyId,
      operation: {
        kind: 'resize-through-hole',
        faceReference,
        diameter: 'imported_tube_hole_1_diameter',
        parameterBinding: true
      }
    });
    const parsed = parseCadPatchProposal(structuredClone(proposal));
    expect(parsed.operations).toHaveLength(2);
    const parameterized = new CommandManager(imported.document).runTransaction(
      'Auto-parameterize imported hole',
      commandsForCadPatch(imported.document, parsed)
    );
    expect(
      createAutoParameterizeProposal(parameterized, {
        featureIds: [],
        bodyIds: [bodyId],
        topologies: []
      })
    ).toBeNull();
  });

  it('keeps chamfered-entry holes measured without advertising uneditable controls', () => {
    const imported = importStepBody(
      createProjectDocument(
        'Hammer-holder acceptance shape',
        toUserId('user_auto_hammer')
      ),
      {
        name: 'Hammer Holder',
        artifactId: 'artifact_hammer_holder',
        sourceName: 'Hammer Holder v4.step',
        stepText: 'ISO-10303-21;END-ISO-10303-21;'
      }
    );
    const bodyId = imported.bodyId;
    const feature = listFeaturesInOrder(imported.document)[0]!;
    const reference = (
      hash: number,
      index: number
    ): FaceTopologyReferenceV5 => ({
      kind: 'face',
      producingFeatureId: feature.featureId,
      lineageName: `imported.face.counterbore.${index}`,
      currentHash: hash,
      witnessVersion: 1,
      witness: {
        surfaceType: 'cylinder',
        perimeter: 314159,
        centroid: [index * 1000, 0, 7000],
        analytic: {
          kind: 'cylinder',
          axis: [0, 0, 1000],
          axisFoot: [index * 1000, 0, 0],
          radius: 5000
        },
        closure: { u: 'closed', v: 'open' }
      }
    });
    const firstReference = reference(701, 1);
    const secondReference = reference(702, 2);
    imported.document.derived = {
      bodyRepresentations: {
        [bodyId]: {
          bodyId,
          name: 'Hammer Holder',
          source: 'imported-step',
          mesh: {
            kind: 'mesh',
            vertices: new Float32Array(),
            indices: new Uint32Array()
          },
          faceCount: 12,
          color: '#fff',
          exportableStep: true,
          consumed: false,
          volume: 100,
          bbox: {
            min: { x: -20, y: -20, z: 0 },
            max: { x: 20, y: 20, z: 12 }
          },
          topology: {
            faces: [],
            edges: [],
            recognizedImportedFeatures: [
              {
                kind: 'counterbore',
                seedFaceHash: 701,
                seedFaceReference: firstReference,
                participatingFaceHashes: [701, 711, 721, 731, 741, 751],
                openingPoint: { x: -10, y: 0, z: 12 },
                axisDirection: { x: 0, y: 0, z: -1 },
                boreDiameter: 5,
                counterboreDiameter: 10,
                counterboreDepth: 3,
                totalDepth: 9,
                entryChamfered: true
              },
              {
                kind: 'counterbore',
                seedFaceHash: 702,
                seedFaceReference: secondReference,
                participatingFaceHashes: [702, 712, 722, 732, 742, 752],
                openingPoint: { x: 10, y: 0, z: 12 },
                axisDirection: { x: 0, y: 0, z: -1 },
                boreDiameter: 5,
                counterboreDiameter: 10,
                counterboreDepth: 3,
                totalDepth: 9,
                entryChamfered: true
              }
            ]
          }
        }
      },
      exportableBodyIds: [bodyId],
      warnings: [],
      updatedAt: imported.document.derived.updatedAt
    };

    expect(
      createAutoParameterizeProposal(imported.document, noSelection)
    ).toBeNull();
    const catalog = createCadDocumentDigest(imported.document).editCatalog!;
    expect(catalog.candidates).toEqual([]);
    expect(catalog.measuredOnly).toHaveLength(2);
    expect(
      catalog.measuredOnly.every((value) =>
        value.reason.includes('resizing is not supported')
      )
    ).toBe(true);
  });

  it('creates one identity-safe radius binding per imported blend region', () => {
    const imported = importStepBody(
      createProjectDocument('Imported bracket', toUserId('user_auto_blend')),
      {
        name: 'Imported Bracket',
        artifactId: 'artifact_blend',
        sourceName: 'bracket.step',
        stepText: 'ISO-10303-21;END-ISO-10303-21;'
      }
    );
    const bodyId = imported.bodyId;
    const feature = listFeaturesInOrder(imported.document)[0]!;
    const reference = (
      hash: number,
      name: string
    ): FaceTopologyReferenceV5 => ({
      kind: 'face',
      producingFeatureId: feature.featureId,
      lineageName: name,
      currentHash: hash,
      witnessVersion: 1,
      witness: {
        surfaceType: 'cylinder',
        perimeter: 18850,
        centroid: [hash, 0, 5000],
        analytic: {
          kind: 'cylinder',
          axis: [0, 0, 1000],
          axisFoot: [hash, 0, 0],
          radius: 3000
        },
        closure: { u: 'open', v: 'open' }
      }
    });
    const blendFace = (
      hash: number,
      index: number,
      regionKey: string,
      regionFaceCount: number,
      radius: number
    ) => ({
      topologyId: `face:blend:${index}`,
      hash,
      reference: reference(hash, `imported.face.blend.${index}`),
      triangleStart: 0,
      triangleCount: 0,
      geometry: {
        surfaceType: 'cylinder' as const,
        area: 30,
        center: { x: index * 10, y: 0, z: 5 },
        radius,
        diameter: radius * 2,
        axisStart: { x: index * 10, y: 0, z: 0 },
        axisEnd: { x: index * 10, y: 0, z: 10 },
        axialLength: 10,
        featureType: 'blend' as const,
        blendRadius: radius,
        blendRegionKey: regionKey,
        blendRegionFaceCount: regionFaceCount,
        editableDimension: 'blendRadius' as const
      }
    });
    const blendFaces = [
      blendFace(601, 1, 'blend:601,602,603,604', 4, 3),
      blendFace(602, 2, 'blend:601,602,603,604', 4, 3),
      blendFace(603, 3, 'blend:601,602,603,604', 4, 3),
      blendFace(701, 4, 'blend:701', 1, 1.5)
    ];
    imported.document.derived = {
      bodyRepresentations: {
        [bodyId]: {
          bodyId,
          name: 'Imported Bracket',
          source: 'imported-step',
          mesh: {
            kind: 'mesh',
            vertices: new Float32Array(),
            indices: new Uint32Array()
          },
          faceCount: 5,
          color: '#fff',
          exportableStep: true,
          consumed: false,
          volume: 100,
          bbox: {
            min: { x: 0, y: 0, z: 0 },
            max: { x: 50, y: 10, z: 10 }
          },
          topology: { faces: blendFaces, edges: [] }
        }
      },
      exportableBodyIds: [bodyId],
      warnings: [],
      updatedAt: imported.document.derived.updatedAt
    };

    const proposal = createAutoParameterizeProposal(imported.document, {
      featureIds: [],
      bodyIds: [bodyId],
      topologies: []
    });
    expect(
      proposal?.operations.filter(
        (operation) => operation.kind === 'set_parameter'
      )
    ).toEqual([
      {
        kind: 'set_parameter',
        name: 'imported_bracket_fillet_1_radius',
        expression: '3'
      },
      {
        kind: 'set_parameter',
        name: 'imported_bracket_fillet_2_radius',
        expression: '1.5'
      }
    ]);
    const edits = proposal?.operations.filter(
      (operation) => operation.kind === 'add_direct_edit'
    );
    expect(edits).toHaveLength(2);
    expect(
      edits?.map((edit) =>
        edit.operation.kind === 'resize-blend'
          ? {
              targetBodyId: edit.targetBodyId,
              kind: edit.operation.kind,
              faceHash: edit.operation.faceHash,
              recordedRadius: edit.operation.recordedRadius,
              newRadius: edit.operation.newRadius,
              parameterBinding: edit.operation.parameterBinding
            }
          : { targetBodyId: edit.targetBodyId, kind: edit.operation.kind }
      )
    ).toEqual([
      {
        targetBodyId: bodyId,
        kind: 'resize-blend',
        faceHash: 601,
        recordedRadius: 3,
        newRadius: 'imported_bracket_fillet_1_radius',
        parameterBinding: true
      },
      {
        targetBodyId: bodyId,
        kind: 'resize-blend',
        faceHash: 701,
        recordedRadius: 1.5,
        newRadius: 'imported_bracket_fillet_2_radius',
        parameterBinding: true
      }
    ]);

    const parsed = parseCadPatchProposal(structuredClone(proposal));
    const parameterized = new CommandManager(imported.document).runTransaction(
      'Auto-parameterize imported blends',
      commandsForCadPatch(imported.document, parsed)
    );
    expect(
      createAutoParameterizeProposal(parameterized, {
        featureIds: [],
        bodyIds: [bodyId],
        topologies: []
      })
    ).toBeNull();
  });
});

describe(
  'assistant imported multi-hole auto-parameterization',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let imported: ProjectDocument;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      imported = await importedTwoHoleDocument(adapter);
    });

    afterAll(() => {
      adapter.dispose();
    });

    it('preflights and applies multiple no-op bindings without changing geometry', async () => {
      const bodyId = imported.bodyOrder[0]!;
      const before = imported.derived.bodyRepresentations[bodyId]!;
      const proposal = createAutoParameterizeProposal(imported, noSelection);
      expect(
        proposal?.operations.filter(
          (operation) =>
            operation.kind === 'add_direct_edit' &&
            operation.operation.kind === 'resize-through-hole'
        )
      ).toHaveLength(2);

      const preflight = await preflightCadPatch(
        imported,
        proposal!,
        (candidate) => adapter.syncDocument(candidate)
      );
      const applied = new CommandManager(imported).runTransaction(
        'Apply auto-parameterization',
        preflight.commands
      );
      applied.derived = await adapter.syncDocument(applied);

      const bindings = listFeaturesInOrder(applied).filter(
        (feature) =>
          feature.data.featureKind === 'direct-edit' &&
          feature.data.operation.kind === 'resize-through-hole' &&
          feature.data.operation.parameterBinding
      );
      expect(bindings).toHaveLength(2);
      const after = applied.derived.bodyRepresentations[bodyId]!;
      expect(after.mesh.vertices).toEqual(before.mesh.vertices);
      expect(after.mesh.indices).toEqual(before.mesh.indices);
      expect(requireExactBody(after).volume).toBe(
        requireExactBody(before).volume
      );
      expect(after.faceCount).toBe(before.faceCount);
      expect(after.topology?.faces.map((face) => face.reference)).toEqual(
        before.topology?.faces.map((face) => face.reference)
      );
    });

    it('still rejects a genuinely stale face reference on the no-op path', async () => {
      const proposal = structuredClone(
        createAutoParameterizeProposal(imported, noSelection)!
      );
      const directEdit = directEditPatchOperations(proposal).find(
        (operation) => operation.operation.kind === 'resize-through-hole'
      );
      if (
        !directEdit ||
        directEdit.operation.kind !== 'resize-through-hole' ||
        !directEdit.operation.faceReference
      ) {
        throw new Error('Expected an imported through-hole binding.');
      }
      directEdit.operation.faceReference.lineageName += '.stale';

      await expect(
        preflightCadPatch(imported, proposal, (candidate) =>
          adapter.syncDocument(candidate)
        )
      ).rejects.toThrow(/Direct-edit face is stale/);
    });
  }
);

describe(
  'assistant recognized imported-hole auto-parameterization',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let importedByStyle: Record<
      'blind' | 'counterbore' | 'countersink',
      ProjectDocument
    >;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      importedByStyle = {
        blind: await importedRecognizedHoleDocument(adapter, 'blind'),
        counterbore: await importedRecognizedHoleDocument(
          adapter,
          'counterbore'
        ),
        countersink: await importedRecognizedHoleDocument(
          adapter,
          'countersink'
        )
      };
    });

    afterAll(() => {
      adapter.dispose();
    });

    it('recognizes grouped blind, counterbore, and countersink parameters and applies them as no-ops', async () => {
      const expectations = {
        blind: {
          proof: 'blind-cylindrical-hole',
          edit: 'resize-imported-blind-hole',
          parameters: 1
        },
        counterbore: {
          proof: 'counterbore',
          edit: 'resize-imported-counterbore',
          parameters: 2
        },
        countersink: {
          proof: 'countersink',
          edit: 'resize-imported-countersink',
          parameters: 2
        }
      } as const;

      for (const style of ['blind', 'counterbore', 'countersink'] as const) {
        const imported = importedByStyle[style];
        const bodyId = imported.bodyOrder[0]!;
        const before = imported.derived.bodyRepresentations[bodyId]!;
        expect(
          requireExactBody(before).topology?.recognizedImportedFeatures?.map(
            (feature) => feature.kind
          )
        ).toContain(expectations[style].proof);

        const proposal = createAutoParameterizeProposal(imported, noSelection)!;
        const parsed = parseCadPatchProposal(
          structuredClone(proposal),
          createCadDocumentDigest(imported)
        );
        const parameterOperations = parameterPatchOperations(parsed).filter(
          (operation) => operation.name.includes('_hole_')
        );
        const directEdits = directEditPatchOperations(parsed).filter(
          (operation) => operation.operation.kind === expectations[style].edit
        );
        expect(parameterOperations).toHaveLength(
          expectations[style].parameters
        );
        expect(directEdits).toHaveLength(1);
        expect(directEdits[0]?.operation.kind).toBe(expectations[style].edit);
        expect(parameterOperations.map((operation) => operation.name)).toEqual(
          expect.arrayContaining(
            style === 'blind'
              ? [expect.stringMatching(/hole_1_diameter$/)]
              : style === 'counterbore'
                ? [
                    expect.stringMatching(/hole_1_bore_diameter$/),
                    expect.stringMatching(/hole_1_counterbore_diameter$/)
                  ]
                : [
                    expect.stringMatching(/hole_1_bore_diameter$/),
                    expect.stringMatching(/hole_1_sink_diameter$/)
                  ]
          )
        );

        const preflight = await preflightCadPatch(
          imported,
          parsed,
          (candidate) => adapter.syncDocument(candidate)
        );
        const applied = new CommandManager(imported).runTransaction(
          'Apply recognized auto-parameterization',
          preflight.commands
        );
        applied.derived = await adapter.syncDocument(applied);
        const after = applied.derived.bodyRepresentations[bodyId]!;
        expect(after.mesh.vertices).toEqual(before.mesh.vertices);
        expect(after.mesh.indices).toEqual(before.mesh.indices);
        expect(requireExactBody(after).volume).toBe(
          requireExactBody(before).volume
        );
        expect(after.faceCount).toBe(before.faceCount);
        expect(
          listFeaturesInOrder(applied).filter(
            (feature) =>
              feature.data.featureKind === 'direct-edit' &&
              feature.data.operation.kind === expectations[style].edit &&
              feature.data.operation.parameterBinding
          )
        ).toHaveLength(1);
      }
    });

    it.each([
      ['blind', 'diameter', 'blind-cylindrical-hole', 'diameter'],
      ['counterbore', 'boreDiameter', 'counterbore', 'boreDiameter'],
      ['countersink', 'boreDiameter', 'countersink', 'boreDiameter']
    ] as const)(
      're-proves and rebuilds one changed %s diameter',
      async (style, operationField, proofKind, proofField) => {
        const imported = importedByStyle[style];
        const proposal = createAutoParameterizeProposal(imported, noSelection)!;
        const directEdit = directEditPatchOperations(proposal).find(
          (operation) =>
            operation.operation.kind ===
            (style === 'blind'
              ? 'resize-imported-blind-hole'
              : style === 'counterbore'
                ? 'resize-imported-counterbore'
                : 'resize-imported-countersink')
        );
        if (!directEdit) {
          throw new Error(`Expected an editable ${style} diameter.`);
        }
        const parameterName =
          style === 'blind' &&
          directEdit.operation.kind === 'resize-imported-blind-hole'
            ? String(directEdit.operation.diameter)
            : style === 'counterbore' &&
                directEdit.operation.kind === 'resize-imported-counterbore'
              ? String(directEdit.operation.boreDiameter)
              : style === 'countersink' &&
                  directEdit.operation.kind === 'resize-imported-countersink'
                ? String(directEdit.operation.boreDiameter)
                : null;
        if (!parameterName) {
          throw new Error(`Expected an editable ${style} ${operationField}.`);
        }
        const preflight = await preflightCadPatch(
          imported,
          proposal,
          (candidate) => adapter.syncDocument(candidate)
        );
        const manager = new CommandManager(preflight.candidate);
        manager.execute(
          commandFactories.setParameter({
            name: parameterName,
            expression: '6'
          })
        );
        manager.document.derived = await adapter.syncDocument(manager.document);
        expect(manager.document.derived.warnings).toEqual([]);
        const liveBody = Object.values(
          manager.document.derived.bodyRepresentations
        ).find((body) => !body.consumed && body.exportableStep);
        const proof = requireExactBody(
          liveBody
        )?.topology?.recognizedImportedFeatures?.find(
          (feature) => feature.kind === proofKind
        );
        expect(proof).toBeDefined();
        const resizedDiameter =
          proof?.kind === 'blind-cylindrical-hole' && proofField === 'diameter'
            ? proof.diameter
            : (proof?.kind === 'counterbore' ||
                  proof?.kind === 'countersink') &&
                proofField === 'boreDiameter'
              ? proof.boreDiameter
              : null;
        expect(resizedDiameter).toBeCloseTo(6, 6);
      }
    );

    it('keeps compound depth literal while exposing only editable diameters', async () => {
      const imported = importedByStyle.counterbore;
      const proposal = createAutoParameterizeProposal(imported, noSelection)!;
      const directEdit = proposal.operations.find(
        (operation) =>
          operation.kind === 'add_direct_edit' &&
          operation.operation.kind === 'resize-imported-counterbore'
      );
      expect(directEdit).toMatchObject({ operation: { counterboreDepth: 3 } });
      expect(
        proposal.operations
          .filter((operation) => operation.kind === 'set_parameter')
          .map((operation) => operation.name)
      ).not.toEqual(expect.arrayContaining([expect.stringMatching(/depth$/)]));
      const catalog = createCadDocumentDigest(imported).editCatalog!;
      expect(catalog.measuredOnly).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ label: 'Counterbore depth', value: 3 })
        ])
      );
      const preflight = await preflightCadPatch(
        imported,
        proposal,
        (candidate) => adapter.syncDocument(candidate)
      );
      expect(preflight.candidate.derived.warnings).toEqual([]);
    });
  }
);

describe(
  'assistant Shapr imported global dimensions',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let imported: ProjectDocument;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      imported = await importedShaprBoxDocument(adapter);
    });

    afterAll(() => {
      adapter.dispose();
    });

    it('publishes and parses only pairs with a real changed-value proof', () => {
      const bodyId = imported.bodyOrder[0]!;
      const pairs = requireExactBody(
        imported.derived.bodyRepresentations[bodyId]
      )?.topology?.opposingPlanarFacePairs;
      expect(
        pairs?.map((pair) => pair.distance).sort((left, right) => left - right)
      ).toEqual([8, 12, 20]);
      expect(
        pairs?.every(
          (pair) =>
            pair.moveMode === 'symmetric' &&
            pair.provenChangedDistance > pair.distance
        )
      ).toBe(true);

      const proposal = createAutoParameterizeProposal(imported, noSelection)!;
      expect(faceDistanceEdits(proposal)).toHaveLength(3);
      expect(
        parseCadPatchProposal(
          structuredClone(proposal),
          createCadDocumentDigest(imported)
        ).operations
      ).toHaveLength(proposal.operations.length);

      const withoutProof = structuredClone(imported);
      for (const pair of requireExactBody(
        withoutProof.derived.bodyRepresentations[bodyId]!
      ).topology?.opposingPlanarFacePairs ?? []) {
        pair.provenChangedDistance = pair.distance;
      }
      expect(
        createAutoParameterizeProposal(withoutProof, noSelection)
      ).toBeNull();
    });

    it('names each history feature after the parameter it actually binds', () => {
      // A document that already owns `width_x` gets `width_x_2` for the new
      // binding. The feature was named from the base name, so History read
      // "Parameterize … width_x" for a feature that drives width_x_2 — two
      // rows naming one parameter and none naming the other.
      const manager = new CommandManager(structuredClone(imported));
      manager.execute(
        commandFactories.setParameter({ name: 'width_x', expression: '1' })
      );
      manager.document.derived = imported.derived;
      const proposal = createAutoParameterizeProposal(
        manager.document,
        noSelection
      )!;
      const edits = proposal.operations.filter(
        (operation): operation is DirectEditPatchOperation =>
          operation.kind === 'add_direct_edit' &&
          operation.operation.kind === 'set-face-distance'
      );
      expect(edits).toHaveLength(3);
      const bound = edits.map((edit) =>
        edit.operation.kind === 'set-face-distance'
          ? String(edit.operation.distance)
          : ''
      );
      expect(bound).toContain('width_x_2');
      for (const [index, edit] of edits.entries()) {
        expect(edit.name).toMatch(new RegExp(` ${bound[index]}$`));
      }
    });

    it('applies all initial bindings as identity-preserving no-ops', async () => {
      const bodyId = imported.bodyOrder[0]!;
      const before = imported.derived.bodyRepresentations[bodyId]!;
      const proposal = createAutoParameterizeProposal(imported, noSelection)!;
      const preflight = await preflightCadPatch(
        imported,
        proposal,
        (candidate) => adapter.syncDocument(candidate)
      );
      const applied = new CommandManager(imported).runTransaction(
        'Apply Shapr global dimensions',
        preflight.commands
      );
      applied.derived = await adapter.syncDocument(applied);
      const after = applied.derived.bodyRepresentations[bodyId]!;
      expect(after.mesh.vertices).toEqual(before.mesh.vertices);
      expect(after.mesh.indices).toEqual(before.mesh.indices);
      expect(requireExactBody(after).volume).toBe(
        requireExactBody(before).volume
      );
      expect(after.faceCount).toBe(before.faceCount);
      expect(after.topology?.faces.map((face) => face.reference)).toEqual(
        before.topology?.faces.map((face) => face.reference)
      );
      expect(applied.derived.warnings).toEqual([]);
    });

    it('re-proves and exactly rebuilds every changed box dimension', async () => {
      const bodyId = imported.bodyOrder[0]!;
      const before = imported.derived.bodyRepresentations[bodyId]!;
      const proposal = createAutoParameterizeProposal(imported, noSelection)!;
      const preflight = await preflightCadPatch(
        imported,
        proposal,
        (candidate) => adapter.syncDocument(candidate)
      );
      for (const edit of faceDistanceEdits(proposal)) {
        const parameterName = String(edit.distance);
        const desired = edit.sourceDistance + 1;
        const axis = parameterName.endsWith('_x')
          ? 'x'
          : parameterName.endsWith('_y')
            ? 'y'
            : 'z';
        const beforeCenter =
          (before.bbox.min[axis] + before.bbox.max[axis]) / 2;
        const manager = new CommandManager(preflight.candidate);
        manager.execute(
          commandFactories.setParameter({
            name: parameterName,
            expression: String(desired)
          })
        );
        manager.document.derived = await adapter.syncDocument(manager.document);
        expect(manager.document.derived.warnings).toEqual([]);
        const after = manager.document.derived.bodyRepresentations[bodyId]!;
        expect(after.bbox.max[axis] - after.bbox.min[axis]).toBeCloseTo(
          desired,
          7
        );
        expect(requireExactBody(after).volume).toBeCloseTo(
          requireExactBody(before).volume * (desired / edit.sourceDistance),
          6
        );
        expect((after.bbox.min[axis] + after.bbox.max[axis]) / 2).toBeCloseTo(
          beforeCenter,
          7
        );
      }
    });

    it('fails closed on a stale opposite reference even at the no-op value', async () => {
      const proposal = structuredClone(
        createAutoParameterizeProposal(imported, noSelection)!
      );
      const edit = directEditPatchOperations(proposal).find(
        (operation) => operation.operation.kind === 'set-face-distance'
      );
      if (
        !edit ||
        edit.operation.kind !== 'set-face-distance' ||
        !edit.operation.oppositeFaceReference
      ) {
        throw new Error('Expected a face-distance binding.');
      }
      edit.operation.oppositeFaceReference.lineageName += '.stale';
      await expect(
        preflightCadPatch(imported, proposal, (candidate) =>
          adapter.syncDocument(candidate)
        )
      ).rejects.toThrow(/Direct-edit face is stale/);
    });

    it('fails closed when the recorded pair distance is stale', async () => {
      const proposal = structuredClone(
        createAutoParameterizeProposal(imported, noSelection)!
      );
      const edit = directEditPatchOperations(proposal).find(
        (operation) => operation.operation.kind === 'set-face-distance'
      );
      if (!edit || edit.operation.kind !== 'set-face-distance') {
        throw new Error('Expected a face-distance binding.');
      }
      edit.operation.sourceDistance += 1;
      await expect(
        preflightCadPatch(imported, proposal, (candidate) =>
          adapter.syncDocument(candidate)
        )
      ).rejects.toThrow(/no longer matches its recorded source distance/);
    });
  }
);
