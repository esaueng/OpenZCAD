import { describe, expect, it, vi } from 'vitest';
import { createAutoParameterizeProposal } from '@openzcad/ai-contracts/auto-parameterize';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addDatumPlane,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  importStepBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import { requireExactDerivedState, type ExactDerivedState,
  toFeatureId,
  toUserId,
  type EdgeTopologyReferenceV5,
  type FaceTopologyReferenceV5,
  type ProjectDocument
} from '@openzcad/shared';
import { PreflightWarningError, preflightCadPatch } from './aiPatchPreflight';

const proposal = {
  proposalId: 'proposal_exact_box',
  summary: 'Add one box',
  assumptions: [],
  operations: [
    {
      kind: 'add_primitive' as const,
      name: 'Exact box',
      primitiveKind: 'box' as const,
      dimensions: {
        width: 10,
        height: 20,
        depth: 30,
        radius: null,
        bottomRadius: null,
        topRadius: null,
        majorRadius: null,
        minorRadius: null
      },
      localId: 'box'
    }
  ]
};

function exactDerived(candidate: ProjectDocument): ExactDerivedState {
  const bodyId = candidate.bodyOrder[0]!;
  return {
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Exact box',
        source: 'primitive',
        color: '#fff',
        consumed: false,
        exportableStep: true,
        mesh: {
          kind: 'mesh',
          vertices: new Float32Array([0, 0, 0, 10, 0, 0, 10, 20, 0]),
          indices: new Uint32Array([0, 1, 2])
        },
        faceCount: 6,
        volume: 6000,
        bbox: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 10, y: 20, z: 30 }
        },
        topology: {
          faces: [1, 2, 3, 4, 5, 6].map((hash) => ({
            topologyId: `face_${hash}`,
            hash,
            triangleStart: 0,
            triangleCount: 1
          })),
          edges: [11, 12].map((hash) => ({
            topologyId: `edge_${hash}`,
            hash,
            points: []
          }))
        }
      }
    },
    exportableBodyIds: [bodyId],
    warnings: [],
    updatedAt: candidate.derived.updatedAt
  };
}

function importedBlendDocument(): ProjectDocument {
  const imported = importStepBody(
    createProjectDocument('Imported blend', toUserId('user_ai_blend')),
    {
      name: 'Imported Bracket',
      artifactId: 'artifact_ai_blend',
      sourceName: 'bracket.step',
      stepText: 'ISO-10303-21;END-ISO-10303-21;'
    }
  );
  const bodyId = imported.bodyId;
  const feature = listFeaturesInOrder(imported.document)[0]!;
  const faceReference: FaceTopologyReferenceV5 = {
    kind: 'face',
    producingFeatureId: feature.featureId,
    lineageName: 'imported.face.blend',
    currentHash: 701,
    witnessVersion: 1,
    witness: {
      surfaceType: 'cylinder',
      perimeter: 18850,
      centroid: [0, 0, 5000],
      analytic: {
        kind: 'cylinder',
        axis: [0, 0, 1000],
        axisFoot: [0, 0, 0],
        radius: 3000
      },
      closure: { u: 'open', v: 'open' }
    }
  };
  imported.document.derived = {
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Imported Bracket',
        source: 'imported-step',
        color: '#fff',
        consumed: false,
        exportableStep: true,
        mesh: {
          kind: 'mesh',
          vertices: new Float32Array(),
          indices: new Uint32Array()
        },
        faceCount: 1,
        volume: 100,
        bbox: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 20, y: 20, z: 10 }
        },
        topology: {
          faces: [
            {
              topologyId: 'face:blend',
              hash: 701,
              reference: faceReference,
              triangleStart: 0,
              triangleCount: 0,
              geometry: {
                surfaceType: 'cylinder',
                area: 30,
                center: { x: 0, y: 0, z: 5 },
                radius: 3,
                diameter: 6,
                axisStart: { x: 0, y: 0, z: 0 },
                axisEnd: { x: 0, y: 0, z: 10 },
                axialLength: 10,
                featureType: 'blend',
                blendRadius: 3,
                blendRegionKey: 'blend:701',
                blendRegionFaceCount: 1,
                editableDimension: 'blendRadius'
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
  return imported.document;
}

describe('AI exact patch preflight', () => {
  it('returns the exact candidate and deterministic commands used by Apply', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const derive = vi.fn(async (candidate: ProjectDocument) =>
      exactDerived(candidate)
    );

    const result = await preflightCadPatch(base, proposal, derive);

    expect(derive).toHaveBeenCalledOnce();
    expect(result.commands).toHaveLength(1);
    expect(result.candidate.derived.warnings).toEqual([]);
    expect(result.targets[0]?.featureName).toBe('Exact box');
  });

  it('rejects an exact warning or missing result without touching the base', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const snapshot = structuredClone(base);
    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        warnings: ['Feature "Exact box": exact construction failed.']
      }))
    ).rejects.toThrow(/exact construction failed/);
    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        bodyRepresentations: {}
      }))
    ).rejects.toThrow(/expected exact result body/);
    expect(base).toEqual(snapshot);
  });

  // Re-check of #2405: the assistant removes a refusal's lead as the
  // attributed feature's name before it writes units, so the preflight
  // error carries that name.
  it("names the attributed feature a refusal's lead belongs to", async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const name =
      'Rough": Chamfer could not be created on 1 selected edge with distance 2.';
    const message = `Feature "${name}": Chamfer could not be created on 1 selected edge with distance 1.5.`;
    const error = await preflightCadPatch(
      base,
      proposal,
      async (candidate) => ({
        ...exactDerived(candidate),
        warnings: [message],
        featureWarnings: [
          {
            featureId: listFeaturesInOrder(candidate).at(-1)!.featureId,
            featureName: name,
            kind: 'build-failed',
            message
          }
        ]
      })
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PreflightWarningError);
    expect(error).toMatchObject({ message, featureName: name });
  });

  it('reports every feature that failed exact preflight', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));

    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        warnings: [
          'Feature "Parameterize plate hole 2": Direct-edit face is stale.',
          'Feature "Parameterize plate fillet 3": Blend is not analytic.'
        ]
      }))
    ).rejects.toThrow(
      /Parameterize plate hole 2[\s\S]*Parameterize plate fillet 3/
    );
  });

  it('does not reclassify a pre-existing exact warning as a patch failure', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    base.derived.warnings = ['Existing legacy warning'];

    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        warnings: ['Existing legacy warning']
      }))
    ).resolves.toBeTruthy();
  });

  it('rejects a new duplicate of a pre-existing legacy warning', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const warning = 'Feature "M4 Hole": Direct-edit face is stale.';
    base.derived.warnings = [warning];

    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        warnings: [warning, warning]
      }))
    ).rejects.toThrow(/Direct-edit face is stale/);
  });

  it('rejects only newly attributed blocking warnings', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const advisory = 'Feature "Exact box": Approximate display mesh.';
    const refusal = 'Feature "M4 Hole": Direct-edit face is stale.';

    await expect(
      preflightCadPatch(base, proposal, async (candidate) => ({
        ...exactDerived(candidate),
        warnings: [advisory, refusal],
        featureWarnings: [
          {
            featureId: toFeatureId('feat_box'),
            featureName: 'Exact box',
            message: advisory,
            kind: 'advisory'
          },
          {
            featureId: toFeatureId('feat_hole'),
            featureName: 'M4 Hole',
            message: refusal,
            kind: 'build-failed'
          }
        ]
      }))
    ).rejects.toThrow(/Direct-edit face is stale/);
  });

  it('requires verified parameterization recipes to preserve exact geometry', async () => {
    const manager = new CommandManager(
      createProjectDocument('AI', toUserId('user_ai'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Exact box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      })
    );
    const featureId = manager.document.featureOrder[0]!;
    const base = manager.document;
    base.derived = exactDerived(base);
    const parameterize = {
      proposalId: 'auto_parameterize_test',
      summary: 'Bind the width without changing the box.',
      assumptions: [],
      preserveGeometry: true as const,
      operations: [
        {
          kind: 'set_parameter' as const,
          name: 'box_width',
          expression: '10'
        },
        {
          kind: 'set_feature_dimension' as const,
          featureId,
          field: 'width',
          value: 'box_width'
        }
      ]
    };

    await expect(
      preflightCadPatch(base, parameterize, async (candidate) =>
        exactDerived(candidate)
      )
    ).resolves.toBeTruthy();
    await expect(
      preflightCadPatch(base, parameterize, async (candidate) => {
        const changed = exactDerived(candidate);
        const bodyId = candidate.bodyOrder[0]!;
        changed.bodyRepresentations[bodyId]!.bbox.max.x = 10.01;
        return changed;
      })
    ).rejects.toThrow(/changed the exact geometry/);
    await expect(
      preflightCadPatch(base, parameterize, async (candidate) => {
        const changed = exactDerived(candidate);
        const bodyId = candidate.bodyOrder[0]!;
        changed.bodyRepresentations[bodyId]!.topology!.faces[0]!.hash += 1;
        return changed;
      })
    ).rejects.toThrow(/changed the exact geometry/);
  });

  it('accepts a rebuild that only rearranges the display mesh', async () => {
    const manager = new CommandManager(
      createProjectDocument('AI', toUserId('user_ai'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Exact box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      })
    );
    const featureId = manager.document.featureOrder[0]!;
    const base = manager.document;
    base.derived = exactDerived(base);
    const parameterize = {
      proposalId: 'auto_parameterize_reordered_mesh',
      summary: 'Bind the width without changing the box.',
      assumptions: [],
      preserveGeometry: true as const,
      operations: [
        {
          kind: 'set_parameter' as const,
          name: 'box_width',
          expression: '10'
        },
        {
          kind: 'set_feature_dimension' as const,
          featureId,
          field: 'width',
          value: 'box_width'
        }
      ]
    };

    // The same solid, meshed with its triangles emitted in a different order:
    // what the exact worker returns when it rebuilds the whole document
    // instead of replaying the body from a history checkpoint. Every exact
    // quantity — inventory, volume, bounds, face and edge fingerprints — is
    // unchanged, so the parameterization must still be allowed to apply.
    await expect(
      preflightCadPatch(base, parameterize, async (candidate) => {
        const reordered = exactDerived(candidate);
        const body = reordered.bodyRepresentations[candidate.bodyOrder[0]!]!;
        body.mesh = {
          kind: 'mesh',
          vertices: new Float32Array([...body.mesh.vertices].reverse()),
          indices: new Uint32Array([...body.mesh.indices].reverse())
        };
        return reordered;
      })
    ).resolves.toBeTruthy();
  });

  it('preflights and applies an imported blend binding as an exact geometric no-op', async () => {
    const base = importedBlendDocument();
    const bodyId = base.bodyOrder[0]!;
    const proposal = createAutoParameterizeProposal(base, {
      featureIds: [],
      bodyIds: [bodyId],
      topologies: []
    });
    expect(proposal?.preserveGeometry).toBe(true);
    if (!proposal) {
      throw new Error('expected imported blend proposal');
    }

    const result = await preflightCadPatch(
      base,
      proposal,
      async (candidate) => ({
        ...structuredClone(requireExactDerivedState(base.derived)),
        updatedAt: candidate.derived.updatedAt
      })
    );
    const applied = new CommandManager(base).runTransaction(
      'Apply blend recipe',
      result.commands
    );
    const edit = listFeaturesInOrder(applied).at(-1);
    expect(edit?.data).toMatchObject({
      featureKind: 'direct-edit',
      operation: {
        kind: 'resize-blend',
        newRadius: 'imported_bracket_fillet_1_radius',
        parameterBinding: true
      }
    });
    expect(result.candidate.derived.bodyRepresentations[bodyId]).toEqual(
      base.derived.bodyRepresentations[bodyId]
    );
  });

  it('materializes a final same-proposal rim chamfer from exact topology', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const stagedProposal = {
      proposalId: 'proposal_staged_chamfer',
      summary: 'Create and chamfer a shaft.',
      assumptions: [],
      operations: [
        {
          kind: 'add_primitive' as const,
          name: 'Shaft',
          localId: 'shaft',
          primitiveKind: 'cylinder' as const,
          dimensions: {
            width: null,
            height: 60,
            depth: null,
            radius: 15,
            bottomRadius: null,
            topRadius: null,
            majorRadius: null,
            minorRadius: null
          }
        },
        {
          kind: 'add_edge_modifier' as const,
          name: 'Chamfered Shaft',
          localId: 'chamfered_shaft',
          modifier: 'chamfer' as const,
          targetBodyId: '$shaft',
          edgeHashes: [],
          edgeSelector: 'circular-rims' as const,
          size: 1
        }
      ]
    };
    const reference = (
      hash: number,
      lineageName: string
    ): EdgeTopologyReferenceV5 => ({
      kind: 'edge',
      producingFeatureId: toFeatureId('feature_shaft'),
      lineageName,
      currentHash: hash,
      witnessVersion: 1,
      witness: {
        curveType: 'CIRCLE',
        length: 2 * Math.PI * 15,
        closed: true,
        center: [0, 0, 0],
        axis: [0, 0, 1]
      }
    });
    const derive = vi.fn(async (candidate: ProjectDocument) => {
      const sourceBodyId = candidate.bodyOrder[0]!;
      const resultBodyId = candidate.bodyOrder[1];
      const source = exactDerived(candidate).bodyRepresentations[sourceBodyId]!;
      const sourceWithTopology = {
        ...source,
        consumed: Boolean(resultBodyId),
        topology: {
          faces: [],
          edges: [
            {
              topologyId: 'edge_bottom',
              hash: 11,
              reference: reference(11, 'primitive.cylinder.edge.bottom'),
              displayRole: 'feature' as const,
              curve: {
                type: 'CIRCLE',
                circle: {
                  center: { x: 0, y: 0, z: 0 },
                  axis: { x: 0, y: 0, z: 1 },
                  radius: 15
                }
              },
              vertexIds: [1, 1] as [number, number],
              points: []
            },
            {
              topologyId: 'edge_top',
              hash: 12,
              reference: reference(12, 'primitive.cylinder.edge.top'),
              displayRole: 'feature' as const,
              curve: {
                type: 'CIRCLE',
                circle: {
                  center: { x: 0, y: 0, z: 60 },
                  axis: { x: 0, y: 0, z: 1 },
                  radius: 15
                }
              },
              vertexIds: [2, 2] as [number, number],
              points: []
            },
            {
              topologyId: 'edge_seam',
              hash: 13,
              displayRole: 'seam' as const,
              curve: { type: 'LINE' },
              vertexIds: [1, 2] as [number, number],
              points: []
            },
            {
              topologyId: 'edge_unbounded_circle',
              hash: 14,
              reference: reference(14, 'primitive.cylinder.edge.unbounded'),
              displayRole: 'feature' as const,
              curve: {
                type: 'CIRCLE',
                circle: {
                  center: { x: 0, y: 0, z: 30 },
                  axis: { x: 0, y: 0, z: 1 },
                  radius: 15
                }
              },
              points: []
            }
          ]
        }
      };
      return {
        ...exactDerived(candidate),
        bodyRepresentations: {
          [sourceBodyId]: sourceWithTopology,
          ...(resultBodyId
            ? {
                [resultBodyId]: {
                  ...sourceWithTopology,
                  bodyId: resultBodyId,
                  name: 'Chamfered Shaft',
                  consumed: false
                }
              }
            : {})
        },
        exportableBodyIds: [resultBodyId ?? sourceBodyId]
      };
    });

    const result = await preflightCadPatch(base, stagedProposal, derive);

    expect(derive).toHaveBeenCalledTimes(2);
    expect(result.commands).toHaveLength(2);
    expect(result.commands[1]?.kind).toBe('feature.chamfer');
    expect(result.commands[1]?.payload).toMatchObject({
      edgeHashes: [11, 12],
      edgeReferences: [
        { currentHash: 11, lineageName: 'primitive.cylinder.edge.bottom' },
        { currentHash: 12, lineageName: 'primitive.cylinder.edge.top' }
      ]
    });
    expect(result.candidate.derived.warnings).toEqual([]);
  });

  it('refuses a staged selector when the prefix already consumed its body', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const stagedProposal = {
      ...proposal,
      operations: [
        proposal.operations[0]!,
        {
          kind: 'add_edge_modifier' as const,
          name: 'Edges',
          localId: 'edges',
          modifier: 'fillet' as const,
          targetBodyId: '$box',
          edgeHashes: [],
          edgeSelector: 'all-feature-edges' as const,
          size: 1
        }
      ]
    };

    await expect(
      preflightCadPatch(base, stagedProposal, async (candidate) => {
        const derived = exactDerived(candidate);
        derived.bodyRepresentations[candidate.bodyOrder[0]!]!.consumed = true;
        return derived;
      })
    ).rejects.toThrow(/consumed by the staged prefix/);
  });
});

const datumFrame = {
  origin: { x: 0, y: 0, z: 0 },
  u: { x: 1, y: 0, z: 0 },
  v: { x: 0, y: 1, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
};
const planeDefinition = {
  kind: 'offset' as const,
  source: { type: 'canonical' as const, plane: 'XY' as const, offset: 0 },
  offset: 2
};
const datumProposal = (
  operations: CadPatchProposal['operations']
): CadPatchProposal => ({
  proposalId: 'proposal_datum_exact_results',
  summary: 'Edit reference geometry',
  assumptions: [],
  operations
});

function datumBase() {
  return addDatumPlane(
    createProjectDocument('Datum preflight', toUserId('user_ai_datum')),
    { name: 'Reference', definition: planeDefinition }
  );
}

describe('AI datum exact result gates', () => {
  it('requires a frame for a datum-only proposal, even when no warning or body exists', async () => {
    const base = createProjectDocument('AI datum', toUserId('user_ai_datum'));
    const patch = datumProposal([
      {
        kind: 'add_datum_plane',
        name: 'New reference',
        localId: 'reference',
        definition: planeDefinition
      }
    ]);
    await expect(
      preflightCadPatch(base, patch, async (candidate) => ({
        ...requireExactDerivedState(candidate.derived),
        warnings: [],
        featureWarnings: []
      }))
    ).rejects.toThrow('New reference did not resolve to a plane');
    expect(base.commandLog).toHaveLength(0);
    const result = await preflightCadPatch(base, patch, async (candidate) => ({
      ...requireExactDerivedState(candidate.derived),
      datumFrames: {
        [listFeaturesInOrder(candidate)[0]!.featureId]: datumFrame
      }
    }));
    expect(result.targets).toEqual([]);
    expect(result.candidate.derived.datumFrames).toBeDefined();
  });

  it('requires an axis for an axis-only proposal', async () => {
    const base = createProjectDocument('AI axis', toUserId('user_ai_datum'));
    const patch = datumProposal([
      {
        kind: 'add_datum_axis',
        name: 'New axis',
        localId: 'axis',
        definition: {
          kind: 'two-point',
          points: [
            { type: 'point', point: { x: 0, y: 0, z: 0 } },
            { type: 'point', point: { x: 0, y: 0, z: 10 } }
          ]
        }
      }
    ]);
    await expect(
      preflightCadPatch(base, patch, async (candidate) => requireExactDerivedState(candidate.derived))
    ).rejects.toThrow('New axis did not resolve to an axis');
    const result = await preflightCadPatch(base, patch, async (candidate) => ({
      ...requireExactDerivedState(candidate.derived),
      datumAxes: {
        [listFeaturesInOrder(candidate)[0]!.featureId]: {
          origin: { x: 0, y: 0, z: 0 },
          direction: { x: 0, y: 0, z: 1 }
        }
      }
    }));
    expect(result.targets).toEqual([]);
  });

  it('refuses an explicitly updated datum whose own failure is unchanged from the baseline', async () => {
    const reference = datumBase();
    const message = 'Reference could not resolve its exact source.';
    const base: ProjectDocument = {
      ...reference.document,
      derived: {
        ...reference.document.derived,
        warnings: [message],
        featureWarnings: [
          {
            featureId: reference.featureId,
            featureName: 'Reference',
            kind: 'build-failed',
            message
          }
        ]
      }
    };
    const patch = datumProposal([
      {
        kind: 'update_datum_plane',
        featureId: reference.featureId,
        definition: planeDefinition
      }
    ]);
    await expect(
      preflightCadPatch(base, patch, async (candidate) => requireExactDerivedState(candidate.derived))
    ).rejects.toThrow(message);
    expect(base.commandLog).toHaveLength(0);
  });

  it('preserves resolved active downstream datums without demanding unrelated outputs', async () => {
    const reference = datumBase();
    const child = addDatumPlane(reference.document, {
      name: 'Child reference',
      definition: {
        kind: 'offset',
        source: { type: 'datum', datumFeatureId: reference.featureId },
        offset: 4
      }
    });
    const other = addDatumPlane(child.document, {
      name: 'Unrelated reference',
      definition: planeDefinition
    });
    const base: ProjectDocument = {
      ...other.document,
      derived: {
        ...other.document.derived,
        datumFrames: {
          [reference.featureId]: datumFrame,
          [child.featureId]: datumFrame,
          [other.featureId]: datumFrame
        }
      }
    };
    const patch = datumProposal([
      {
        kind: 'update_datum_plane',
        featureId: reference.featureId,
        definition: { ...planeDefinition, offset: 3 }
      }
    ]);
    await expect(
      preflightCadPatch(base, patch, async (candidate) => ({
        ...requireExactDerivedState(candidate.derived),
        datumFrames: { [reference.featureId]: datumFrame }
      }))
    ).rejects.toThrow('Child reference did not resolve to a plane');
    const result = await preflightCadPatch(base, patch, async (candidate) => ({
      ...requireExactDerivedState(candidate.derived),
      datumFrames: {
        [reference.featureId]: datumFrame,
        [child.featureId]: datumFrame
      }
    }));
    expect(
      result.candidate.derived.datumFrames?.[other.featureId]
    ).toBeUndefined();
  });

  it('requires affected active body outputs when updating a datum', async () => {
    const reference = datumBase();
    const sketch = addSketchFeature(reference.document, {
      name: 'Dependent sketch',
      planeRef: { type: 'datum', datumFeatureId: reference.featureId },
      objects: [
        { objectKind: 'rectangle', centerX: 0, centerY: 0, width: 4, height: 6 }
      ]
    });
    const pad = extrudeSketch(sketch.document, {
      name: 'Dependent pad',
      sketchId: sketch.sketchId,
      distance: 5,
      operation: 'new-body'
    });
    const base: ProjectDocument = {
      ...pad.document,
      derived: {
        ...exactDerived(pad.document),
        datumFrames: { [reference.featureId]: datumFrame }
      }
    };
    const patch = datumProposal([
      {
        kind: 'update_datum_plane',
        featureId: reference.featureId,
        definition: { ...planeDefinition, offset: 3 }
      }
    ]);
    await expect(
      preflightCadPatch(base, patch, async (candidate) => ({
        ...requireExactDerivedState(candidate.derived),
        bodyRepresentations: {}
      }))
    ).rejects.toThrow(/Dependent pad.*(solid|body)/);
    expect(base.nodes).toEqual(pad.document.nodes);
  });

  it('does not demand the result of a downstream datum intentionally deleted by the patch', async () => {
    const reference = datumBase();
    const child = addDatumPlane(reference.document, {
      name: 'Removed reference',
      definition: {
        kind: 'offset',
        source: { type: 'datum', datumFeatureId: reference.featureId },
        offset: 4
      }
    });
    const base: ProjectDocument = {
      ...child.document,
      derived: {
        ...child.document.derived,
        datumFrames: {
          [reference.featureId]: datumFrame,
          [child.featureId]: datumFrame
        }
      }
    };
    const patch = datumProposal([
      {
        kind: 'update_datum_plane',
        featureId: reference.featureId,
        definition: { ...planeDefinition, offset: 3 }
      },
      { kind: 'delete_feature', featureId: child.featureId }
    ]);
    const result = await preflightCadPatch(base, patch, async (candidate) => ({
      ...requireExactDerivedState(candidate.derived),
      datumFrames: { [reference.featureId]: datumFrame }
    }));
    expect(listFeaturesInOrder(result.candidate)).toHaveLength(1);
  });
});
